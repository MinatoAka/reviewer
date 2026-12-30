import { execFileSync } from "node:child_process"
import * as fs from "node:fs"
import * as path from "node:path"
import { SKIP_DIRS, findOnPath, resolveInside, runCapture } from "./review.ts"

// Statistik baris per bahasa (files/code/comments/blanks) ala tokei:
// bila biner tokei tersedia dipakai untuk akurasi penuh (komentar
// multi-baris/nested, string sadar, bahasa tertanam), selain itu
// penghitung native heuristik yang sadar .gitignore (git ls-files)
// dan melewatkan file biner — cukup untuk menjawab "seberapa besar
// codebase ini" tanpa membaca file satu per satu ke konteks.

export interface LocLanguage {
  language: string
  files: number
  lines: number
  code: number
  comments: number
  blanks: number
}

export interface LocTotals {
  files: number
  lines: number
  code: number
  comments: number
  blanks: number
}

export interface LocResult {
  ok: boolean
  source: "tokei" | "native"
  path: string
  truncated?: boolean
  /** Diisi bila biner tokei ada tetapi gagal (spawn/timeout/parse) lalu
   *  jatuh ke penghitung native — supaya penurunan akurasi terlihat,
   *  bukan diam-diam. */
  tokei_error?: string
  languages: LocLanguage[]
  totals: LocTotals
  top_files?: Array<{ file: string; lines: number; code: number }>
  error?: string
}

const MAX_FILES = 5000
const MAX_FILE_BYTES = 1_000_000

const LANG_BY_EXT: Record<string, string> = {
  ".go": "Go",
  ".py": "Python",
  ".js": "JavaScript",
  ".mjs": "JavaScript",
  ".cjs": "JavaScript",
  ".jsx": "JavaScript",
  ".ts": "TypeScript",
  ".tsx": "TypeScript",
  ".rs": "Rust",
  ".java": "Java",
  ".c": "C",
  ".h": "C",
  ".cpp": "C++",
  ".cxx": "C++",
  ".cc": "C++",
  ".hpp": "C++",
  ".cs": "C#",
  ".rb": "Ruby",
  ".php": "PHP",
  ".sh": "Shell",
  ".bash": "Shell",
  ".zsh": "Shell",
  ".sql": "SQL",
  ".md": "Markdown",
  ".markdown": "Markdown",
  ".json": "JSON",
  ".yml": "YAML",
  ".yaml": "YAML",
  ".toml": "TOML",
  ".html": "HTML",
  ".htm": "HTML",
  ".css": "CSS",
  ".scss": "SCSS",
  ".swift": "Swift",
  ".kt": "Kotlin",
  ".kts": "Kotlin",
  ".scala": "Scala",
  ".v": "V",
  ".lua": "Lua",
  ".pl": "Perl",
  ".r": "R",
}

const LANG_BY_NAME: Record<string, string> = {
  Dockerfile: "Dockerfile",
  Makefile: "Makefile",
  "CMakeLists.txt": "CMake",
}

const LINE_COMMENT_PREFIXES: Record<string, string[]> = {
  Go: ["//"],
  Rust: ["//"],
  JavaScript: ["//"],
  TypeScript: ["//"],
  Java: ["//"],
  C: ["//"],
  "C++": ["//"],
  "C#": ["//"],
  Swift: ["//"],
  Kotlin: ["//"],
  Scala: ["//"],
  V: ["//"],
  Python: ["#"],
  Shell: ["#"],
  Ruby: ["#"],
  Perl: ["#"],
  YAML: ["#"],
  TOML: ["#"],
  SQL: ["--"],
  Lua: ["--"],
  R: ["#"],
}

const BLOCK_COMMENT_PAIRS: Record<string, [string, string]> = {
  Go: ["/*", "*/"],
  Rust: ["/*", "*/"],
  JavaScript: ["/*", "*/"],
  TypeScript: ["/*", "*/"],
  Java: ["/*", "*/"],
  C: ["/*", "*/"],
  "C++": ["/*", "*/"],
  "C#": ["/*", "*/"],
  Swift: ["/*", "*/"],
  Kotlin: ["/*", "*/"],
  Scala: ["/*", "*/"],
  V: ["/*", "*/"],
  CSS: ["/*", "*/"],
  SCSS: ["/*", "*/"],
  HTML: ["<!--", "-->"],
  SQL: ["/*", "*/"],
  Python: ['"""', '"""'],
}

function languageOf(rel: string): string | undefined {
  const byName = LANG_BY_NAME[path.posix.basename(rel)]
  if (byName) return byName
  return LANG_BY_EXT[path.extname(rel).toLowerCase()]
}

interface FileCount {
  lines: number
  code: number
  comments: number
  blanks: number
}

