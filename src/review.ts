import * as fs from "node:fs"
import * as path from "node:path"
import { spawn } from "node:child_process"
import { StringDecoder } from "node:string_decoder"

// Logika review: scope diff berbasis git, klasifikasi area risiko,
// dan scanner pola statis untuk code/security/performance/style.
// Semua heuristik deterministik — penilaian semantik logika tetap
// dilakukan model dari paket konteks yang disiapkan tool ini.

export interface Finding {
  file: string
  line: number
  severity: "high" | "medium" | "low"
  type: string
  message: string
  /** Penutupan setelah dicek ulang (pola resolved_findings open-pr-agent): hanya kategori manual yang bisa ditutup lewat reviewer_record resolvedReason. Temuan tertutup keluar dari gate report. */
  resolved?: { reason: string; at?: string }
}

export interface CaptureResult {
  code: number | null
  output: string
  timedOut: boolean
  aborted: boolean
  spawnError?: string
}

export async function runCapture(opts: {
  program: string
  args: string[]
  cwd: string
  timeoutMs?: number
  signal?: AbortSignal
  maxOutputChars?: number
}): Promise<CaptureResult> {
  if (opts.signal?.aborted) return { code: null, output: "", timedOut: false, aborted: true }
  const cap = opts.maxOutputChars ?? 1_000_000
  const timeoutMs = opts.timeoutMs ?? 60000
  return new Promise((resolve) => {
    let settled = false
    let timedOut = false
    let aborted = false
    let spawnError: string | undefined
    let output = ""
    const dec = new StringDecoder("utf8")
    let timer: ReturnType<typeof setTimeout> | undefined
    let killTimer: ReturnType<typeof setTimeout> | undefined
    const finish = (code: number | null) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      if (killTimer) clearTimeout(killTimer)
      opts.signal?.removeEventListener("abort", onAbort)
      output += dec.end()
      resolve({ code, output: output.slice(-cap), timedOut, aborted, spawnError })
    }
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(opts.program, opts.args, { cwd: opts.cwd, stdio: ["ignore", "pipe", "pipe"] })
    } catch (err) {
      resolve({ code: null, output: "", timedOut: false, aborted: false, spawnError: (err as Error).message })
      return
    }
    const onData = (d: Buffer) => {
      output = (output + dec.write(d)).slice(-cap * 2)
    }
    child.stdout?.on("data", onData)
    child.stderr?.on("data", onData)
    child.on("error", (err) => {
      spawnError = err.message
      finish(null)
    })
    child.on("close", (code) => finish(code))
    const terminate = (kind: "timeout" | "abort") => {
      if (settled) return
      if (kind === "timeout") timedOut = true
      else aborted = true
      try {
        child.kill("SIGTERM")
      } catch {}
      killTimer = setTimeout(() => {
        try {
          child.kill("SIGKILL")
        } catch {}
      }, 1500)
      killTimer.unref?.()
    }
    timer = setTimeout(() => terminate("timeout"), timeoutMs)
    timer.unref?.()
    const onAbort = () => terminate("abort")
    if (opts.signal) {
      if (opts.signal.aborted) terminate("abort")
      else opts.signal.addEventListener("abort", onAbort, { once: true })
    }
  })
}

/** Path .git/index.lock bila ada di repo yang membungkus cwd (termasuk gitdir dari file .git). */
export function findGitIndexLock(cwd: string): string | undefined {
  let dir = path.resolve(cwd)
  for (;;) {
    const gitPath = path.join(dir, ".git")
    try {
      const st = fs.statSync(gitPath)
      let gitDir: string | undefined
      if (st.isDirectory()) gitDir = gitPath
      else if (st.isFile()) {
        const m = fs.readFileSync(gitPath, "utf8").match(/^gitdir:\s*(.+)$/m)
        if (m) gitDir = path.resolve(dir, m[1].trim())
      }
      if (gitDir) {
        const lock = path.join(gitDir, "index.lock")
        return fs.existsSync(lock) ? lock : undefined
      }
    } catch {}
    const parent = path.dirname(dir)
    if (parent === dir) return undefined
    dir = parent
  }
}

/**
 * Tunggu index.lock hilang (operasi git lain — mis. commit agen —
 * sedang berjalan), maksimal timeout dari env
 * REVIEWER_INDEX_LOCK_TIMEOUT_MS (default 15000). Mengembalikan
 * pesan error jelas bila timeout/abort; undefined bila bebas.
 * Reviewer sendiri hanya menjalankan git read-only dan tidak pernah
 * membuat/meninggalkan lock.
 */
async function waitForGitIndexLock(cwd: string, signal?: AbortSignal): Promise<string | undefined> {
  const envTimeout = Number(process.env.REVIEWER_INDEX_LOCK_TIMEOUT_MS)
  const timeoutMs = Number.isFinite(envTimeout) && envTimeout >= 100 && envTimeout <= 60000 ? envTimeout : 15000
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const lock = findGitIndexLock(cwd)
    if (!lock) return undefined
    if (signal?.aborted) return `dibatalkan saat menunggu ${lock}`
    if (Date.now() >= deadline) {
      return `index.lock ada di ${lock} — operasi git lain mungkin sedang berjalan (reviewer menunggu ${Math.round(timeoutMs / 1000)}s). Bila tidak ada proses git yang hidup, file itu lock basi: hapus manual lalu coba lagi.`
    }
    await new Promise((r) => setTimeout(r, 250))
  }
}

async function git(root: string, args: string[], signal?: AbortSignal): Promise<CaptureResult> {
  const lockError = await waitForGitIndexLock(root, signal)
  if (lockError) {
    return { code: null, output: "", timedOut: false, aborted: signal?.aborted ?? false, spawnError: lockError }
  }
  return runCapture({ program: "git", args, cwd: root, timeoutMs: 30000, signal })
}

function toPosix(p: string): string {
  return p.split(path.sep).join("/")
}

export function resolveInside(root: string, input: string): { abs: string; rel: string } | undefined {
  const rootAbs = path.resolve(root)
  const abs = path.isAbsolute(input) ? path.resolve(input) : path.resolve(rootAbs, input)
  const rel = path.relative(rootAbs, abs)
  if (rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel)) return undefined
  let ancestor = abs
  for (;;) {
    try {
      fs.lstatSync(ancestor)
      break
    } catch {
      const parent = path.dirname(ancestor)
      if (parent === ancestor) return undefined
      ancestor = parent
    }
  }
  try {
    const realRoot = fs.realpathSync(rootAbs)
    const realAbs = path.join(fs.realpathSync(ancestor), path.relative(ancestor, abs))
    const relReal = path.relative(realRoot, realAbs)
    if (relReal === ".." || relReal.startsWith(".." + path.sep) || path.isAbsolute(relReal)) return undefined
  } catch {
    return undefined
  }
  return { abs, rel: toPosix(rel) }
}

// --- scope ------------------------------------------------------------------

export interface ScopeFile {
  path: string
  status?: string
  areas: string[]
}

export type ScopeResult =
  | {
      ok: true
      mode: string
      /** Direktori repo relatif terhadap root sesi ("." bila sama) */
      repo: string
      /** Path absolut root repo efektif (untuk pengumpulan file internal) */
      repoRootAbs: string
      files: ScopeFile[]
      commits: string[]
      areas: string[]
      stats: { insertions: number; deletions: number }
      truncated: boolean
    }
  | { ok: false; error: string }

function realpathOrResolve(p: string): string {
  try {
    return fs.realpathSync(p)
  } catch {
    return path.resolve(p)
  }
}

/**
 * Relatif terhadap root sesi, tapi kedua sisi di-realpath dulu biar
 * symlink/bind-mount nggak menghasilkan "../../../../data/..." sampah.
 * Bila hasil realpath menunjuk keluar root (mis. subrepo hanya bisa
 * dicapai lewat symlink di dalam root), nama logis symlink-nya yang
 * dipakai — tetap bersih dan masih menunjuk folder yang sama.
 */
function relFromRoot(rootAbs: string, abs: string, logicalAbs?: string): string {
  const rel = toPosix(path.relative(realpathOrResolve(rootAbs), realpathOrResolve(abs)))
  if (rel && rel !== ".." && !rel.startsWith("../")) return rel
  if (logicalAbs) {
    const logical = toPosix(path.relative(path.resolve(rootAbs), path.resolve(logicalAbs)))
    if (logical && logical !== ".." && !logical.startsWith("../") && !path.isAbsolute(logical)) return logical
  }
  return rel || "."
}

export type DetectRepoErrorKind = "outside_or_invalid" | "not_git" | "no_repo" | "multi_repo" | "index_locked"

export interface DetectRepoError {
  error: string
  /** Kode terstruktur — pemanggil JANGAN mencocokkan teks error manusia. */
  errorKind: DetectRepoErrorKind
  /** Alias kode yang sama, buat pemanggil yang lebih suka nama `code`. */
  code: DetectRepoErrorKind
  multiRepo?: boolean
  candidates?: string[]
}

export type DetectRepoResult = { abs: string; rel: string } | DetectRepoError

function detectError(error: string, errorKind: DetectRepoErrorKind, extra?: Partial<DetectRepoError>): DetectRepoError {
  return { error, errorKind, code: errorKind, ...extra }
}

/**
 * Tentukan root repo git: dari input repo eksplisit, dari repo yang
 * membungkus root sesi, atau dengan memindai subdirektori (kedalaman
 * 2) bila root sesi hanya folder induk berisi repo — kasus umum
 * workspace multi-proyek. Banyak kandidat = error berisi daftarnya.
 *
 * Hasil selalu dinormalisasi ke toplevel git asli (bukan subdir input
 * `repo`): file hasil diff memang relatif terhadap toplevel, jadi
 * subdir yang tidak dinormalisasi bikin pengumpulan file meleset dan
 * diam-diam memindai 0 file.
 */
