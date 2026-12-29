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
  issues.push(...validateContextBudget(raw))
  return issues
}

// --- validasi anggaran konteks (compaction + tool_output) ---------------------
// Menjaga drift konfigurasi konteks terdeteksi: tipe salah = error (host bisa
// menolak/mengabaikan diam-diam), nilai ekstrem = warning (sah tapi mengalahkan
// tujuan pemangkasan). String persen "20%" adalah bentuk sah buffer di config
// live; angka buffer diterima 0..100 apa adanya.
export function validateContextBudget(raw: unknown): ConfigStructureIssue[] {
  if (!isObject(raw)) return []
  const issues: ConfigStructureIssue[] = []
  const err = (path: string, message: string, fix: string) => issues.push({ level: "error", path, message, fix })
  const warn = (path: string, message: string, fix: string) => issues.push({ level: "warning", path, message, fix })

  const compaction = raw.compaction
  if (compaction !== undefined) {
    if (!isObject(compaction)) {
      err("compaction", "compaction harus berupa objek", "ubah compaction menjadi objek {auto, buffer, keep} atau hapus field-nya")
    } else {
      if (compaction.auto !== undefined && typeof compaction.auto !== "boolean") {
        err("compaction.auto", "compaction.auto harus boolean", "isi compaction.auto dengan true/false (false hanya bila autocompaction ditangani plugin lain yang disengaja)")
      }
      const buffer = compaction.buffer
      if (buffer !== undefined) {
        if (typeof buffer === "string") {
          const m = buffer.trim().match(/^(\d+(?:\.\d+)?)%$/)
          if (!m || Number(m[1]) <= 0 || Number(m[1]) > 100) {
            err("compaction.buffer", `compaction.buffer "${buffer}" bukan persen sah (0–100)`, 'isi compaction.buffer dengan persen seperti "20%"')
          }
        } else if (typeof buffer === "number") {
          if (!Number.isFinite(buffer) || buffer <= 0) {
            err("compaction.buffer", "compaction.buffer harus angka positif", 'isi compaction.buffer dengan persen seperti "20%" atau angka 0–100')
          } else if (buffer > 100) {
            warn("compaction.buffer", `compaction.buffer ${buffer} melebihi 100 — di luar makna persen`, "turunkan compaction.buffer ke rentang 0–100")
          }
        } else {
          err("compaction.buffer", "compaction.buffer harus string persen atau angka", 'isi compaction.buffer dengan persen seperti "20%"')
        }
      }
      const keep = compaction.keep
      if (keep !== undefined) {
        if (!isObject(keep)) {
          err("compaction.keep", "compaction.keep harus berupa objek", "ubah compaction.keep menjadi objek {tokens: <angka positif>} atau hapus field-nya")
        } else if (keep.tokens !== undefined) {
          const t = keep.tokens
          if (typeof t !== "number" || !Number.isSafeInteger(t) || t <= 0) {
            err("compaction.keep.tokens", "compaction.keep.tokens harus bilangan bulat positif", "isi compaction.keep.tokens dengan jumlah token yang dipertahankan (mis. 8000)")
          } else if (t > 1_000_000) {
            warn("compaction.keep.tokens", `compaction.keep.tokens ${t} token sangat besar — compaction nyaris tidak pernah berjalan`, "turunkan compaction.keep.tokens ke nilai yang wajar untuk modelmu (umumnya ribuan–puluhan ribu)")
          }
        }
      }
    }
  }

  const toolOutput = raw.tool_output
  if (toolOutput !== undefined) {
    if (!isObject(toolOutput)) {
      err("tool_output", "tool_output harus berupa objek", "ubah tool_output menjadi objek {max_lines, max_bytes} atau hapus field-nya")
    } else {
      const lines = toolOutput.max_lines
      if (lines !== undefined) {
        if (typeof lines !== "number" || !Number.isSafeInteger(lines) || lines <= 0) {
          err("tool_output.max_lines", "tool_output.max_lines harus bilangan bulat positif", "isi tool_output.max_lines dengan batas baris output tool (default host 2000)")
        } else if (lines > 20_000) {
          warn("tool_output.max_lines", `tool_output.max_lines ${lines} baris sangat besar — output tool besar lolos utuh ke konteks`, "pertimbangkan menurunkan tool_output.max_lines (default host 2000)")
        }
      }
      const bytes = toolOutput.max_bytes
      if (bytes !== undefined) {
        if (typeof bytes !== "number" || !Number.isSafeInteger(bytes) || bytes <= 0) {
          err("tool_output.max_bytes", "tool_output.max_bytes harus bilangan bulat positif", "isi tool_output.max_bytes dengan batas byte output tool (default host 51200)")
        } else if (bytes > 1_000_000) {
          warn("tool_output.max_bytes", `tool_output.max_bytes ${bytes} byte melebihi 1MB — pemotongan output praktis mati`, "pertimbangkan menurunkan tool_output.max_bytes (default host 51200)")
        }
      }
    }
  }
  return issues
}

// --- validasi skill terpasang --------------------------------------------------

export interface SkillIssue {
  path: string
  message: string
  fix: string
}

const SKILL_ALLOWED_KEYS = new Set([
  "name",
  "description",
  "license",
  "allowed-tools",
  "metadata",
  "compatibility",
  "disable-model-invocation",
])

