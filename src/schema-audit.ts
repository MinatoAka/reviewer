import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { pathToFileURL } from "node:url"
import { parseJsoncText } from "./config-check.ts"

// Audit beban skema tool plugin terpasang: setup tiap plugin dijalankan
// melawan stub context (registrasi saja, tidak ada tool dieksekusi),
// definisi tool yang terdaftar diukur sebagai JSON {name, description,
// input}. Ini cara permanen untuk temuan manual sesi sebelumnya:
// tool terberat dan porsi yang selalu tampil (core) langsung ketahuan.

export interface ToolSchemaRow {
  name: string
  chars: number
  approx_tokens: number
}

export interface PluginSchemaAudit {
  plugin: string
  dir: string
  version?: string
  tools: number
  total_chars: number
  approx_tokens: number
  always_on_tools?: number
  always_on_chars?: number
  always_on_approx_tokens?: number
  top: ToolSchemaRow[]
}

export interface SchemaAuditResult {
  ok: boolean
  plugins: PluginSchemaAudit[]
  errors: Array<{ plugin: string; error: string }>
  totals: { chars: number; approx_tokens: number; always_on_chars: number }
  error?: string
}

function approxTokens(chars: number): number {
  return Math.ceil(chars / 4)
}

export function defaultConfigPaths(): { configPath: string; pluginsDir: string } {
  const xdg = process.env.XDG_CONFIG_HOME?.trim()
  const base = xdg ? path.join(xdg, "opencode") : path.join(os.homedir(), ".config", "opencode")
  return { configPath: path.join(base, "opencode.json"), pluginsDir: path.join(base, "plugins") }
}

/** Plugin dari daftar `plugins` di config + direktori auto-discovered. */
export function discoverPluginDirs(
  configPath: string,
  pluginsDir: string,
): Array<{ dir: string; source: string }> {
  const out = new Map<string, string>()
  try {
    const cfg = parseJsoncText(fs.readFileSync(configPath, "utf8")) as Record<string, unknown>
    const list = Array.isArray(cfg.plugins) ? cfg.plugins : []
    for (const e of list) {
      const raw =
        typeof e === "string"
          ? e
          : e && typeof e === "object" && typeof (e as { package?: unknown }).package === "string"
            ? (e as { package: string }).package
            : null
      if (!raw) continue
      const dir = path.resolve(path.dirname(configPath), raw)
      out.set(dir, "config")
    }
  } catch {}
  try {
    for (const ent of fs.readdirSync(pluginsDir, { withFileTypes: true })) {
      if (!ent.isDirectory()) continue
      const dir = path.join(pluginsDir, ent.name)
      if (fs.existsSync(path.join(dir, "package.json")) && !out.has(dir)) out.set(dir, "discovered")
    }
  } catch {}
  return [...out.entries()].map(([dir, source]) => ({ dir, source }))
}

function readPackageJson(dir: string): Record<string, unknown> {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")) as Record<string, unknown>
  } catch {
    return {}
  }
}

function pluginNameOf(dir: string): string {
  const pkg = readPackageJson(dir)
  return typeof pkg.name === "string" && pkg.name.trim() ? pkg.name : path.basename(dir)
}

function entryPointOf(dir: string): string {
  const pkg = readPackageJson(dir)
  const exp = (pkg.exports as Record<string, unknown> | undefined)?.["."]
  if (typeof exp === "string") return path.join(dir, exp)
  if (exp && typeof exp === "object") {
    const rec = exp as Record<string, unknown>
    for (const key of ["import", "default", "types"]) {
      if (typeof rec[key] === "string") return path.join(dir, rec[key] as string)
    }
  }
  return path.join(dir, "src/index.ts")
}

/** Set core exported (mis. BUILDER_CORE_TOOLS) bila plugin menyediakannya. */
function coreSetOf(mod: Record<string, unknown>): Set<string> | undefined {
  const direct = mod.BUILDER_CORE_TOOLS
  if (direct instanceof Set) return direct as Set<string>
  for (const v of Object.values(mod)) {
    if (v instanceof Set && v.size > 0 && [...v].every((s) => typeof s === "string" && s.includes("_"))) {
      return v as Set<string>
    }
  }
  return undefined
}

interface CapturedTool {
  name: string
  description: string
  input: unknown
}

async function captureTools(
  entry: string,
  options: Record<string, unknown>,
): Promise<{ tools: CapturedTool[]; coreSet?: Set<string>; cleanup?: () => Promise<void> | void }> {
  const mod = (await import(pathToFileURL(entry).href)) as Record<string, any>
  const def = mod.default
  const setup = typeof def?.setup === "function" ? def.setup : null
  if (!setup) throw new Error("tidak ada setup V2 di entrypoint")
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "reviewer-schema-"))
  const defs = new Map<string, CapturedTool>()
  let namespace: any
  const storageData = new Map<string, unknown>()
  const ctx: any = {
    options,
    app: { version: "schema-audit" },
    location: { directory: root, project: { canonical: root } },
    storage: {
      get: async (k: string) => storageData.get(k),
      set: async (k: string, v: unknown) => {
        storageData.set(k, v)
      },
    },
    session: {
      hook: async () => ({ dispose: async () => {} }),
      prompt: async () => {},
      compact: async () => {},
    },
    command: {
      transform: async (cb: any) => {
        cb({ add: () => {} })
        return { dispose: async () => {} }
      },
    },
    rpc: {
      register: async () => ({ events: { emit: async () => {} } }),
    },
    tool: {
      transform: async (cb: any) => {
        cb({
          namespace: (n: any) => {
            namespace = n
          },
          add: (tool: any) => {
            const effective = namespace ? `${namespace.name}_${tool.name}` : tool.name
            defs.set(effective, {
              name: effective,
              description: typeof tool.description === "string" ? tool.description : "",
              input: tool.input ?? null,
            })
          },
        })
        return { dispose: async () => {} }
      },
      hook: async () => ({ dispose: async () => {} }),
    },
  }
  let cleanup: (() => Promise<void> | void) | undefined
  try {
    const ret = await setup(ctx)
    if (typeof ret === "function") cleanup = ret
  } finally {
    // Direktori temp setup dibersihkan pemanggil setelah cleanup jalan;
    // di sini cukup ingat root-nya lewat closure cleanup di bawah.
  }
  const wrappedCleanup = async () => {
    try {
      await cleanup?.()
    } catch {}
    try {
      fs.rmSync(root, { recursive: true, force: true })
    } catch {}
  }
  return { tools: [...defs.values()], coreSet: coreSetOf(mod), cleanup: wrappedCleanup }
}