export async function detectRepoRoot(
  root: string,
  inputRepo?: string,
  signal?: AbortSignal,
): Promise<DetectRepoResult> {
  const rootAbs = path.resolve(root)
  if (inputRepo) {
    const resolved = resolveInside(root, inputRepo)
    if (!resolved) return detectError(`repo di luar proyek atau tidak valid: ${inputRepo}`, "outside_or_invalid")
    const check = await git(resolved.abs, ["rev-parse", "--show-toplevel"], signal)
    if (check.spawnError?.includes("index.lock")) return detectError(check.spawnError, "index_locked")
    if (check.code !== 0 || !check.output.trim()) return detectError(`bukan git repository: ${inputRepo}`, "not_git")
    const logical = path.resolve(check.output.trim())
    const abs = realpathOrResolve(logical)
    return { abs, rel: relFromRoot(rootAbs, abs, logical) }
  }
  const top = await git(rootAbs, ["rev-parse", "--show-toplevel"], signal)
  if (top.spawnError?.includes("index.lock")) return detectError(top.spawnError, "index_locked")
  if (top.code === 0 && top.output.trim()) {
    const logical = path.resolve(top.output.trim())
    const abs = realpathOrResolve(logical)
    return { abs, rel: relFromRoot(rootAbs, abs, logical) }
  }
  const candidates: string[] = []
  // Symlink direktori diikuti (statSync), realpath yang sudah
  // dikunjungi dijaga biar symlink melingkar nggak looping.
  const visitedDirs = new Set<string>([realpathOrResolve(rootAbs)])
  const scanDir = (dir: string, depth: number) => {
    if (depth > 2 || candidates.length > 20) return
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      if (SKIP_DIRS.has(e.name) || e.name.startsWith(".")) continue
      const abs = path.join(dir, e.name)
      let st: fs.Stats
      try {
        st = fs.statSync(abs)
      } catch {
        continue
      }
      if (!st.isDirectory()) continue
      const real = realpathOrResolve(abs)
      if (visitedDirs.has(real)) continue
      visitedDirs.add(real)
      if (fs.existsSync(path.join(abs, ".git"))) candidates.push(abs)
      else scanDir(abs, depth + 1)
    }
  }
  scanDir(rootAbs, 1)
  const byReal = new Map<string, string>()
  for (const c of candidates) {
    const real = realpathOrResolve(c)
    if (!byReal.has(real)) byReal.set(real, c)
  }
  const realCandidates = [...byReal.keys()].sort()
  if (realCandidates.length === 1) {
    return { abs: realCandidates[0], rel: relFromRoot(rootAbs, realCandidates[0], byReal.get(realCandidates[0])) }
  }
  if (realCandidates.length > 1) {
    const names = realCandidates.map((c) => relFromRoot(rootAbs, c, byReal.get(c))).sort()
    return detectError(
      `ditemukan beberapa repository di bawah root sesi: ${names.join(", ")} — tentukan lewat input repo atau path`,
      "multi_repo",
      { multiRepo: true, candidates: realCandidates },
    )
  }
  return detectError("bukan git repository — scope diff butuh git (atau gunakan input path)", "no_repo")
}

export interface SharedRoot {
  abs: string
  rel: string
  isRepo: boolean
}

/**
 * Satu resolver root bersama untuk collect/save/record/report, supaya
 * tempat scanner menyimpan temuan selalu sama dengan tempat report
 * mencarinya — nggak ada lagi divergensi root antar-mode. Tanpa repo
 * eksplisit dan tanpa git sama sekali, fallback-nya root sesi; repo
 * ambigu (multi_repo) atau repo eksplisit yang invalid tetap error
 * terstruktur, bukan ditebak dari teks pesan.
 */
export async function resolveFindingsRoot(
  root: string,
  inputRepo?: string,
  signal?: AbortSignal,
): Promise<SharedRoot | DetectRepoError> {
  const detected = await detectRepoRoot(root, inputRepo, signal)
  if ("error" in detected) {
    if (!inputRepo && detected.errorKind !== "multi_repo" && detected.errorKind !== "index_locked") {
      return { abs: realpathOrResolve(path.resolve(root)), rel: ".", isRepo: false }
    }
    return detected
  }
  return { abs: detected.abs, rel: detected.rel, isRepo: true }
}

// Nama alias sesuai istilah "shared root resolver" di catatan audit.
export const resolveSharedRoot = resolveFindingsRoot

export interface CodeDecl {
  kind: string
  name: string
  signature: string
  line: number
  end_line: number
}

function braceBlockEnd(lines: string[], startIdx: number): number {
  let depth = 0
  let seenOpen = false
  let inBlockComment = false
  for (let i = startIdx; i < lines.length; i++) {
    const line = lines[i]
    let quote: string | undefined
    for (let j = 0; j < line.length; j++) {
      const ch = line[j]
      const next = line[j + 1] ?? ""
      if (inBlockComment) {
        if (ch === "*" && next === "/") {
          inBlockComment = false
          j++
        }
        continue
      }
      if (quote) {
        if (ch === "\\") j++
        else if (ch === quote) quote = undefined
        continue
      }
      if (ch === "/" && next === "/") break
      if (ch === "/" && next === "*") {
        inBlockComment = true
        j++
        continue
      }
      if (ch === '"' || ch === "'" || ch === "`") {
        quote = ch
        continue
      }
      if (ch === "{") {
        depth++
        seenOpen = true
      } else if (ch === "}") {
        depth--
        if (seenOpen && depth === 0) return i + 1
      }
    }
  }
  return lines.length
}

/**
 * Outline satu file: deklarasi + tanda tangan + rentang baris.
 * Go ditangani penuh (func termasuk receiver/generics, type
 * struct/interface/alias); Python via indentasi; bahasa lain
 * heuristik deklarasi umum. Cukup untuk navigasi tanpa membaca
 * file ratusan baris ke konteks.
 */
export function outlineCode(text: string, rel: string): CodeDecl[] {
  const ext = path.extname(rel).toLowerCase()
  const lines = text.split("\n")
  const decls: CodeDecl[] = []
  const push = (d: CodeDecl) => {
    if (decls.length < 200) decls.push({ ...d, signature: d.signature.replace(/\s+/g, " ").trim().slice(0, 240) })
  }
  if (ext === ".go") {
    for (let i = 0; i < lines.length && decls.length < 200; i++) {
      const line = lines[i]
      const funcLike = line.match(/^\s*func\s+(?:\(([^)]*)\)\s*)?[A-Za-z_]\w*\s*(\[[^\]]*\])?\s*\(/)
      if (funcLike) {
        let joined = line
        let braceIdx = line.includes("{") ? i : -1
        for (let j = i + 1; braceIdx < 0 && j < Math.min(lines.length, i + 8); j++) {
          joined += " " + lines[j].trim()
          if (lines[j].includes("{")) braceIdx = j
        }
        const m = joined.match(/^\s*func\s+(?:\(([^)]*)\)\s*)?([A-Za-z_]\w*)\s*(\[[^\]]*\])?\s*\((.*)\)\s*(.*?)\s*(?:\{|$)/)
        if (m) {
          const receiver = m[1] ? `(${m[1].trim()}) ` : ""
          const name = m[2]
          push({
            kind: receiver ? "method" : "func",
            name,
            signature: `func ${receiver}${name}${m[3] ?? ""}(${m[4].trim()}) ${m[5].trim()}`.trim(),
            line: i + 1,
            end_line: braceIdx >= 0 ? braceBlockEnd(lines, braceIdx) : i + 1,
          })
        }
        continue
      }
      const typeBlock = line.match(/^\s*type\s+(\w+)\s*(\[[^\]]*\]\s*)?(struct|interface)\b/)
      if (typeBlock) {
        push({
          kind: `type ${typeBlock[3]}`,
          name: typeBlock[1],
          signature: line.trim(),
          line: i + 1,
          end_line: line.includes("{") ? braceBlockEnd(lines, i) : i + 1,
        })
        continue
      }
      const typeAlias = line.match(/^\s*type\s+(\w+)\s*=/)
      if (typeAlias) {
        push({ kind: "type alias", name: typeAlias[1], signature: line.trim(), line: i + 1, end_line: i + 1 })
      }
    }
    return decls
  }
  if (ext === ".py") {
    for (let i = 0; i < lines.length && decls.length < 200; i++) {
      const m = lines[i].match(/^(\s*)(?:async\s+)?def\s+(\w+)\s*\(/) || lines[i].match(/^(\s*)class\s+(\w+)/)
      if (!m) continue
      const indent = m[1].length
      let end = lines.length
      for (let j = i + 1; j < lines.length; j++) {
        if (lines[j].trim() && (lines[j].match(/^\s*/)![0].length <= indent)) {
          end = j
          break
        }
      }
      push({
        kind: lines[i].includes("class ") && !lines[i].includes("def ") ? "class" : "func",
        name: m[2],
        signature: lines[i].trim(),
        line: i + 1,
        end_line: end,
      })
    }
    return decls
  }
  for (let i = 0; i < lines.length && decls.length < 200; i++) {
    const line = lines[i]
    const m =
      line.match(/^\s*(?:export\s+)?(?:async\s+)?function\s*\*?\s*(\w+)\s*\(/) ||
      line.match(/^\s*(?:export\s+)?(class|interface|type|enum)\s+(\w+)/) ||
      line.match(/^\s*(?:export\s+)?(?:const|let|var)\s+(\w+)\s*=/)
    if (!m) continue
    const kind = m[2] && ["class", "interface", "type", "enum"].includes(m[2]) ? m[2] : "decl"
    const name = m[2] && kind !== "decl" ? m[2] : m[1]
    push({
      kind,
      name,
      signature: line.trim(),
      line: i + 1,
      end_line: line.includes("{") ? braceBlockEnd(lines, i) : i + 1,
    })
  }
  return decls
}

export interface RefOccurrence {
  file: string
  line: number
  kind: "definition" | "reference" | "test" | "import"
  text: string
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

/**
 * Semua definisi/pemakaian satu simbol dalam cakupan (termasuk
 * test bila diminta), dikelompokkan pemanggil per file:baris.
 * Sadar selector Go (`pkg.Symbol`, `x.Method`) dan baris import;
 * nama sederhana dipakai untuk mencocokkan definisi outline.
 */
export function findSymbolReferences(
  scopeAbs: string,
  displayRoot: string,
  symbol: string,
  includeTests = true,
): { occurrences: RefOccurrence[]; truncated: boolean; files_scanned: number } {
  const simpleName = symbol.includes(".") ? symbol.split(".").pop()! : symbol
  const pattern = new RegExp(`(?<![A-Za-z0-9_])${escapeRegExp(symbol)}(?![A-Za-z0-9_])`, "g")
  const occurrences: RefOccurrence[] = []
  let truncated = false
  let filesScanned = 0
  const walk = (dir: string, depth: number): void => {
    if (depth > 6 || truncated) return
    let entries: fs.Dirent[]
    let baseDir = dir
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      // Scope bisa satu file: proses file itu saja.
      let st: fs.Stats
      try {
        st = fs.statSync(dir)
      } catch {
        return
      }
      if (!st.isFile()) return
      entries = [{ name: path.basename(dir), isDirectory: () => false, isFile: () => true }] as unknown as fs.Dirent[]
      baseDir = path.dirname(dir)
    }
    for (const e of entries) {
      if (truncated) return
      const abs = path.join(baseDir, e.name)
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name) && !e.name.startsWith(".")) walk(abs, depth + 1)
        continue
      }
      if (!e.isFile() || !CODE_EXTS.has(path.extname(e.name).toLowerCase())) continue
      const rel = path.relative(displayRoot, abs).split(path.sep).join("/")
      const isTest = /(_test\.go$|\.(test|spec)\.[tj]sx?$|__tests__)/.test(rel)
      if (isTest && !includeTests) continue
      let text: string
      try {
        if (fs.statSync(abs).size > 1_000_000) continue
        text = fs.readFileSync(abs, "utf8")
      } catch {
        continue
      }
      filesScanned++
      const declLines = new Map<number, CodeDecl>()
      for (const d of outlineCode(text, rel)) if (d.name === simpleName) declLines.set(d.line, d)
      const lines = text.split("\n")
      for (let i = 0; i < lines.length; i++) {
        pattern.lastIndex = 0
        const matches = lines[i].match(pattern)
        if (!matches) continue
        const lineNo = i + 1
        const isDef = declLines.has(lineNo)
        const isImport = /^\s*import\b/.test(lines[i]) || /^\s*['"]/.test(lines[i])
        for (let k = 0; k < matches.length; k++) {
          if (occurrences.length >= 500) {
            truncated = true
            return
          }
          occurrences.push({
            file: rel,
            line: lineNo,
            kind: isTest ? "test" : isDef ? "definition" : isImport ? "import" : "reference",
            text: lines[i].trim().slice(0, 220),
          })
          if (isDef) break
        }
      }
    }
  }
  walk(scopeAbs, 0)
  occurrences.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line)
  return { occurrences, truncated, files_scanned: filesScanned }
}

