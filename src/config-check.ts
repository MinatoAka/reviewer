import * as fs from "node:fs"
import * as path from "node:path"

// Pemeriksaan struktur opencode.json + lokasi skill, dari pengamatan
// config manager eksternal (OCCM): nama key MCP berisi @/ membuat
// OpenCode gagal start, field non-standar pada entri MCP pernah
// membuat startup gagal, dan config JSONC (komentar/trailing comma)
// membuat pembaca JSON.parse ketat diam-diam kehilangan isi config.
// Semua cek di sini deterministik dan lokal; tidak ada nilai secret
// yang pernah dilaporkan (hanya path + nama field).

// --- pembaca JSONC toleran ---------------------------------------------------
// State-machine string-aware: komentar di dalam string tidak disentuh,
// trailing comma hanya dibuang di luar string sebelum } atau ].

export function stripJsoncComments(content: string): string {
  let out = ""
  let inString = false
  let escaped = false
  for (let i = 0; i < content.length; i++) {
    const ch = content[i]
    if (escaped) {
      out += ch
      escaped = false
      continue
    }
    if (ch === "\\" && inString) {
      out += ch
      escaped = true
      continue
    }
    if (ch === '"') {
      inString = !inString
      out += ch
      continue
    }
    if (!inString && ch === "/" && content[i + 1] === "/") {
      while (i < content.length && content[i] !== "\n") i++
      if (i < content.length) out += "\n"
      continue
    }
    if (!inString && ch === "/" && content[i + 1] === "*") {
      i += 2
      while (i < content.length && !(content[i] === "*" && content[i + 1] === "/")) i++
      i++
      continue
    }
    out += ch
  }
  return out
}

export function removeTrailingCommas(content: string): string {
  let out = ""
  let inString = false
  let escaped = false
  for (let i = 0; i < content.length; i++) {
    const ch = content[i]
    if (escaped) {
      out += ch
      escaped = false
      continue
    }
    if (ch === "\\" && inString) {
      out += ch
      escaped = true
      continue
    }
    if (ch === '"') {
      inString = !inString
      out += ch
      continue
    }
    if (!inString && ch === ",") {
      let j = i + 1
      while (j < content.length && /\s/.test(content[j])) j++
      if (content[j] === "}" || content[j] === "]") continue
    }
    out += ch
  }
  return out
}

export function parseJsoncText(text: string): unknown {
  return JSON.parse(removeTrailingCommas(stripJsoncComments(text)))
}

// --- validasi struktur opencode.json -----------------------------------------

export interface ConfigStructureIssue {
  level: "error" | "warning"
  path: string
  message: string
  fix: string
}

const MCP_ALLOWED_FIELDS = new Set([
  "type",
  "command",
  "cwd",
  "environment",
  "env",
  "url",
  "headers",
  "enabled",
  "oauth",
  "timeout",
])

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v)