const SKILL_BOOLEAN_LIKE = new Set(["true", "false", "yes", "no", "on", "off", "1", "0"])

interface SkillFrontmatterEntry {
  key: string
  value: string
  quoted: boolean
}

function parseSkillFrontmatter(textIn: string): { entries: SkillFrontmatterEntry[]; block: string } {
  const text = textIn.replace(/\r\n/g, "\n")
  if (!text.startsWith("---")) return { entries: [], block: "" }
  const end = text.indexOf("\n---", 3)
  if (end < 0) return { entries: [], block: "" }
  const block = text.slice(3, end)
  const entries: SkillFrontmatterEntry[] = []
  for (const line of block.split("\n")) {
    const m = line.match(/^([A-Za-z_][\w-]*)\s*:\s*(.*)$/)
    if (!m) continue
    const raw = m[2].trim()
    const quoted = raw.startsWith('"') || raw.startsWith("'")
    const value = quoted && raw.length >= 2 && raw.endsWith(raw[0]) ? raw.slice(1, -1) : raw
    entries.push({ key: m[1], value, quoted })
  }
  return { entries, block }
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
      const push = (message: string, fix: string) => issues.push({ path: skillMd, message, fix })
      const { entries: fm, block } = parseSkillFrontmatter(text)
      const byKey = new Map(fm.map((e) => [e.key, e]))
      const get = (k: string) => byKey.get(k)?.value ?? ""

      if (!get("name")) {
        push(`skill "${ent}" tidak punya frontmatter name`, `tambahkan field name di frontmatter ${skillMd}`)
      }
      if (!get("description")) {
        push(`skill "${ent}" tidak punya frontmatter description`, `tambahkan field description di frontmatter ${skillMd} (dipakai untuk pemilihan skill)`)
      }

      // Nilai tak-terquote berisi ": " atau diakhiri ":" adalah YAML tak
      // valid — runtime OpenCode membuang skill semacam itu diam-diam.
      for (const e of fm) {
        if (!e.quoted && (/:[ \t]/.test(e.value) || e.value.endsWith(":"))) {
          push(
            `skill "${ent}": nilai frontmatter '${e.key}' mengandung ": " tanpa kutip (YAML tidak valid, skill akan dibuang runtime)`,
            `kutip nilai ${e.key} di frontmatter ${skillMd}, mis. ${e.key}: "teks anda di sini"`,
          )
        }
      }

      const unknownKeys = [...byKey.keys()].filter((k) => /^[a-z][a-z0-9_-]*$/.test(k) && !SKILL_ALLOWED_KEYS.has(k)).sort()
      if (unknownKeys.length) {
        push(
          `skill "${ent}" punya key frontmatter tak dikenal: ${unknownKeys.join(", ")}`,
          `hapus key ${unknownKeys.join(", ")} dari ${skillMd} (yang diizinkan: ${[...SKILL_ALLOWED_KEYS].sort().join(", ")})`,
        )
      }

      const name = get("name")
      if (name) {
        if (!/^[a-z0-9-]+$/.test(name)) {
          push(`skill "${ent}": name "${name}" tidak cocok ^[a-z0-9-]+$`, `gunakan hanya huruf kecil, angka, dan hyphen pada name di ${skillMd}`)
        }
        if (name.startsWith("-") || name.endsWith("-") || name.includes("--")) {
          push(`skill "${ent}": name "${name}" tidak boleh diawali/diakhiri hyphen atau mengandung "--"`, `rapikan name di ${skillMd} menjadi satu rangkaian hyphen tunggal`)
        }
        if (name.length > 64) {
          push(`skill "${ent}": name ${name.length} karakter melebihi maks 64`, `persingkat name di ${skillMd} menjadi maks 64 karakter`)
        }
      }

      const description = get("description")
      if (description) {
        if (description.includes("<") || description.includes(">")) {
          push(`skill "${ent}": description mengandung < atau >`, `hapus karakter < > dari description di ${skillMd}`)
        }
        if (description.length > 1024) {
          push(`skill "${ent}": description ${description.length} karakter melebihi maks 1024`, `persingkat description di ${skillMd} menjadi maks 1024 karakter`)
        }
      }

      const compatibility = get("compatibility")
      if (compatibility && compatibility.trim().length > 500) {
        push(`skill "${ent}": compatibility ${compatibility.trim().length} karakter melebihi maks 500`, `persingkat compatibility di ${skillMd}`)
      }

      const booleanCheck = (fieldLabel: string, rawValue: string | undefined) => {
        if (rawValue === undefined) return
        const v = rawValue.trim().toLowerCase()
        if (!SKILL_BOOLEAN_LIKE.has(v)) {
          push(
            `skill "${ent}": nilai ${fieldLabel} "${rawValue.trim()}" bukan boolean yang dikenal runtime (true/false/yes/no/on/off/1/0) — nilai lain diabaikan diam-diam`,
            `set ${fieldLabel} menjadi true atau false di ${skillMd}`,
          )
        }
      }
      if (byKey.has("disable-model-invocation")) booleanCheck("disable-model-invocation", byKey.get("disable-model-invocation")?.value)
      const autoinvoke = block.match(/opencode\/autoinvoke\s*:\s*([^\s,}]+)/)
      if (autoinvoke) booleanCheck("metadata.opencode/autoinvoke", autoinvoke[1].replace(/^["']|["']$/g, ""))
    }
  }
  return { found, issues }
}