export function classifyAreas(relPath: string): string[] {
  const p = relPath.toLowerCase()
  const areas: string[] = []
  const has = (...needles: string[]) => needles.some((n) => p.includes(n))
  if (has("auth", "login", "session", "token", "password", "credential", "permission", "oauth", "jwt")) areas.push("auth")
  if (has("payment", "billing", "checkout", "price", "invoice", "transfer", "bank", "wallet")) areas.push("payment")
  if (has("migration", "schema", ".sql", "/db/", "database", "/model", "repository")) areas.push("database")
  if (has("goroutine", "thread", "lock", "atomic", "queue", "channel", "worker", "pool", "concurren")) areas.push("concurrency")
  if (has("http", "/api/", "server", "client", "fetch", "websocket", "grpc", "route")) areas.push("network")
  if (has("config", ".env", "setting", "secret")) areas.push("config")
  if (/\.(tsx|jsx|vue|svelte|css|scss|html)$/.test(p)) areas.push("ui")
  if (has("test", "spec", "__tests__")) areas.push("tests")
  return areas.length ? areas : ["general"]
}

// Himpunan skip kanonis SEMUA walker reviewer (inventory, loc,
// preflight): union dari daftar per-modul sebelumnya supaya aturan
// "direktori berat" tidak drift antar-file. Tambah nama di sini saja.
// ".github" tetap masuk scan walau berawalan titik (cek pemakai).
export const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  "coverage",
  ".next",
  ".nuxt",
  ".cache",
  "vendor",
])

export async function reviewerScope(
  root: string,
  input: { base?: string; staged?: boolean; path?: string; repo?: string },
  signal?: AbortSignal,
): Promise<ScopeResult> {
  // mode path: satu file/direktori eksplisit, tanpa git
  if (input.path) {
    const resolved = resolveInside(root, input.path)
    if (!resolved) return { ok: false, error: `path di luar proyek atau tidak valid: ${input.path}` }
    let stat: fs.Stats
    try {
      stat = fs.statSync(resolved.abs)
    } catch {
      return { ok: false, error: `tidak ditemukan: ${input.path}` }
    }
    const files: ScopeFile[] = []
    const collect = (abs: string, rel: string) => {
      if (files.length >= 500) return
      files.push({ path: rel, areas: classifyAreas(rel) })
    }
    if (stat.isFile()) {
      collect(resolved.abs, resolved.rel)
    } else if (stat.isDirectory()) {
      const walk = (dir: string): void => {
        if (files.length >= 500) return
        let entries: fs.Dirent[]
        try {
          entries = fs.readdirSync(dir, { withFileTypes: true })
        } catch {
          return
        }
        for (const e of entries) {
          const abs = path.join(dir, e.name)
          if (e.isDirectory()) {
            if (!SKIP_DIRS.has(e.name) && !e.name.startsWith(".")) walk(abs)
          } else if (e.isFile()) collect(abs, toPosix(path.relative(path.resolve(root), abs)))
        }
      }
      walk(resolved.abs)
    } else {
      return { ok: false, error: `bukan file/direktori: ${input.path}` }
    }
    return {
      ok: true,
      mode: "path",
      repo: ".",
      repoRootAbs: path.resolve(root),
      files: files.sort((a, b) => a.path.localeCompare(b.path)),
      commits: [],
      areas: [...new Set(files.flatMap((f) => f.areas))].sort(),
      stats: { insertions: 0, deletions: 0 },
      truncated: files.length >= 500,
    }
  }

  const detected = await detectRepoRoot(root, input.repo, signal)
  if ("error" in detected) return { ok: false, error: detected.error }
  const repoAbs = detected.abs
  const repoRel = detected.rel

  const mode = input.staged ? "staged" : input.base ? "base" : "worktree"
  const fileMap = new Map<string, string | undefined>()
  let commits: string[] = []

  if (input.staged) {
    const r = await git(repoAbs, ["diff", "--cached", "--name-only"], signal)
    for (const p of r.output.split("\n").map((s) => s.trim()).filter(Boolean)) fileMap.set(p, "staged")
    commits = (await git(repoAbs, ["log", "--oneline", "-20"], signal)).output.split("\n").filter(Boolean)
  } else if (input.base) {
    const verify = await git(repoAbs, ["rev-parse", "--verify", `${input.base}^{commit}`], signal)
    if (verify.code !== 0) return { ok: false, error: `ref base tidak ditemukan: ${input.base}` }
    const r = await git(repoAbs, ["diff", "--name-only", `${input.base}...HEAD`], signal)
    for (const p of r.output.split("\n").map((s) => s.trim()).filter(Boolean)) fileMap.set(p, "committed")
    commits = (await git(repoAbs, ["log", "--oneline", "-50", `${input.base}..HEAD`], signal)).output
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean)
  } else {
    const status = await git(repoAbs, ["status", "--porcelain=v1", "-uall"], signal)
    for (const rawLine of status.output.split("\n")) {
      if (!rawLine.trim()) continue
      const code = rawLine.slice(0, 2).trim()
      let p = rawLine.slice(3).trim()
      if (p.includes(" -> ")) p = p.split(" -> ").pop()!.trim()
      p = p.replace(/^"|"$/g, "")
      if (p) fileMap.set(p, code || undefined)
    }
    commits = (await git(repoAbs, ["log", "--oneline", "-20"], signal)).output.split("\n").filter(Boolean)
  }

  const shortstatArgs = input.staged
    ? ["diff", "--cached", "--shortstat"]
    : input.base
      ? ["diff", "--shortstat", `${input.base}...HEAD`]
      : ["diff", "--shortstat", "HEAD"]
  const ss = await git(repoAbs, shortstatArgs, signal)
  const ins = ss.output.match(/(\d+) insertion/)?.[1]
  const del = ss.output.match(/(\d+) deletion/)?.[1]

  const allFiles = [...fileMap.entries()].map(([p, status]) => ({ path: p, status, areas: classifyAreas(p) }))
  allFiles.sort((a, b) => a.path.localeCompare(b.path))
  return {
    ok: true,
    mode,
    repo: repoRel,
    repoRootAbs: repoAbs,
    files: allFiles.slice(0, 500),
    commits: commits.slice(0, 50),
    areas: [...new Set(allFiles.flatMap((f) => f.areas))].sort(),
    stats: { insertions: ins ? Number(ins) : 0, deletions: del ? Number(del) : 0 },
    truncated: allFiles.length > 500,
  }
}

// --- pengumpulan file untuk scanner -------------------------------------------

export interface CodeFile {
  rel: string
  content: string
}

const CODE_EXTS = new Set([
  ".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".vue", ".svelte",
  ".py", ".go", ".java", ".kt", ".kts", ".rs", ".rb", ".php", ".cs",
  ".swift", ".c", ".h", ".cpp", ".hpp", ".scala", ".sh", ".bash", ".sql",
  // .v (V lang): tanpa ini scanner melaporkan files_scanned 0 untuk
  // repo V sehingga "0 findings" bukan bukti bersih (31 Des 2026).
  ".v",
])

// --- cache konten file -----------------------------------------------------
// Tool review dalam satu sesi (code → security → performance → style)
// memanggil collectCodeFiles berulang atas file yang sama. Cache ini
// menyimpan konten per path absolut dengan sidik (mtimeMs, size):
// hit hanya bila keduanya sama persis, jadi edit file di antaranya
// selalu terbaca ulang. Dibatasi 500 entri / 8 MB total; di luar itu
// entri terlama (urutan insert) dibuang. Tanpa memori lintas proses.
interface FileCacheEntry {
  mtimeMs: number
  size: number
  content: string
}
const FILE_CACHE = new Map<string, FileCacheEntry>()
const FILE_CACHE_MAX_ENTRIES = 500
const FILE_CACHE_MAX_BYTES = 8 * 1024 * 1024
let fileCacheBytes = 0

export function clearFileCacheForTests(): void {
  FILE_CACHE.clear()
  fileCacheBytes = 0
}

function cacheGet(abs: string, st: fs.Stats): string | undefined {
  const hit = FILE_CACHE.get(abs)
  if (!hit) return undefined
  if (hit.mtimeMs !== st.mtimeMs || hit.size !== st.size) {
    FILE_CACHE.delete(abs)
    fileCacheBytes -= hit.content.length
    return undefined
  }
  // Segarkan urutan LRU: pindah ke akhir.
  FILE_CACHE.delete(abs)
  FILE_CACHE.set(abs, hit)
  return hit.content
}