export function validateOpencodeConfig(raw: unknown): ConfigStructureIssue[] {
  const issues: ConfigStructureIssue[] = []
  const err = (path: string, message: string, fix: string) => issues.push({ level: "error", path, message, fix })
  const warn = (path: string, message: string, fix: string) => issues.push({ level: "warning", path, message, fix })

  if (!isObject(raw)) {
    err("$", "root config harus berupa objek JSON", "perbaiki opencode.json menjadi objek JSON di root")
    return issues
  }
  if (raw.$schema !== "https://opencode.ai/config.json") {
    warn("$schema", "$schema belum diset ke https://opencode.ai/config.json — editor tidak akan membantu menemukan typo", "tambahkan \"$schema\": \"https://opencode.ai/config.json\" di root config")
  }

  if (raw.provider !== undefined) {
    if (!isObject(raw.provider)) {
      err("provider", "provider harus berupa objek", "ubah nilai provider menjadi objek {<nama>: {...}}")
    } else {
      for (const [name, p] of Object.entries(raw.provider)) {
        const at = `provider.${name}`
        if (!isObject(p)) {
          err(at, `provider "${name}" harus berupa objek`, `bentuk entri menjadi {npm, options, models} untuk provider "${name}"`)
          continue
        }
        if (p.npm !== undefined && (typeof p.npm !== "string" || !p.npm.trim())) {
          err(`${at}.npm`, `npm provider "${name}" harus string tidak kosong bila diisi`, `isi ${at}.npm dengan paket AI SDK yang benar, atau hapus field-nya`)
        } else if (typeof p.npm === "string" && p.npm.trim() && !p.npm.startsWith("@ai-sdk/")) {
          warn(`${at}.npm`, `paket npm provider "${name}" (${p.npm}) di luar keluarga @ai-sdk/* yang dikenal`, `pastikan ${at}.npm memang paket provider yang terpasang; bila typo, perbaiki ke paket @ai-sdk/* yang dimaksud`)
        }
        if (p.options !== undefined && !isObject(p.options)) {
          err(`${at}.options`, `options provider "${name}" harus berupa objek`, `ubah ${at}.options menjadi objek`)
        } else if (isObject(p.options)) {
          const baseURL = p.options.baseURL
          if (baseURL !== undefined && (typeof baseURL !== "string" || !baseURL.trim())) {
            err(`${at}.options.baseURL`, `baseURL provider "${name}" harus string tidak kosong bila diisi`, `isi ${at}.options.baseURL dengan URL API provider, atau hapus field-nya`)
          }
          const apiKey = p.options.apiKey
          if (typeof apiKey === "string" && !apiKey.trim()) {
            err(`${at}.options.apiKey`, `apiKey provider "${name}" berupa string kosong`, `isi apiKey, rujuk env var, atau hapus field-nya (provider OAuth/env tidak wajib apiKey)`)
          }
        }
        if (p.models !== undefined && !isObject(p.models)) {
          err(`${at}.models`, `models provider "${name}" harus berupa objek`, `ubah ${at}.models menjadi objek {<nama-model>: {...}}`)
        }
      }
    }
  }

  for (const listKey of ["plugins", "plugin"] as const) {
    const list = raw[listKey]
    if (list === undefined) continue
    if (!Array.isArray(list)) {
      err(listKey, `${listKey} harus berupa array`, `ubah ${listKey} menjadi array berisi path/paket plugin`)
    } else {
      list.forEach((e, i) => {
        const ok = typeof e === "string" || (isObject(e) && typeof e.package === "string")
        if (!ok) warn(`${listKey}[${i}]`, `entri ${listKey} ke-${i + 1} bukan string path/paket maupun {package}`, `perbaiki entri ${listKey} ke-${i + 1} menjadi string path direktori plugin atau {package: "..."}`)
      })
    }
  }

  if (raw.mcp !== undefined) {
    if (!isObject(raw.mcp)) {
      err("mcp", "mcp harus berupa objek server", "ubah mcp menjadi objek {<nama-server>: {...}}")
    } else {
      for (const [name, srv] of Object.entries(raw.mcp)) {
        const at = `mcp.${name}`
        if (/[@/\\:\s]/.test(name)) {
          err(at, `nama server MCP "${name}" mengandung karakter terlarang (@ / \\ : spasi) — pola ini pernah membuat OpenCode gagal start`, `ganti nama server menjadi nama sederhana, mis. tanpa scope npm: "sequential-thinking"`)
          continue
        }
        if (!isObject(srv)) {
          err(at, `server MCP "${name}" harus berupa objek`, `bentuk entri ${at} menjadi objek konfigurasi server`)
          continue
        }
        const extra = Object.keys(srv).filter((k) => !MCP_ALLOWED_FIELDS.has(k))
        if (extra.length) {
          warn(at, `server MCP "${name}" membawa field non-standar: ${extra.join(", ")}`, `hapus field non-standar pada ${at} dari config mcp (field UI seperti description/tags tidak boleh ditulis ke config)`)
        }
      }
    }
  }

  if (raw.agent !== undefined && !isObject(raw.agent)) {
    err("agent", "agent harus berupa objek", "ubah agent menjadi objek {<nama-agent>: {...}}")
  }
  return issues
}

// --- validasi skill terpasang --------------------------------------------------

export interface SkillIssue {
  path: string
  message: string
  fix: string
}

function skillFrontmatterField(text: string, field: string): string {
  if (!text.startsWith("---")) return ""
  const end = text.indexOf("\n---", 3)
  if (end < 0) return ""
  const block = text.slice(3, end)
  for (const line of block.split("\n")) {
    const m = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/)
    if (m && m[1] === field) return m[2].trim().replace(/^["']|["']$/g, "")
  }
  return ""
}

export function validateSkills(dirs: string[]): { found: number; issues: SkillIssue[] } {
  const issues: SkillIssue[] = []
  const seen = new Set<string>()
  let found = 0
  for (const base of dirs) {
    let entries: string[] = []
    try {
      entries = fs.readdirSync(base)
    } catch {
      continue
    }
    for (const ent of entries.sort()) {
      const skillMd = path.join(base, ent, "SKILL.md")
      const key = path.resolve(skillMd)
      if (seen.has(key)) continue
      seen.add(key)
      let text: string
      try {
        text = fs.readFileSync(skillMd, "utf8")
      } catch {
        continue
      }
      found++
      if (!skillFrontmatterField(text, "name")) {
        issues.push({ path: skillMd, message: `skill "${ent}" tidak punya frontmatter name`, fix: `tambahkan field name di frontmatter ${skillMd}` })
      }
      if (!skillFrontmatterField(text, "description")) {
        issues.push({ path: skillMd, message: `skill "${ent}" tidak punya frontmatter description`, fix: `tambahkan field description di frontmatter ${skillMd} (dipakai untuk pemilihan skill)` })
      }
    }
  }
  return { found, issues }
}