function measureTools(tools: CapturedTool[], coreSet: Set<string> | undefined, topN: number) {
  const rows = tools.map((t) => {
    const chars = JSON.stringify({ name: t.name, description: t.description, input: t.input }).length
    return { name: t.name, chars, approx_tokens: approxTokens(chars) }
  })
  rows.sort((a, b) => b.chars - a.chars)
  const totalChars = rows.reduce((s, r) => s + r.chars, 0)
  const always = coreSet ? rows.filter((r) => coreSet.has(r.name)) : undefined
  return {
    totalChars,
    alwaysOnChars: always ? always.reduce((s, r) => s + r.chars, 0) : undefined,
    alwaysOnTools: always?.length,
    rows,
  }
}

async function measurePluginDir(
  dir: string,
  topN: number,
): Promise<PluginSchemaAudit> {
  const entry = entryPointOf(dir)
  let captured = await captureTools(entry, {})
  if (captured.tools.length === 0) {
    // Plugin opt-in (mis. writer enabled:false default): coba sekali
    // dengan enabled:true supaya ukurannya tetap terlihat.
    try {
      await captured.cleanup?.()
    } catch {}
    captured = await captureTools(entry, { enabled: true })
  }
  const m = measureTools(captured.tools, captured.coreSet, topN)
  let version: string | undefined
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")) as { version?: unknown }
    if (typeof pkg.version === "string" && pkg.version.trim()) version = pkg.version.trim()
  } catch {}
  const audit: PluginSchemaAudit = {
    plugin: pluginNameOf(dir),
    dir,
    ...(version ? { version } : {}),
    tools: captured.tools.length,
    total_chars: m.totalChars,
    approx_tokens: approxTokens(m.totalChars),
    top: m.rows.slice(0, topN),
  }
  if (m.alwaysOnChars !== undefined) {
    audit.always_on_tools = m.alwaysOnTools
    audit.always_on_chars = m.alwaysOnChars
    audit.always_on_approx_tokens = approxTokens(m.alwaysOnChars)
  }
  try {
    await captured.cleanup?.()
  } catch {}
  return audit
}

export async function auditSchemas(
  opts: { configPath?: string; pluginsDir?: string; top?: number; repoRoots?: string[] } = {},
): Promise<SchemaAuditResult> {
  const defaults = defaultConfigPaths()
  const configPath = opts.configPath?.trim() ? path.resolve(opts.configPath) : defaults.configPath
  const pluginsDir = opts.pluginsDir?.trim() ? path.resolve(opts.pluginsDir) : defaults.pluginsDir
  const topN = Math.min(20, Math.max(1, Math.round(opts.top ?? 8)))
  const discovered = discoverPluginDirs(configPath, pluginsDir)
  const plugins: PluginSchemaAudit[] = []
  const errors: Array<{ plugin: string; error: string }> = []
  // Plugin hasil discovery (clone di pluginsDir) umumnya tanpa
  // node_modules — "@opencode/plugin" disediakan host saat runtime,
  // sehingga import polos gagal. Fallback: repo sumber se-root dengan
  // nama direktori yang sama (clone installer memang dari sana).
  const repoRoots = (opts.repoRoots ?? [os.homedir(), "/root"]).filter((r) => {
    try {
      return fs.statSync(r).isDirectory()
    } catch {
      return false
    }
  })

  for (const { dir } of discovered) {
    const name = pluginNameOf(dir)
    const candidates = [
      dir,
      ...repoRoots.map((r) => path.join(r, path.basename(dir))).filter((c) => c !== dir),
    ]
    let lastErr: unknown
    let done = false
    for (const candidate of candidates) {
      try {
        plugins.push(await measurePluginDir(candidate, topN))
        done = true
        break
      } catch (err) {
        lastErr = err
      }
    }
    if (!done) {
      errors.push({
        plugin: name,
        error: lastErr instanceof Error ? lastErr.message : String(lastErr),
      })
    }
  }

  plugins.sort((a, b) => b.total_chars - a.total_chars)
  const totals = {
    chars: plugins.reduce((s, p) => s + p.total_chars, 0),
    approx_tokens: 0,
    always_on_chars: plugins.reduce((s, p) => s + (p.always_on_chars ?? 0), 0),
  }
  totals.approx_tokens = approxTokens(totals.chars)
  if (!plugins.length && !discovered.length) {
    return {
      ok: false,
      plugins,
      errors,
      totals,
      error: `tidak ada plugin ditemukan dari ${configPath} / ${pluginsDir}`,
    }
  }
  return { ok: true, plugins, errors, totals }
}