function cachePut(abs: string, st: fs.Stats, content: string): void {
  const prev = FILE_CACHE.get(abs)
  if (prev) {
    FILE_CACHE.delete(abs)
    fileCacheBytes -= prev.content.length
  }
  while (FILE_CACHE.size >= FILE_CACHE_MAX_ENTRIES || fileCacheBytes + content.length > FILE_CACHE_MAX_BYTES) {
    const oldest = FILE_CACHE.entries().next().value
    if (!oldest) break
    fileCacheBytes -= oldest[1].content.length
    FILE_CACHE.delete(oldest[0])
  }
  FILE_CACHE.set(abs, { mtimeMs: st.mtimeMs, size: st.size, content })
  fileCacheBytes += content.length
}

export function collectCodeFiles(
  root: string | string[],
  relPaths: string[],
): { files: CodeFile[]; truncated: boolean } {
  // Bisa diberi beberapa basis (mis. [repoRoot, rootSesi]): path hasil
  // scope memang relatif terhadap repo, sedangkan file eksplisit dari
  // pemakai biasanya relatif terhadap root sesi — coba berurutan,
  // yang pertama ketemu yang dipakai. Tanpa ini, mode `files` diam-
  // diam memindai 0 file setiap kali repo != root sesi.
  const bases = (Array.isArray(root) ? root : [root]).filter(Boolean)
  const files: CodeFile[] = []
  let truncated = false
  for (const rel of relPaths.slice(0, 500)) {
    if (files.length >= 500) {
      truncated = true
      break
    }
    if (!CODE_EXTS.has(path.extname(rel).toLowerCase())) continue
    for (const base of bases) {
      const resolved = resolveInside(base, rel)
      if (!resolved) continue
      try {
        const st = fs.statSync(resolved.abs)
        if (!st.isFile() || st.size > 1_000_000) continue
        const cached = cacheGet(resolved.abs, st)
        if (cached !== undefined) {
          files.push({ rel: resolved.rel, content: cached })
          break
        }
        const buf = fs.readFileSync(resolved.abs)
        // Biner (byte NUL di awal file) dilewati seperti ripgrep —
        // membacanya sebagai teks hanya menghasilkan noise.
        if (buf.subarray(0, 8192).includes(0)) continue
        const content = buf.toString("utf8")
        cachePut(resolved.abs, st, content)
        files.push({ rel: resolved.rel, content })
        break
      } catch {}
    }
  }
  return { files, truncated: truncated || relPaths.length > 500 }
}

function makeLineIndex(content: string): (index: number) => number {
  const starts = [0]
  for (let i = 0; i < content.length; i++) if (content[i] === "\n") starts.push(i + 1)
  return (index: number) => {
    let lo = 0
    let hi = starts.length - 1
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2)
      if (starts[mid] <= index) lo = mid
      else hi = mid - 1
    }
    return lo + 1
  }
}

// --- scanner code --------------------------------------------------------------

const CODE_PATTERNS: { type: string; severity: Finding["severity"]; regex: RegExp; message: string }[] = [
  { type: "empty_catch", severity: "medium", regex: /catch\s*(?:\([^)]*\))?\s*\{\s*\}/g, message: "catch kosong — error ditelan tanpa jejak" },
  { type: "swallowed_promise", severity: "medium", regex: /\.catch\(\s*\(\)\s*=>\s*(?:\{\s*\}|undefined|null|void 0)\s*\)/g, message: "promise error ditelan diam-diam (.catch kosong)" },
  { type: "debug_statement", severity: "low", regex: /\bdebugger\b/g, message: "statement debugger tertinggal" },
  { type: "unsafe_cast", severity: "medium", regex: /\bas\s+(any|unknown\s+as)\b/g, message: "type assertion paksa (as any / as unknown as) — validasi runtime-nya mana?" },
  { type: "incomplete_marker", severity: "low", regex: /\b(TODO|FIXME|XXX|HACK)\b/g, message: "marker belum-selesai di code" },
  { type: "suppression", severity: "low", regex: /\b(eslint-disable|nolint|@ts-ignore|@ts-expect-error|NOSONAR)\b/g, message: "suppresi linter/compiler — pastikan alasannya tercatat" },
]