function countLines(content: string, language: string): FileCount {
  const out: FileCount = { lines: 0, code: 0, comments: 0, blanks: 0 }
  const prefixes = LINE_COMMENT_PREFIXES[language] ?? []
  const block = BLOCK_COMMENT_PAIRS[language]
  let inBlock: [string, string] | undefined
  const rawLines = content.split("\n")
  // Newline terakhir file tidak menciptakan baris kosong tambahan.
  if (rawLines.length > 1 && rawLines[rawLines.length - 1] === "") rawLines.pop()
  for (const raw of rawLines) {
    out.lines++
    const trimmed = raw.trim()
    if (!trimmed) {
      out.blanks++
      continue
    }
    if (language === "Markdown") {
      out.comments++
      continue
    }
    if (inBlock) {
      out.comments++
      if (trimmed.includes(inBlock[1])) inBlock = undefined
      continue
    }
    if (block && trimmed.startsWith(block[0])) {
      out.comments++
      if (!trimmed.slice(block[0].length).includes(block[1])) inBlock = block
      continue
    }
    if (prefixes.some((p) => trimmed.startsWith(p))) {
      out.comments++
      continue
    }
    out.code++
  }
  return out
}

function isInside(rootAbs: string, abs: string): boolean {
  const rel = path.relative(rootAbs, abs)
  return rel === "" || (!rel.startsWith(".." + path.sep) && rel !== ".." && !path.isAbsolute(rel))
}

/** Enumerasi file via git ls-files dari direktori target itu sendiri
 * (output relatif terhadap target — basis path selalu konsisten). */
function listViaGit(rootAbs: string, targetAbs: string): string[] | undefined {
  let out: string
  try {
    out = execFileSync("git", ["-C", targetAbs, "ls-files", "--cached", "--others", "--exclude-standard", "--", "."], {
      encoding: "utf8",
      timeout: 30000,
      maxBuffer: 8_000_000,
      stdio: ["ignore", "pipe", "ignore"],
    })
  } catch {
    return undefined
  }
  const absList: string[] = []
  for (const line of out.split("\n")) {
    const rel = line.trim()
    if (!rel) continue
    if (rel.split("/").length - 1 > 8) continue
    const abs = path.join(targetAbs, rel)
    if (!isInside(rootAbs, abs)) continue
    absList.push(abs)
  }
  return absList
}

function listViaWalk(targetAbs: string): string[] {
  const out: string[] = []
  const visit = (absDir: string, depth: number): void => {
    if (out.length >= MAX_FILES) return
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(absDir, { withFileTypes: true })
    } catch {
      return
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const ent of entries) {
      if (out.length >= MAX_FILES) return
      const abs = path.join(absDir, ent.name)
      if (ent.isSymbolicLink()) continue
      if (ent.isDirectory()) {
        if (SKIP_DIRS.has(ent.name) || (ent.name.startsWith(".") && ent.name !== ".github")) continue
        if (depth < 8) visit(abs, depth + 1)
        continue
      }
      if (ent.isFile()) out.push(abs)
    }
  }
  visit(targetAbs, 0)
  return out
}

function countNative(rootAbs: string, targetAbs: string, wantFiles: boolean) {
  const absList = listViaGit(rootAbs, targetAbs) ?? listViaWalk(targetAbs)
  const byLang = new Map<string, LocLanguage & { _files: number }>()
  const perFile: Array<{ file: string; lines: number; code: number }> = []
  let truncated = absList.length > MAX_FILES
  for (const abs of absList.slice(0, MAX_FILES)) {
    const rel = path.relative(rootAbs, abs).split(path.sep).join("/")
    const language = languageOf(rel)
    if (!language) continue
    let buf: Buffer
    try {
      const st = fs.statSync(abs)
      if (!st.isFile() || st.size > MAX_FILE_BYTES) continue
      buf = fs.readFileSync(abs)
    } catch {
      continue
    }
    if (buf.subarray(0, 8192).includes(0)) continue
    const c = countLines(buf.toString("utf8"), language)
    const row = byLang.get(language) ?? { language, files: 0, lines: 0, code: 0, comments: 0, blanks: 0, _files: 0 }
    row.files++
    row.lines += c.lines
    row.code += c.code
    row.comments += c.comments
    row.blanks += c.blanks
    byLang.set(language, row)
    if (wantFiles) perFile.push({ file: rel, lines: c.lines, code: c.code })
  }
  const languages = [...byLang.values()]
    .map(({ _files, ...rest }) => rest)
    .sort((a, b) => b.code - a.code || b.lines - a.lines)
  perFile.sort((a, b) => b.lines - a.lines)
  return { languages, perFile: perFile.slice(0, 20), truncated }
}