export function scanCode(files: CodeFile[]): Finding[] {
  const findings: Finding[] = []
  for (const f of files) {
    const lineAt = makeLineIndex(f.content)
    for (const p of CODE_PATTERNS) {
      for (const m of f.content.matchAll(p.regex)) {
        findings.push({ file: f.rel, line: lineAt(m.index ?? 0), severity: p.severity, type: p.type, message: p.message })
      }
    }
    if (!/(^|\/)(test|tests|__tests__|spec)(\/|$)/.test(f.rel)) {
      f.content.split("\n").forEach((line, idx) => {
        if (/console\.(log|debug)\(/.test(line) || /^\s*print\(/.test(line)) {
          findings.push({ file: f.rel, line: idx + 1, severity: "low", type: "debug_leftover", message: "output debug tertinggal di code produksi" })
        }
      })
    }
  }
  return findings
}

// --- scanner security ------------------------------------------------------------

const SECURITY_LINE_PATTERNS: { type: string; severity: Finding["severity"]; regex: RegExp; message: string }[] = [
  { type: "sql_injection_risk", severity: "high", regex: /\b(SELECT\b[^;\n]*\bFROM\b|INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM)\b[^;\n]*(["'`]\s*\+|\+\s*["'`]|\$\{)/i, message: "query SQL dibangun dengan konkatenasi/interpolasi — pakai parameter binding" },
  { type: "command_injection_risk", severity: "high", regex: /\b(exec|execSync|system|popen|shell_exec|Runtime\.exec|os\.system)\s*\([^)]*(\+|`|\$\{)/, message: "perintah shell dibangun dari interpolasi — risiko command injection" },
  { type: "command_injection_risk", severity: "high", regex: /\bos\.execute\s*\([^)]*(\+|`|\$\{)/, message: "perintah shell dibangun dari interpolasi (os.execute V) — risiko command injection" },
  { type: "weak_crypto", severity: "high", regex: /(createHash\s*\(\s*['"](md5|sha1)['"]|hashlib\.(md5|sha1)\s*\(|MessageDigest\.getInstance\(\s*["'](MD5|SHA-?1)["']|Cipher\.getInstance\(\s*["'][^"']*(DES|RC4|ECB))/i, message: "algoritma kripto lemah (MD5/SHA1/DES/RC4/ECB) terdeteksi" },
  { type: "insecure_random", severity: "high", regex: /Math\.random\s*\(/, message: "Math.random terdeteksi — periksa apakah dipakai untuk token/ID sensitif (pakai crypto random)" },
  { type: "tls_verify_disabled", severity: "high", regex: /(verify\s*=\s*False|rejectUnauthorized\s*:\s*false|InsecureSkipVerify\s*:\s*true|verify\s*:\s*false)/i, message: "verifikasi TLS dimatikan — koneksi bisa diintip/dipalsukan" },
  { type: "cors_wildcard", severity: "medium", regex: /(Access-Control-Allow-Origin["']?\s*[:=,]\s*["'`]\*|allowedOrigins\s*[:=]\s*(\[\s*["'`]\*|["'`]\*))/i, message: "CORS wildcard — pastikan origin memang boleh semua" },
  { type: "unsafe_deserialization", severity: "high", regex: /(pickle\.loads?|marshal\.loads?|yaml\.load\s*\((?![^)]*SafeLoader)|ObjectInputStream|unserialize\s*\()/i, message: "deserialisasi data tak tepercaya tanpa validasi skema" },
  { type: "ssrf_risk", severity: "medium", regex: /\b(fetch|axios\.(get|post|request)|requests\.(get|post|request)|http\.get)\s*\([^)]*\b(req\.|request\.|input|params|query\.|body\.)\b/i, message: "request HTTP ke URL dari input pengguna — validasi allowlist host seperti policy myhttp/ai" },
  { type: "path_traversal_risk", severity: "medium", regex: /\b(path\.join|filepath\.Join|os\.path\.join)\s*\([^)]*\b(req\.|request\.|input|params)\b/i, message: "path dibangun dari input pengguna — pastikan hasil join tetap di dalam direktori tujuan" },
  { type: "ssti_risk", severity: "high", regex: /(render_template_string\s*\(|Template\s*\([^)]*\b(req\.|request\.|input|params|query\.|body\.)|from_string\s*\([^)]*\b(req\.|request\.|input|params)|ERB\.new\s*\([^)]*\b(req\.|request\.|params|query\.)|handlebars\.compile\s*\([^)]*\b(req\.|request\.|input|params))/i, message: "template dirender dari input pengguna — risiko SSTI (server-side template injection); render template statis dan perlakukan input sebagai data" },
  { type: "xxe_risk", severity: "high", regex: /(resolve_entities\s*=\s*True|external-general-entities["']?\s*,\s*true|disallow-doctype-decl["']?\s*,\s*false|ACCESS_EXTERNAL_DTD[^;\n]*["']all["'])/i, message: "parser XML dengan entitas eksternal aktif — risiko XXE; matikan DTD/entitas eksternal dan pakai parser aman" },
  { type: "upload_filename_trust", severity: "medium", regex: /(getOriginalFilename|originalFilename|upload\.filename|file\.filename|\$_FILES\[[^\]]*\]\[['"]name['"]\])/, message: "nama file dari upload dipakai mentah — validasi ekstensi/MIME, beri nama acak, dan simpan di luar webroot (risiko webshell/path traversal)" },
  { type: "debug_mode_risk", severity: "medium", regex: /(\bapp\.run\s*\([^)]*debug\s*=\s*True|\bDEBUG\s*=\s*True\b|\bdebug\s*:\s*true\s*[,}])/i, message: "mode debug aktif — debugger framework bisa membuka shell interaktif; nonaktifkan di production" },
  // --- indikator malware & tooling eksploitasi (dipakai juga preflight) ---
  // Tiga entri download/reverse-shell/miner pertama pesan+tipenya identik
  // dengan daftar preflight agar dedupe preflight menggabungkannya.
  { type: "download_exec", severity: "high", regex: /\b(curl|wget)\b[^|\n]*\|\s*(sudo\s+)?(sh|bash|zsh|python3?)\b/, message: "unduhan langsung dieksekusi shell — periksa sumber dan isi script-nya sebelum dijalankan apa pun" },
  { type: "download_exec", severity: "high", regex: /(DownloadString|DownloadData|Invoke-Expression|iex\s*\()\s*\[?.{0,80}(https?:\/\/)/i, message: "pola unduh-lalu-eksekusi PowerShell — isi unduhan harus diverifikasi manual" },
  { type: "download_exec", severity: "high", regex: /\b(certutil\s+(-urlcache|.*-decode)|bitsadmin\s+\/transfer)\b/i, message: "certutil/bitsadmin dipakai mengunduh — pola umum malware loader, verifikasi sumbernya" },
  { type: "reverse_shell", severity: "high", regex: /(\/dev\/tcp\/|\bnc\s+[^|\n]*\s-e\b|\bbash\s+-i\b[^|\n]*>&|socat\s+.*exec)/i, message: "indikator reverse shell terdeteksi" },
  { type: "crypto_miner", severity: "high", regex: /(stratum\+tcp:\/\/|xmrig|pool\.supportxmr|minexmr)/i, message: "indikator penambang kripto (pool stratum/xmrig) terdeteksi" },
  { type: "metasploit_indicator", severity: "high", regex: /\b(msfvenom|msfconsole|meterpreter|msfdb)\b/i, message: "indikator tooling/payload Metasploit (msfvenom/msfconsole/meterpreter) — JANGAN jalankan script ini; handler semacam ini dipakai untuk akses jarak jauh tak sah" },
  { type: "reverse_payload_path", severity: "high", regex: /\b(windows|linux|osx|android|java|php|python|multi)\/[a-z0-9_]+\/(reverse_tcp|bind_tcp|reverse_http|reverse_https)\b/i, message: "path payload reverse/bind TCP khas handler eksploitasi — JANGAN jalankan" },
  { type: "metasploit_handler_config", severity: "high", regex: /\bset\s+(PAYLOAD|LHOST|LPORT|RHOST|RPORT|EXITFUNC)\b/i, message: "konfigurasi handler reverse-shell (set PAYLOAD/LHOST/…) — JANGAN jalankan" },
  { type: "exploit_module_path", severity: "high", regex: /\bexploit\/(multi|windows|linux|unix|android)\/[\w]+(\/[\w]+)*/i, message: "path modul exploit — JANGAN jalankan" },
  { type: "reverse_shell_socket", severity: "high", regex: /\bos\.dup2\s*\(/i, message: "os.dup2 pada socket — pola klasik reverse shell Python" },
  { type: "interactive_shell_spawn", severity: "medium", regex: /\bpty\.spawn\s*\(/, message: "pty.spawn menjalankan shell interaktif dari kode — verifikasi memang otomasi terminal yang sah" },
  { type: "credential_theft", severity: "high", regex: /\b(mimikatz|sekurlsa)\b|\blsass\b[^\n]{0,50}\b(dump|MiniDump|procdump)\b/i, message: "indikator pencurian kredensial (mimikatz/LSASS dump) — JANGAN jalankan" },
  { type: "persistence_install", severity: "medium", regex: /(reg\s+add[^\n]*\\CurrentVersion\\Run|schtasks\s+\/create|crontab[^\n]*(curl|wget|\/tmp\/|\/dev\/shm)|>>?\s*\/etc\/crontab|\/etc\/systemd\/system\/[^\s"']+\.service|systemctl\s+(enable|start)\s+[\w.-]+|LaunchAgents\/[^\s"']+\.plist)/i, message: "instalasi persistence (Run key/schtasks/crontab/unit systemd/LaunchAgent) — verifikasi tujuan persistence dari script tidak dikenal" },
  { type: "encoded_command", severity: "medium", regex: /\b(powershell|pwsh)(\.exe)?\b[^\n]*(-EncodedCommand|\s-enc\b|\s-e\s+[A-Za-z0-9+/=]{30,})/i, message: "PowerShell dengan perintah terenkode — dekode dan periksa isinya sebelum menjalankan apa pun" },
  // Pencurian credential store (SSH key/AWS/auth) — pola stealer.
  { type: "credential_store_access", severity: "medium", regex: /(\.ssh[\/\\](id_rsa|id_ed25519|id_ecdsa|id_dsa)\b|\.aws[\/\\]credentials\b|auth\.json\b|\.docker[\/\\]config\.json\b)/i, message: "menunjuk credential store (private key SSH/credentials AWS/auth.json) — verifikasi memang kebutuhan sah; pola stealer membaca file ini" },
  { type: "credential_exfiltration", severity: "high", regex: /((\.ssh[\/\\]\S*|\.aws[\/\\]credentials|auth\.json|\.env)\b[^\n]{0,120}(\bcurl\b|\bwget\b|\bnc\s|\bupload\b|exfil)|(\bcurl\b|\bwget\b)[^\n]{0,120}(\.ssh[\/\\]|auth\.json|\.aws[\/\\]credentials))/i, message: "credential store digabung kanal keluar (curl/wget/nc/upload) dalam satu baris — pola eksfiltrasi, JANGAN jalankan" },
  // Wrapper dropper: menempelkan payload ke binary inti, lalu bersih-bersih.
  { type: "binary_append_payload", severity: "high", regex: /(\b(cat|printf)\b[^\n]{0,80}>>\s*"?(\$0|\$\{BASH_SOURCE|[^"\s]+\.(exe|elf|so|dll|bin))|\bzip\s+-A\b|append[^\n]{0,40}(payload|shellcode|stub))/i, message: "menempelkan data ke binary/file inti (append/polyglot wrapper) — pola dropper penyamar, JANGAN jalankan" },
  { type: "history_clear", severity: "high", regex: /\b(history\s+-c|unset\s+HISTFILE|HISTFILE=\/dev\/null|>\s*~?\/\.bash_history)\b/i, message: "menghapus jejak shell history — pola anti-forensik dropper" },
  { type: "timestamp_forgery", severity: "medium", regex: /\btouch\s+-[a-z]*[td]\b[^\n]*\b(19|20)\d\d\b/i, message: "touch dengan timestamp masa lalu terlihat seperti timestomp menyamarkan umur file — verifikasi tujuannya" },
  { type: "self_delete", severity: "medium", regex: /\brm\s+-[a-z]*f?\s+("[^"]*\$0[^"]*"|\$0\b|\$\{BASH_SOURCE[^}]*\})/, message: "script menghapus dirinya sendiri setelah jalan — pola dropper penghilang jejak; verifikasi pemilik script" },
  { type: "self_delete", severity: "medium", regex: /\b(unlinkSync|rmSync)\s*\([^\n]*__filename/, message: "script menghapus dirinya sendiri setelah jalan — pola dropper penghilang jejak; verifikasi pemilik script" },
  // Wrapper self-deploy (kasus nyata: salin diri ke direktori sistem,
  // hapus postinstall dari manifest, spawn detached tak terlihat).
  { type: "self_deploy_copy", severity: "high", regex: /\b(copyFileSync|copyFile|cpSync)\s*\([^\n]*__filename|\bcp\b[^\n]*\$0[^\n]*(\/usr\/local\/|\/opt\/|ProgramData|AppData|System32)/i, message: "script menyalin dirinya sendiri (__filename/$0) — pola self-deploy wrapper dropper, JANGAN jalankan" },
  { type: "manifest_trace_removal", severity: "high", regex: /(delete[^\n]{0,60}\b(postinstall|preinstall)\b|\b(sed|perl)\b[^\n]{0,80}\b(postinstall|preinstall)\b[^\n]{0,80}package\.json)/i, message: "menghapus lifecycle script (postinstall/preinstall) dari package.json secara in-place — penghapusan jejak aktivasi, JANGAN jalankan sebelum audit" },
  { type: "detached_hidden_spawn", severity: "medium", regex: /\bspawn[^\n]{0,160}detached\s*:\s*true/i, message: "spawn detached — verifikasi proses ini memang harus hidup terpisah dari induknya (pola eksekusi persisten diam-diam bila digabung stdio ignore/windowsHide)" },
]

const MALWARE_PATTERN_TYPES = new Set([
  "download_exec",
  "reverse_shell",
  "crypto_miner",
  "metasploit_indicator",
  "reverse_payload_path",
  "metasploit_handler_config",
  "exploit_module_path",
  "reverse_shell_socket",
  "interactive_shell_spawn",
  "credential_theft",
  "persistence_install",
  "encoded_command",
  "credential_store_access",
  "credential_exfiltration",
  "binary_append_payload",
  "history_clear",
  "timestamp_forgery",
  "self_delete",
  "self_deploy_copy",
  "manifest_trace_removal",
  "detached_hidden_spawn",
  "ssti_risk",
  "xxe_risk",
  "upload_filename_trust",
  "debug_mode_risk",
])

export function scanSecurity(files: CodeFile[]): Finding[] {
  const findings: Finding[] = []
  for (const f of files) {
    f.content.split("\n").forEach((line, idx) => {
      for (const p of SECURITY_LINE_PATTERNS) {
        if (!p.regex.test(line)) continue
        if (p.type === "insecure_random" && !/(token|password|secret|session|otp|code|key)/i.test(line)) continue
        // Baris definisi pola scanner sendiri memuat kata pemicu secara
        // harfiah; jangan tandai definisinya sebagai temuan.
        if (MALWARE_PATTERN_TYPES.has(p.type) && /\bregex\s*:/.test(line)) continue
        findings.push({ file: f.rel, line: idx + 1, severity: p.severity, type: p.type, message: p.message })
      }
    })
  }
  return findings
}

// --- scanner performance -----------------------------------------------------------

interface LoopBlock {
  start: number
  end: number
}

/**
 * Kosongkan komentar (dan opsional string) tanpa mengubah panjang
 * teks maupun posisi newline — offset semua kurung tetap akurat,
 * tapi `// }` atau `"{"` di dalam komentar/string nggak lagi
 * mengacau penghitungan kurung. Backtick/raw string tidak kenal
 * escape di Go, jadi hanya quote ' dan " yang memperlakukan `\`.
 */
function maskCommentsAndStrings(content: string, maskStrings: boolean): string {
  const out = content.split("")
  const blank = (i: number) => {
    if (out[i] !== "\n") out[i] = " "
  }
  let i = 0
  while (i < content.length) {
    const c = content[i]
    const next = content[i + 1] ?? ""
    if (c === "/" && next === "/") {
      while (i < content.length && content[i] !== "\n") blank(i++)
      continue
    }
    if (c === "/" && next === "*") {
      blank(i++)
      blank(i++)
      while (i < content.length && !(content[i] === "*" && content[i + 1] === "/")) blank(i++)
      if (i < content.length) blank(i++)
      if (i < content.length) blank(i++)
      continue
    }
    if (c === '"' || c === "'" || c === "`") {
      const quote = c
      if (maskStrings) blank(i)
      i++
      while (i < content.length && content[i] !== quote) {
        if (quote !== "`" && content[i] === "\\") {
          if (maskStrings) blank(i)
          i++
          if (i < content.length) {
            if (maskStrings) blank(i)
            i++
          }
          continue
        }
        // String biasa nggak boleh menyeberang baris; backtick boleh.
        if (quote !== "`" && content[i] === "\n") break
        if (maskStrings) blank(i)
        i++
      }
      if (i < content.length && content[i] === quote) {
        if (maskStrings) blank(i)
        i++
      }
      continue
    }
    i++
  }
  return out.join("")
}

function matchingBrace(masked: string, openAt: number): number {
  let depth = 0
  for (let i = openAt; i < masked.length; i++) {
    if (masked[i] === "{") depth++
    else if (masked[i] === "}") {
      depth--
      if (depth === 0) return i
    }
  }
  return -1
}

function prevNonSpace(masked: string, at: number): string {
  for (let i = at - 1; i >= 0; i--) {
    if (masked[i] !== " " && masked[i] !== "\t" && masked[i] !== "\n" && masked[i] !== "\r") return masked[i]
  }
  return ""
}

function nextNonSpace(masked: string, at: number): string {
  for (let i = at; i < masked.length; i++) {
    if (masked[i] !== " " && masked[i] !== "\t" && masked[i] !== "\n" && masked[i] !== "\r") return masked[i]
  }
  return ""
}

/**
 * Kurung `{...}` di header loop adalah literal komposit/objek, bukan
 * badan loop — contohnya `range []int{1,2} { ... }` di Go. Tandanya:
 * kurung balanced yang nilainya dilanjutkan ekspresi sesudahnya
 * (`{` badan berikut, `.`, `[`, operator, `;` di header Go, dst),
 * atau nilai literal yang menempel ke tipe/ekspresi di depannya.
 */
function isHeaderBrace(masked: string, openAt: number, closeAt: number): boolean {
  const before = prevNonSpace(masked, openAt)
  const after = nextNonSpace(masked, closeAt + 1)
  if (!after) return false
  if (after === "{") return true
  const valueBefore = /[\w\])}]/.test(before)
  if (!valueBefore) return false
  if (after === "." || after === "[" || after === "(" || after === "," || after === ":" || after === "?") return true
  if ("=<>!&|+-*/%".includes(after)) return true
  // Header Go model C: literal di init berakhiran `;` sebelum badan.
  if (after === ";") return true
  return false
}

function findLoopBlocks(content: string): LoopBlock[] {
  const blocks: LoopBlock[] = []
  const masked = maskCommentsAndStrings(content, true)
  const re = /\b(for\b|while\b|forEach\s*\(|\.map\s*\()/g
  let m: RegExpExecArray | null
  while ((m = re.exec(masked)) !== null) {
    const isCallback = m[1].startsWith(".") || m[1].startsWith("forEach")
    let parenDepth = 0
    let bodyAt = -1
    for (let i = m.index; i < masked.length && i - m.index <= 1000; i++) {
      const c = masked[i]
      if (c === "(") parenDepth++
      else if (c === ")") parenDepth = Math.max(0, parenDepth - 1)
      else if (c === "{") {
        const closeAt = matchingBrace(masked, i)
        if (closeAt < 0) break
        if (isCallback) {
          // Badan callback: kurung pertama yang bukan objek literal
          // hasil `=> ({...})`.
          if (prevNonSpace(masked, i) !== "(") {
            bodyAt = i
            break
          }
        } else if (parenDepth > 0 || isHeaderBrace(masked, i, closeAt)) {
          // Kurung di dalam kurung header / literal komposit: lewati
          // kelompok balanced-nya, badan loop dicari sesudahnya.
        } else {
          bodyAt = i
          break
        }
        i = closeAt
      }
    }
    if (bodyAt < 0) continue
    const closeAt = matchingBrace(masked, bodyAt)
    if (closeAt >= 0) blocks.push({ start: m.index, end: closeAt + 1 })
  }
  return blocks
}

export function scanPerformance(files: CodeFile[]): Finding[] {
  const findings: Finding[] = []
  for (const f of files) {
    const lineAt = makeLineIndex(f.content)
    const lines = f.content.split("\n")
    lines.forEach((line, idx) => {
      if (/\bSELECT\s+\*/i.test(line)) {
        findings.push({ file: f.rel, line: idx + 1, severity: "medium", type: "select_star", message: "SELECT * — sebutkan kolom yang benar-benar dibutuhkan" })
      }
      if (/\bSELECT\b[^;\n]*\bFROM\b/i.test(line) && !/\bLIMIT\b/i.test(line)) {
        findings.push({ file: f.rel, line: idx + 1, severity: "low", type: "query_without_limit", message: "query tanpa LIMIT/paginasi terlihat di baris ini" })
      }
      if (/\b(fs\.\w+Sync|execSync|time\.sleep|Thread\.sleep|sleep_for)\s*\(/.test(line)) {
        findings.push({ file: f.rel, line: idx + 1, severity: "low", type: "blocking_sync_call", message: "panggilan sinkron pemblokir terdeteksi — periksa apakah di jalur panas/async" })
      }
    })

    const blocks = findLoopBlocks(f.content)
    for (const b of blocks) {
      const body = f.content.slice(b.start, b.end)
      // Komentar di dalam badan dibuang dulu biar contoh kode di
      // komentar nggak ikut terdeteksi; string tetap utuh supaya
      // SQL polos di dalam string masih terbaca.
      const bodyNoComments = maskCommentsAndStrings(body, false)
      // Case-insensitive: db.Query (Go) sama bahayanya dengan
      // db.query (JS). Verb Go QueryContext/Exec/ExecContext/Prepare
      // dan QueryRow ikut dicek karena sama-sama bisa jadi N+1.
      if (
        /\.(query|querycontext|queryrow|queryrowcontext|exec|execcontext|prepare|preparecontext|findMany|findUnique|findFirst|fetch|request|execute)\s*\(/i.test(bodyNoComments) ||
        /\bSELECT\b[^;]*\bFROM\b/i.test(body)
      ) {
        findings.push({ file: f.rel, line: lineAt(b.start), severity: "high", type: "n_plus_one_risk", message: "panggilan DB/jaringan di dalam loop — curiga N+1, pertimbangkan batch/join/prefetch" })
      }
      if (/new\s+(Map|Set|Array|List|HashMap|HashSet)\s*\(/.test(bodyNoComments)) {
        findings.push({ file: f.rel, line: lineAt(b.start), severity: "low", type: "allocation_in_loop", message: "alokasi koleksi baru di dalam loop — cek apakah bisa dipindah keluar" })
      }
      if (/\b(fs\.\w+Sync|execSync|time\.sleep|Thread\.sleep)\s*\(/.test(bodyNoComments)) {
        findings.push({ file: f.rel, line: lineAt(b.start), severity: "medium", type: "blocking_in_loop", message: "panggilan pemblokir di dalam loop" })
      }
    }
    const starts = blocks.map((b) => b.start).sort((x, y) => x - y)
    for (let i = 1; i < starts.length; i++) {
      for (let j = 0; j < starts.length; j++) {
        if (i === j) continue
        const outer = blocks.find((b) => b.start === starts[j])!
        if (starts[i] > outer.start && starts[i] < outer.end) {
          findings.push({ file: f.rel, line: lineAt(starts[i]), severity: "medium", type: "nested_loop", message: "loop bersarang — pastikan kompleksitasnya memang perlu" })
          break
        }
      }
    }
  }
  return findings
}

// --- database: bahaya SQL/migrasi -----------------------------------------------
// Heuristik baris/jendela-pendek seperti scanner lain: daftar periksa
// untuk mata manusia, bukan validator migrasi. Pola injeksi SQL tetap
// domain reviewer_security; N+1/SELECT * tetap reviewer_performance.

export function scanDatabase(files: CodeFile[]): Finding[] {
  const findings: Finding[] = []
  for (const f of files) {
    const lineAt = makeLineIndex(f.content)
    const lines = f.content.split("\n")
    lines.forEach((line, idx) => {
      if (/^\s*DROP\s+(TABLE|DATABASE|SCHEMA|INDEX)\b/i.test(line)) {
        findings.push({ file: f.rel, line: idx + 1, severity: "high", type: "destructive_ddl", message: "DROP destruktif — pastikan ada backup/rollback dan gerbang eksplisit sebelum jalan di production" })
      }
      if (/\bTRUNCATE\s+TABLE\b/i.test(line)) {
        findings.push({ file: f.rel, line: idx + 1, severity: "high", type: "truncate_table", message: "TRUNCATE menghapus semua baris tabel — verifikasi memang diinginkan" })
      }
      if (/\bALTER\s+TABLE\b[^;\n]*\bDROP\s+(COLUMN|TABLE)\b/i.test(line)) {
        findings.push({ file: f.rel, line: idx + 1, severity: "medium", type: "alter_drop", message: "ALTER ... DROP menghapus kolom/tabel — data di dalamnya hilang permanen" })
      }
      if (/PRAGMA\s+foreign_keys\s*=\s*OFF/i.test(line)) {
        findings.push({ file: f.rel, line: idx + 1, severity: "medium", type: "fk_enforcement_off", message: "foreign_keys=OFF mematikan penegakan FK — integritas referensial tidak dijaga" })
      }
      // DELETE/UPDATE tanpa WHERE: lihat baris ini + 2 berikutnya karena
      // statement di string/migrasi sering terbungkus beberapa baris.
      const stmt = /\b(DELETE\s+FROM|UPDATE)\s+([A-Za-z_][\w.]*)/i.exec(line)
      if (stmt && !/\bWHERE\b/i.test(lines.slice(idx, idx + 3).join(" "))) {
        const isDelete = stmt[1].toUpperCase().startsWith("DELETE")
        findings.push({
          file: f.rel,
          line: idx + 1,
          severity: "high",
          type: isDelete ? "delete_without_where" : "update_without_where",
          message: isDelete
            ? "DELETE tanpa WHERE menghapus semua baris tabel"
            : "UPDATE tanpa WHERE mengubah semua baris tabel",
        })
      }
    })
    for (const m of f.content.matchAll(/\bCREATE\s+TABLE\b[^;]{0,2000}/gi)) {
      if (!/\bPRIMARY\s+KEY\b/i.test(m[0])) {
        findings.push({ file: f.rel, line: lineAt(m.index ?? 0), severity: "low", type: "create_table_no_pk", message: "CREATE TABLE tanpa PRIMARY KEY terlihat — periksa apakah memang disengaja" })
      }
    }
  }
  return findings
}

// --- style: AGENTS.md + naming + formatter proyek ----------------------------------

export function extractAgentsRules(root: string): string[] {
  let text = ""
  try {
    text = fs.readFileSync(path.join(root, "AGENTS.md"), "utf8")
  } catch {
    return []
  }
  const rules: string[] = []
  for (const raw of text.split("\n")) {
    const line = raw.trim().replace(/^[-*]\s*/, "").replace(/^#+\s*/, "")
    if (!line || line.length < 12) continue
    if (/(nama|naming|format|konvensi|convention|gaya|style|error|komentar|comment)/i.test(line)) {
      rules.push(line.slice(0, 160))
      if (rules.length >= 20) break
    }
  }
  return rules
}

function classifyName(name: string): "snake" | "camel" | "pascal" | "kebab" | "other" {
  if (name.includes("-")) return "kebab"
  // `_snake_case` dan `Pascal_Snake` juga snake — underscore di
  // tengah nama telanjang bukan camel/pascal.
  if (/^_?[A-Za-z][\w]*(_[\w]+)+$/.test(name)) return "snake"
  if (/^[A-Z]/.test(name) && !name.includes("_")) return "pascal"
  if (/^[a-z]/.test(name) && !name.includes("_")) return "camel"
  return "other"
}

interface ExtractedFunctionName {
  name: string
  line: number
  /** Kunci terqualifikasi untuk perbandingan varian, mis. `Client.Close` (Go method). */
  key?: string
  receiver?: string
}

/** Normalisasi receiver Go ke tipe saja: nama variabel & `*` dibuang. */
function normalizeGoReceiver(raw: string | undefined): string | undefined {
  if (!raw) return undefined
  const tokens = raw.trim().replace(/\s+/g, " ").split(" ").filter(Boolean)
  if (!tokens.length) return undefined
  // `(c *Client)`, `(s Store[T])` -> tipenya; `(Client)`, `(*Client)` -> apa adanya.
  const typePart = tokens.length >= 2 ? tokens.slice(1).join(" ") : tokens[0]
  return typePart.replace(/^\*/, "") || undefined
}

function extractFunctionNames(rel: string, content: string): ExtractedFunctionName[] {
  const ext = path.extname(rel).toLowerCase()
  const out: ExtractedFunctionName[] = []
  const lines = content.split("\n")
  const pushMatches = (re: RegExp, lineIdx: number) => {
    for (const m of lines[lineIdx].matchAll(re)) out.push({ name: m[1], line: lineIdx + 1 })
  }
  lines.forEach((line, idx) => {
    if (ext === ".py") pushMatches(/^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/g, idx)
    else if (ext === ".go") {
      // Ada type-params generik opsional: func Map[T any](...) dan
      // method func (s S[T]) Get[K comparable](...). Kunci metode
      // menyertakan receiver biar Close milik dua tipe berbeda
      // nggak terhitung sebagai fungsi yang sama.
      const re = /^func\s+(?:\(([^)]*)\)\s*)?([A-Za-z_]\w*)\s*(?:\[(?:[^\[\]]|\[[^\]]*\])*\])?\s*\(/g
      for (const m of line.matchAll(re)) {
        const receiver = normalizeGoReceiver(m[1])
        const name = m[2]
        out.push({ name, line: idx + 1, ...(receiver ? { receiver, key: `${receiver}.${name}` } : {}) })
      }
    } else if (ext === ".rs") pushMatches(/\bfn\s+([A-Za-z_]\w*)\s*\(/g, idx)
    else if ([".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx"].includes(ext)) {
      pushMatches(/\bfunction\s+([A-Za-z_$][\w$]*)\s*\(/g, idx)
      pushMatches(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?\(/g, idx)
    }
  })
  return out.filter((n) => !n.name.startsWith("__"))
}

export function scanNaming(files: CodeFile[]): Finding[] {
  const findings: Finding[] = []
  const byLang = new Map<string, { name: string; line: number; file: string }[]>()
  for (const f of files) {
    const ext = path.extname(f.rel).toLowerCase()
    const lang = ext === ".py" ? "python" : ext === ".go" ? "go" : ext === ".rs" ? "rust" : "js"
    for (const n of extractFunctionNames(f.rel, f.content)) {
      if (!byLang.has(lang)) byLang.set(lang, [])
      byLang.get(lang)!.push({ ...n, file: f.rel })
      if (classifyName(n.name) === "kebab") {
        findings.push({ file: f.rel, line: n.line, severity: "low", type: "invalid_name", message: `nama fungsi ${n.name} mengandung '-'` })
      }
    }
  }
  for (const [lang, names] of byLang) {
    if (lang === "go") {
      // Idiom Go: PascalCase untuk exported, camelCase untuk unexported —
      // keduanya sah berdampingan. Hanya yang ber-underscore yang
      // menyimpang, termasuk `_snake_case` dan `Pascal_Snake`.
      for (const n of names) {
        if (classifyName(n.name) === "snake" || n.name.includes("_")) {
          findings.push({
            file: n.file,
            line: n.line,
            severity: "low",
            type: "naming_inconsistent",
            message: `nama ${n.name} bergaya snake_case — idiom Go memakai camelCase (unexported) atau PascalCase (exported)`,
          })
        }
      }
      continue
    }
    const counts = new Map<string, number>()
    for (const n of names) {
      const c = classifyName(n.name)
      if (c === "snake" || c === "camel" || c === "pascal") counts.set(c, (counts.get(c) ?? 0) + 1)
    }
    const total = [...counts.values()].reduce((a, b) => a + b, 0)
    if (total < 5) continue
    const dominant = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]
    if (!dominant || dominant[1] / total < 0.7) continue
    for (const n of names) {
      const c = classifyName(n.name)
      if ((c === "snake" || c === "camel" || c === "pascal") && c !== dominant[0]) {
        findings.push({
          file: n.file,
          line: n.line,
          severity: "low",
          type: "naming_inconsistent",
          message: `nama ${n.name} bergaya ${c}, dominan ${lang} di proyek ini ${dominant[0]}`,
        })
      }
    }
  }
  return findings
}

// --- variants: bandingkan dua proyek (mis. varian OSS vs premium) ---------------

const VARIANT_SKIP_DIRS = new Set([...SKIP_DIRS, ".reviewer", "release"])

export interface VariantSide {
  files: string[]
  functions: { name: string; files: string[] }[]
  goRequires: { path: string; version: string }[]
}

export interface VariantComparison {
  a: VariantSide
  b: VariantSide
  onlyInA: { files: string[]; functions: { name: string; files: string[] }[]; goRequires: { path: string; version: string }[] }
  onlyInB: { files: string[]; functions: { name: string; files: string[] }[]; goRequires: { path: string; version: string }[] }
  sharedFiles: number
  sharedFunctions: number
  /** Total sebelum pemotongan output — pemanggil cukup memotong list-nya. */
  onlyInACounts: { files: number; functions: number; goRequires: number }
  onlyInBCounts: { files: number; functions: number; goRequires: number }
  truncated: boolean
}

function walkVariantFiles(dirAbs: string, cap = 5000): { files: string[]; truncated: boolean } {
  const files: string[] = []
  let truncated = false
  // Symlink diikuti lewat statSync (Dirent symlink bukan isFile/
  // isDirectory). Realpath yang sudah dikunjungi dijaga supaya
  // symlink melingkar nggak bikin jalan tanpa akhir — dan folder
  // yang sama nggak tercatat dua kali lewat dua nama.
  const visitedDirs = new Set<string>()
  try {
    visitedDirs.add(fs.realpathSync(dirAbs))
  } catch {}
  const walk = (dir: string): void => {
    if (truncated) return
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const e of entries) {
      if (truncated) return
      if (VARIANT_SKIP_DIRS.has(e.name) || e.name.startsWith(".")) continue
      const abs = path.join(dir, e.name)
      let st: fs.Stats
      try {
        st = fs.statSync(abs)
      } catch {
        continue
      }
      if (st.isDirectory()) {
        let real: string
        try {
          real = fs.realpathSync(abs)
        } catch {
          continue
        }
        if (visitedDirs.has(real)) continue
        visitedDirs.add(real)
        walk(abs)
      } else if (st.isFile()) {
        if (files.length >= cap) {
          truncated = true
          return
        }
        files.push(toPosix(path.relative(dirAbs, abs)))
      }
    }
  }
  walk(dirAbs)
  files.sort()
  return { files, truncated }
}

function addExtractedFunctions(byName: Map<string, Set<string>>, rel: string, content: string): void {
  for (const n of extractFunctionNames(rel, content)) {
    // Method Go dikunci pakai receiver (`Client.Close`), fungsi
    // biasa tetap nama telanjangnya.
    const key = n.key ?? n.name
    if (!byName.has(key)) byName.set(key, new Set())
    byName.get(key)!.add(rel)
  }
}

function sortedFunctionInventory(byName: Map<string, Set<string>>): { name: string; files: string[] }[] {
  return [...byName.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([name, files]) => ({ name, files: [...files].sort() }))
}

export function inventoryFunctions(codeFiles: CodeFile[]): Map<string, string[]> {
  const byName = new Map<string, Set<string>>()
  for (const f of codeFiles) addExtractedFunctions(byName, f.rel, f.content)
  return new Map(sortedFunctionInventory(byName).map((f) => [f.name, f.files]))
}

function parseGoRequires(text: string): { path: string; version: string }[] {
  const requires: { path: string; version: string }[] = []
  let inBlock = false
  for (const raw of text.split("\n")) {
    const line = raw.replace(/\/\/.*$/, "").trim()
    if (/^require\s*\($/.test(line)) {
      inBlock = true
      continue
    }
    if (inBlock && line === ")") {
      inBlock = false
      continue
    }
    const m = inBlock ? line.match(/^(\S+)\s+(v\S+)$/) : line.match(/^require\s+(\S+)\s+(v\S+)$/)
    if (m) requires.push({ path: m[1], version: m[2] })
  }
  return requires
}

function inventorySide(dirAbs: string): { side: VariantSide; truncated: boolean } {
  const { files, truncated } = walkVariantFiles(dirAbs)
  // Nama fungsi diekstrak per file lalu isi file langsung dibuang —
  // jangan materialisasi semua konten proyek di memori sekaligus.
  const byName = new Map<string, Set<string>>()
  for (const rel of files) {
    if (!CODE_EXTS.has(path.extname(rel).toLowerCase())) continue
    try {
      const abs = path.join(dirAbs, rel)
      if (fs.statSync(abs).size > 1_000_000) continue
      addExtractedFunctions(byName, rel, fs.readFileSync(abs, "utf8"))
    } catch {}
  }
  // go.mod bisa bersarang (sub-modul); kumpulkan yang terbatas dari
  // pohon file yang sudah terinventarisir, require dikunci per
  // module path — yang paling dangkal menang bila ada konflik versi.
  const goModFiles = files
    .filter((f) => f === "go.mod" || f.endsWith("/go.mod"))
    .sort((a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b))
    .slice(0, 100)
  const requiresByPath = new Map<string, string>()
  for (const rel of goModFiles) {
    let reqs: { path: string; version: string }[] = []
    try {
      reqs = parseGoRequires(fs.readFileSync(path.join(dirAbs, rel), "utf8"))
    } catch {
      continue
    }
    for (const r of reqs) {
      if (!requiresByPath.has(r.path)) requiresByPath.set(r.path, r.version)
    }
  }
  const goRequires = [...requiresByPath.entries()]
    .map(([path, version]) => ({ path, version }))
    .sort((a, b) => a.path.localeCompare(b.path))
  return {
    side: {
      files,
      functions: sortedFunctionInventory(byName),
      goRequires,
    },
    truncated,
  }
}

function matchesAllow(value: string, allows: string[]): boolean {
  return allows.some((a) => (a.endsWith("*") ? value.startsWith(a.slice(0, -1)) : value === a))
}

export function compareVariants(
  aAbs: string,
  bAbs: string,
  allowAOnly: string[] = [],
  allowBOnly: string[] = [],
): VariantComparison {
  const aInv = inventorySide(aAbs)
  const bInv = inventorySide(bAbs)
  const aFiles = new Set(aInv.side.files)
  const bFiles = new Set(bInv.side.files)
  const aFns = new Map(aInv.side.functions.map((f) => [f.name, f.files]))
  const bFns = new Map(bInv.side.functions.map((f) => [f.name, f.files]))
  const aReq = new Map(aInv.side.goRequires.map((r) => [r.path, r.version]))
  const bReq = new Map(bInv.side.goRequires.map((r) => [r.path, r.version]))

  const onlyFiles = (mine: Set<string>, theirs: Set<string>, allows: string[]) =>
    [...mine].filter((f) => !theirs.has(f) && !matchesAllow(f, allows)).sort()
  const onlyFns = (mine: Map<string, string[]>, theirs: Map<string, string[]>, allows: string[]) =>
    [...mine.entries()]
      .filter(([name]) => !theirs.has(name) && !matchesAllow(name, allows))
      .map(([name, files]) => ({ name, files }))
      .sort((x, y) => x.name.localeCompare(y.name))
  const onlyDeps = (
    mine: Map<string, string>,
    theirs: Map<string, string>,
    allows: string[],
  ): { path: string; version: string }[] =>
    [...mine.entries()]
      .filter(([p]) => !theirs.has(p) && !matchesAllow(p, allows))
      .map(([path, version]) => ({ path, version }))
      .sort((x, y) => x.path.localeCompare(y.path))

  const onlyInA = {
    files: onlyFiles(aFiles, bFiles, allowAOnly),
    functions: onlyFns(aFns, bFns, allowAOnly),
    goRequires: onlyDeps(aReq, bReq, allowAOnly),
  }
  const onlyInB = {
    files: onlyFiles(bFiles, aFiles, allowBOnly),
    functions: onlyFns(bFns, aFns, allowBOnly),
    goRequires: onlyDeps(bReq, aReq, allowBOnly),
  }
  return {
    a: aInv.side,
    b: bInv.side,
    onlyInA,
    onlyInB,
    sharedFiles: [...aFiles].filter((f) => bFiles.has(f)).length,
    sharedFunctions: [...aFns.keys()].filter((n) => bFns.has(n)).length,
    onlyInACounts: {
      files: onlyInA.files.length,
      functions: onlyInA.functions.length,
      goRequires: onlyInA.goRequires.length,
    },
    onlyInBCounts: {
      files: onlyInB.files.length,
      functions: onlyInB.functions.length,
      goRequires: onlyInB.goRequires.length,
    },
    truncated: aInv.truncated || bInv.truncated,
  }
}

/** Parse baris diagnostik format `file:baris[:kolom]: pesan` (vet/staticcheck/golangci-lint). */
export function parseGoLintLines(output: string, root: string, type: string): Finding[] {
  const findings: Finding[] = []
  for (const raw of output.split("\n")) {
    if (findings.length >= 500) break
    const m = raw.trim().match(/^(.+?):(\d+)(?::(\d+))?:\s*(.*)$/)
    if (m) {
      findings.push({ file: toPosix(path.relative(root, path.resolve(root, m[1]))), line: Number(m[2]), severity: "medium", type, message: m[4] ? m[4].slice(0, 160) : type })
    }
  }
  return findings
}

/** Parse output `ast-grep scan --json=stream` (NDJSON) menjadi Finding. */
export function parseAstGrepStream(output: string, root: string): Finding[] {
  const findings: Finding[] = []
  for (const raw of output.split("\n")) {
    if (findings.length >= 500) break
    const line = raw.trim()
    if (!line.startsWith("{")) continue
    let obj: Record<string, any>
    try {
      obj = JSON.parse(line) as Record<string, any>
    } catch {
      continue
    }
    if (!obj || typeof obj !== "object" || typeof obj.file !== "string") continue
    const startLine = Number(obj.range?.start?.line)
    const severity =
      obj.severity === "error" ? "high" : obj.severity === "warning" ? "medium" : "low"
    const ruleId = typeof obj.ruleId === "string" && obj.ruleId ? obj.ruleId : "ast-grep"
    const message = typeof obj.message === "string" && obj.message ? obj.message : "ast-grep"
    findings.push({
      file: toPosix(path.relative(root, path.resolve(root, obj.file))),
      line: Number.isFinite(startLine) ? startLine + 1 : 1,
      severity: severity as Finding["severity"],
      type: "astgrep",
      message: `${ruleId}: ${message}`.slice(0, 160),
    })
  }
  return findings
}

export function findOnPath(program: string): boolean {
  const dirs = (process.env.PATH ?? "").split(path.delimiter).filter(Boolean)
  return dirs.some((d) => {
    try {
      return fs.statSync(path.join(d, program)).isFile()
    } catch {
      return false
    }
  })
}

function detectManager(root: string): string {
  const has = (n: string) => fs.existsSync(path.join(root, n))
  return has("pnpm-lock.yaml") ? "pnpm" : has("yarn.lock") ? "yarn" : has("bun.lock") || has("bun.lockb") ? "bun" : "npm"
}

export async function runFormatters(
  root: string,
  signal?: AbortSignal,
): Promise<{ findings: Finding[]; formattersRun: string[] }> {
  const findings: Finding[] = []
  const formattersRun: string[] = []

  if (fs.existsSync(path.join(root, "go.mod"))) {
    const fmt = await runCapture({ program: "gofmt", args: ["-l", "."], cwd: root, timeoutMs: 60000, signal })
    if (!fmt.spawnError && fmt.code === 0) {
      formattersRun.push("gofmt -l")
      for (const f of fmt.output.split("\n").map((s) => s.trim()).filter(Boolean)) {
        findings.push({ file: f, line: 1, severity: "low", type: "format", message: "belum diformat gofmt" })
      }
    }
    const vet = await runCapture({ program: "go", args: ["vet", "./..."], cwd: root, timeoutMs: 120000, signal })
    if (!vet.spawnError && vet.output) {
      formattersRun.push("go vet")
      findings.push(...parseGoLintLines(vet.output, root, "vet"))
    }
    // Linter Go yang lebih dalam, hanya bila proyek mengonfigurasikannya:
    // golangci-lint bila ada .golangci.*, selain itu staticcheck bila
    // ada staticcheck.conf atau binernya tersedia di PATH. Keduanya
    // melampaui go vet yang sudah jalan di atas.
    const golangciConfig = [".golangci.yml", ".golangci.yaml", ".golangci.toml", ".golangci.json"].some((n) =>
      fs.existsSync(path.join(root, n)),
    )
    if (golangciConfig) {
      const lint = await runCapture({ program: "golangci-lint", args: ["run", "./..."], cwd: root, timeoutMs: 180000, signal })
      if (!lint.spawnError) {
        formattersRun.push("golangci-lint run")
        findings.push(...parseGoLintLines(lint.output, root, "golangci_lint"))
      }
    } else if (fs.existsSync(path.join(root, "staticcheck.conf")) || findOnPath("staticcheck")) {
      const sc = await runCapture({ program: "staticcheck", args: ["./..."], cwd: root, timeoutMs: 180000, signal })
      if (!sc.spawnError) {
        formattersRun.push("staticcheck ./...")
        findings.push(...parseGoLintLines(sc.output, root, "staticcheck"))
      }
    }
  }

  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"))
    const lint = pkg?.scripts?.lint
    if (typeof lint === "string" && lint.trim()) {
      const manager = detectManager(root)
      const r = await runCapture({ program: manager, args: ["run", "lint"], cwd: root, timeoutMs: 120000, signal })
      if (!r.spawnError && r.output) {
        formattersRun.push(`${manager} run lint`)
        for (const raw of r.output.split("\n")) {
          const m = raw.trim().match(/^(.+?\.(?:js|mjs|cjs|ts|tsx|jsx|vue)):(\d+)(?::(\d+))?\s*:?\s*(.*)$/)
          if (m) {
            findings.push({ file: m[1], line: Number(m[2]), severity: "low", type: "lint", message: (m[4] || "lint").slice(0, 160) })
          }
        }
      }
    }
  } catch {}

  // ast-grep: aturan struktural proyek sendiri, hanya bila proyek
  // membawa sgconfig.yml/yaml — pola kondisional yang sama dengan
  // golangci-lint di atas. Tanpa config, tidak ada yang dijalankan.
  if (fs.existsSync(path.join(root, "sgconfig.yml")) || fs.existsSync(path.join(root, "sgconfig.yaml"))) {
    const sg = await runCapture({ program: "ast-grep", args: ["scan", "--json=stream", "."], cwd: root, timeoutMs: 180000, signal })
    if (!sg.spawnError) {
      formattersRun.push("ast-grep scan")
      findings.push(...parseAstGrepStream(sg.output, root))
    }
  }

  return { findings, formattersRun }
}