interface TokeiNode {
  code?: number
  comments?: number
  blanks?: number
  lines?: number
  children?: Record<string, TokeiNode>
  reports?: Array<{ name?: string; stats?: { code?: number; comments?: number; blanks?: number; lines?: number } }>
}

export function parseTokeiJson(
  text: string,
  rootAbs = "",
): { languages: LocLanguage[]; topFiles: Array<{ file: string; lines: number; code: number }> } | undefined {
  let data: Record<string, TokeiNode>
  try {
    data = JSON.parse(text) as Record<string, TokeiNode>
  } catch {
    return undefined
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) return undefined
  const languages: LocLanguage[] = []
  const topFiles: Array<{ file: string; lines: number; code: number }> = []
  // Tokei mengklasifikasi berdasarkan ekstensi saja; file biner bernama
  // .go ikut terhitung. Jalur native melewati file ber-NUL (baris 262) —
  // jalur tokei menyamakan perilaku itu dengan menyaring report biner
  // dan mengurangkan statistiknya dari total bahasa (fixture lama tanpa
  // rootAbs tetap berperilaku seperti sebelumnya).
  const isBinaryReport = (name: string): boolean => {
    if (!rootAbs) return false
    const abs = path.isAbsolute(name) ? name : path.join(rootAbs, name)
    try {
      return fs.readFileSync(abs).subarray(0, 8192).includes(0)
    } catch {
      return false
    }
  }
  // Ekstensi .v bertabrakan: tokei mengklasifikasikannya sebagai Coq.
  // File yang isinya terbaca sebagai V (module/fn/mut/:= tanpa token
  // vernakular Coq) dihitung ulang sebagai V secara native dan
  // dipindahkan dari bucket Coq — tanpa ini proyek V selalu tampil
  // sebagai bahasa yang salah di mesin yang punya tokei.
  const looksLikeV = (text: string): boolean => {
    const coqHits = (text.match(/\b(Theorem|Lemma|Proof|Qed|Definition|Inductive|Fixpoint|Require\s+Import)\b/g) ?? []).length
    const vHits = (text.match(/(^|\n)\s*(?:module\s+\w+|fn\s+\w+\s*\(|pub\s+fn\s|mut\s+\w+\s*:=|import\s+\w+)/g) ?? []).length
    return vHits > coqHits
  }
  const countVText = (text: string): { code: number; comments: number; blanks: number; lines: number } => {
    const lines = text.split("\n")
    if (lines.length && lines[lines.length - 1] === "") lines.pop()
    let code = 0
    let comments = 0
    let blanks = 0
    let inBlock = false
    for (const raw of lines) {
      const t = raw.trim()
      if (inBlock) {
        comments++
        if (t.includes("*/")) inBlock = false
        continue
      }
      if (!t) {
        blanks++
      } else if (t.startsWith("//")) {
        comments++
      } else if (t.startsWith("/*")) {
        comments++
        if (!t.includes("*/")) inBlock = true
      } else {
        code++
      }
    }
    return { code, comments, blanks, lines: lines.length }
  }
  const vFileStats = new Map<string, { code: number; comments: number; blanks: number; lines: number }>()
  if (rootAbs && data.Coq?.reports?.length) {
    for (const r of data.Coq.reports) {
      const name = typeof r.name === "string" ? r.name : ""
      if (!name.toLowerCase().endsWith(".v")) continue
      const abs = path.isAbsolute(name) ? name : path.join(rootAbs, name)
      try {
        const text = fs.readFileSync(abs, "utf8")
        if (looksLikeV(text)) vFileStats.set(name, countVText(text))
      } catch {}
    }
  }
  const accumulate = (node: TokeiNode, acc: { code: number; comments: number; blanks: number; lines: number }) => {
    const code = Number(node.code ?? 0) || 0
    const comments = Number(node.comments ?? 0) || 0
    const blanks = Number(node.blanks ?? 0) || 0
    acc.code += code
    acc.comments += comments
    acc.blanks += blanks
    // Total bahasa tokei tidak punya field lines; turunkan dari komponennya.
    acc.lines += Number(node.lines ?? 0) || code + comments + blanks
    for (const child of Object.values(node.children ?? {})) accumulate(child, acc)
  }
  const vBuckets: Array<{ name: string; code: number; comments: number; blanks: number; lines: number }> = []
  for (const [name, node] of Object.entries(data)) {
    if (name === "Total" || !node || typeof node !== "object") continue
    const acc = { code: 0, comments: 0, blanks: 0, lines: 0 }
    accumulate(node, acc)
    let fileCount = 0
    for (const r of node.reports ?? []) {
      const lines = Number(r.stats?.lines ?? 0) || 0
      const code = Number(r.stats?.code ?? 0) || 0
      if (typeof r.name === "string" && isBinaryReport(r.name)) {
        acc.code = Math.max(0, acc.code - code)
        acc.comments = Math.max(0, acc.comments - (Number(r.stats?.comments ?? 0) || 0))
        acc.blanks = Math.max(0, acc.blanks - (Number(r.stats?.blanks ?? 0) || 0))
        acc.lines = Math.max(0, acc.lines - lines)
        continue
      }
      const vStats = typeof r.name === "string" ? vFileStats.get(r.name) : undefined
      if (vStats) {
        acc.code = Math.max(0, acc.code - code)
        acc.comments = Math.max(0, acc.comments - (Number(r.stats?.comments ?? 0) || 0))
        acc.blanks = Math.max(0, acc.blanks - (Number(r.stats?.blanks ?? 0) || 0))
        acc.lines = Math.max(0, acc.lines - lines)
        vBuckets.push({ name: String(r.name), ...vStats })
        continue
      }
      fileCount++
      if (typeof r.name === "string") topFiles.push({ file: r.name, lines, code })
    }
    if (name === "Coq" && fileCount === 0 && vBuckets.length) continue
    languages.push({ language: name, files: fileCount, ...acc })
  }
  if (vBuckets.length) {
    const sum = vBuckets.reduce(
      (s, b) => ({ code: s.code + b.code, comments: s.comments + b.comments, blanks: s.blanks + b.blanks, lines: s.lines + b.lines }),
      { code: 0, comments: 0, blanks: 0, lines: 0 },
    )
    languages.push({ language: "V", files: vBuckets.length, ...sum })
    for (const b of vBuckets) topFiles.push({ file: b.name, lines: b.lines, code: b.code })
  }
  languages.sort((a, b) => b.code - a.code || b.lines - a.lines)
  topFiles.sort((a, b) => b.lines - a.lines)
  return { languages, topFiles: topFiles.slice(0, 20) }
}

function totalsOf(languages: LocLanguage[]): LocTotals {
  return languages.reduce<LocTotals>(
    (s, l) => ({
      files: s.files + l.files,
      lines: s.lines + l.lines,
      code: s.code + l.code,
      comments: s.comments + l.comments,
      blanks: s.blanks + l.blanks,
    }),
    { files: 0, lines: 0, code: 0, comments: 0, blanks: 0 },
  )
}

export async function summarizeLoc(
  root: string,
  input: { path?: string; files?: boolean } = {},
  signal?: AbortSignal,
): Promise<LocResult> {
  // realpath: git mengembalikan path ter-resolve (mis. /root adalah
  // symlink di Termux) — tanpa ini semua perbandingan inside gagal.
  let rootAbs = path.resolve(root)
  try {
    rootAbs = fs.realpathSync(rootAbs)
  } catch {}
  const targetAbs = input.path ? resolveInside(rootAbs, input.path)?.abs : rootAbs
  if (!targetAbs) {
    return {
      ok: false,
      source: "native",
      path: String(input.path ?? ""),
      languages: [],
      totals: { files: 0, lines: 0, code: 0, comments: 0, blanks: 0 },
      error: `path di luar proyek: ${input.path}`,
    }
  }
  const relDisplay = path.relative(rootAbs, targetAbs).split(path.sep).join("/") || "."

  let tokeiError: string | undefined
  if (findOnPath("tokei")) {
    const args = ["--output", "json"]
    if (input.files) args.push("--files")
    args.push(targetAbs)
    const run = await runCapture({ program: "tokei", args, cwd: rootAbs, timeoutMs: 180000, signal, maxOutputChars: 4_000_000 })
    if (run.spawnError) {
      tokeiError = `spawn gagal: ${run.spawnError}`
    } else if (run.timedOut) {
      tokeiError = "timeout 180 detik"
    } else if (!run.aborted) {
      const hitCap = run.output.length >= 4_000_000
      const parsed = parseTokeiJson(run.output, rootAbs)
      if (parsed) {
        return {
          ok: true,
          source: "tokei",
          path: relDisplay,
          languages: parsed.languages,
          totals: totalsOf(parsed.languages),
          ...(input.files ? { top_files: parsed.topFiles } : {}),
        }
      }
      tokeiError = hitCap ? "output terpotong batas 4 juta char; JSON tidak utuh" : "output JSON tidak terparse"
    }
  }

  const native = countNative(rootAbs, targetAbs, input.files === true)
  return {
    ok: true,
    source: "native",
    path: relDisplay,
    ...(tokeiError ? { tokei_error: tokeiError } : {}),
    ...(native.truncated ? { truncated: true } : {}),
    languages: native.languages,
    totals: totalsOf(native.languages),
    ...(input.files ? { top_files: native.perFile } : {}),
  }
}
