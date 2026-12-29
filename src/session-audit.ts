import { spawn } from "node:child_process"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"

// Audit disiplin tool per sesi (REV-DOC-010) + coverage AGENTS.md proyek
// (REV-DOC-011), read-only. Agregasi sesi membaca opencode.db lokal lewat
// subprocess python3 dengan script tertanam dan koneksi `mode=ro` — pola
// yang sama dengan plugin otf (usage) dan memory (maintenance), terbukti
// hidup di runtime ini, bukan tebakan API client. Python/db yang tidak
// ada menghasilkan error eksplisit untuk diubah doctor menjadi warn,
// bukan tebakan diam-diam.

export interface SessionAuditRow {
  session_id: string
  title: string
  updated_ms: number
  calls: number
  shell_calls: number
  shell_reads: number
  full_suite: number
  chained: number
  builder_calls: number
  nudges: number
}

export interface DisciplineIssue {
  level: "warning"
  path: string
  message: string
  fix: string
}

export function resolveSessionDbPath(env: NodeJS.ProcessEnv = process.env): string {
  const fromEnv = env.OPENCODE_DB_PATH?.trim()
  if (fromEnv) return fromEnv
  const base = env.XDG_DATA_HOME?.trim() || path.join(os.homedir(), ".local", "share")
  return path.join(base, "opencode", "opencode.db")
}

const SESSION_AUDIT_PY = `
import sqlite3, json, sys, re
db = sys.argv[1]
limit_sessions = int(sys.argv[2]) if len(sys.argv) > 2 else 20
window = int(sys.argv[3]) if len(sys.argv) > 3 else 50
try:
    con = sqlite3.connect("file:" + db + "?mode=ro", uri=True, timeout=15)
    cur = con.cursor()
    tables = {r[0] for r in cur.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    if "session_v2" not in tables or "session_part" not in tables:
        print(json.dumps({"ok": False, "error": "tabel session_v2/session_part tidak ditemukan di db ini"}))
        raise SystemExit
    sessions = cur.execute("SELECT id, title, time_updated FROM session_v2 ORDER BY time_updated DESC LIMIT ?", (limit_sessions,)).fetchall()
    out = []
    for sid, title, updated in sessions:
        parts = cur.execute("SELECT data FROM session_part WHERE session_id = ? AND type = 'tool' ORDER BY time_created DESC LIMIT ?", (sid, window)).fetchall()
        row = {"session_id": sid, "title": (title or "")[:60], "updated_ms": updated or 0, "calls": 0, "shell_calls": 0, "shell_reads": 0, "full_suite": 0, "chained": 0, "builder_calls": 0, "nudges": 0}
        for (raw,) in parts:
            row["calls"] += 1
            if "\\u25b3 " in raw or "disiplin" in raw:
                row["nudges"] += 1
            try:
                d = json.loads(raw)
            except Exception:
                continue
            name = d.get("name") or ""
            inp = ((d.get("state") or {}).get("input") or {})
            if name == "shell":
                row["shell_calls"] += 1
                cmd = str(inp.get("command") or "")
                if "&&" in cmd or ";" in cmd:
                    row["chained"] += 1
                segs = [s.strip() for s in re.split(r"&&|\\|\\||;|\\|", cmd) if s.strip()]
                first = segs[0] if segs else ""
                # Pengecualian resmi aturan global: suite penuh yang
                # di-redirect ke file .log (detached demi angka docs)
                # bukan pelanggaran — jangan dihitung.
                detached_to_log = bool(re.search(r">>?\\s*\\S+\\.log\\b", cmd))
                follows = bool(re.search(r"(^|\\s)(-\\S*f\\S*|--follow)", first)) and bool(re.search(r"\\b(tail|head)\\b", first))
                is_read = bool(re.match(r"(cat|head|tail)\\s+(?:-\\S+\\s+)*[^\\s-]", first)) and ">" not in first and "<<" not in first and not follows
                is_sed_print = bool(re.match(r"sed\\s", first)) and not re.search(r"(^|\\s)-i(\\s|$)", first) and ">" not in first and bool(re.search(r"(^|\\s)-n\\b", first) or re.search(r"['\\\"][^'\\\"]*p['\\\"]", first))
                if is_read or is_sed_print:
                    row["shell_reads"] += 1
                for seg in segs:
                    if detached_to_log:
                        break
                    if re.match(r"go\\s+test\\b", seg) and "..." in seg and not re.search(r"(^|\\s)-run\\b", seg):
                        row["full_suite"] += 1; break
                    if re.match(r"(npm|pnpm|yarn|bun)\\s+(run\\s+)?test\\b", seg):
                        row["full_suite"] += 1; break
                    if re.match(r"pytest\\b", seg):
                        rest = [t for t in seg[len("pytest"):].strip().split() if t and not t.startswith("-")]
                        if not rest:
                            row["full_suite"] += 1; break
                    if re.match(r"cargo\\s+test\\b", seg):
                        rest = [t for t in re.sub(r"^cargo\\s+test\\b", "", seg).strip().split() if t and t != "--" and not t.startswith("-")]
                        if not rest:
                            row["full_suite"] += 1; break
            elif name == "execute":
                code = str(inp.get("code") or "")
                if "tools.builder." in code or "builder_test_cmd" in code or "builder_" in code:
                    row["builder_calls"] += 1
        out.append(row)
    print(json.dumps({"ok": True, "sessions": out}))
except Exception as e:
    print(json.dumps({"ok": False, "error": str(e)}))
`

export async function auditSessions(opts: { dbPath?: string; pythonBin?: string; limitSessions?: number; window?: number } = {}): Promise<
  { ok: true; sessions: SessionAuditRow[] } | { ok: false; error: string }
> {
  const dbPath = opts.dbPath ?? resolveSessionDbPath()
  if (!fs.existsSync(dbPath)) return { ok: false, error: `opencode.db tidak ditemukan di ${dbPath}` }
  const pythonBin = opts.pythonBin ?? "python3"
  const args = ["-c", SESSION_AUDIT_PY, dbPath, String(opts.limitSessions ?? 20), String(opts.window ?? 50)]
  return new Promise((resolve) => {
    let out = ""
    let err = ""
    let done = false
    const finish = (v: { ok: true; sessions: SessionAuditRow[] } | { ok: false; error: string }) => {
      if (done) return
      done = true
      resolve(v)
    }
    let child
    try {
      child = spawn(pythonBin, args, { stdio: ["ignore", "pipe", "pipe"] })
    } catch (e) {
      finish({ ok: false, error: `python3 tidak tersedia: ${(e as Error).message}` })
      return
    }
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL")
      } catch {}
      finish({ ok: false, error: "audit sesi timeout (20 dtk)" })
    }, 20000)
    child.stdout?.on("data", (d: Buffer) => {
      out += d.toString("utf8")
    })
    child.stderr?.on("data", (d: Buffer) => {
      err += d.toString("utf8")
    })
    child.on("error", (e) => {
      clearTimeout(timer)
      finish({ ok: false, error: `python3 tidak tersedia: ${e.message}` })
    })
    child.on("close", (code) => {
      clearTimeout(timer)
      try {
        const parsed = JSON.parse(out.trim().split("\n").filter(Boolean).pop() ?? "")
        if (parsed && parsed.ok && Array.isArray(parsed.sessions)) return finish({ ok: true, sessions: parsed.sessions })
        return finish({ ok: false, error: String(parsed?.error ?? err.trim() ?? `python sesi exit ${code}`) })
      } catch {
        return finish({ ok: false, error: err.trim() || `output audit sesi tidak bisa diparse (exit ${code})` })
      }
    })
  })
}

// Ambang didasarkan pada pola pelanggaran yang teramati nyata di sesi
// lokal (baca-file via shell berulang, suite penuh lokal, rantai command
// dominan) — jendela per sesi adalah 50 tool call terakhir.
const READ_MIN = 3
export function sessionDisciplineIssues(sessions: SessionAuditRow[]): DisciplineIssue[] {
  const issues: DisciplineIssue[] = []
  const label = (s: SessionAuditRow) => `"${s.title || s.session_id.slice(0, 12)}"`
  const readers = sessions.filter((s) => s.shell_reads >= READ_MIN)
  if (readers.length) {
    const total = readers.reduce((n, s) => n + s.shell_reads, 0)
    issues.push({
      level: "warning",
      path: "opencode.db:session_part",
      message: `${readers.length} sesi membaca file via shell >=${READ_MIN}x dalam 50 panggilan terakhir (total ${total}x; terbanyak ${label(readers[0])} ${readers[0].shell_reads}x) — padanannya tool read`,
      fix: "tanam pemetaan di AGENTS.md proyek (builder_agents_scaffold) dan patuhi nudge △ disiplin: baca pakai read/grep/glob, bukan cat/sed/python-reader",
    })
  }
  const suiter = sessions.filter((s) => s.full_suite >= 1)
  if (suiter.length) {
    const total = suiter.reduce((n, s) => n + s.full_suite, 0)
    issues.push({
      level: "warning",
      path: "opencode.db:session_part",
      message: `${suiter.length} sesi menjalankan suite penuh via shell (total ${total}x; pertama ${label(suiter[0])})`,
      fix: "suite penuh via CI (deployer_ci_wait/ci_status); lokal hanya test terarah via builder_test_cmd, atau suite penuh detached ke log demi angka docs/hasil-test.md",
    })
  }
  const chained = sessions.filter((s) => s.shell_calls >= 10 && s.chained > s.shell_calls / 2)
  if (chained.length) {
    issues.push({
      level: "warning",
      path: "opencode.db:session_part",
      message: `${chained.length} sesi merantai shell >50% panggilan (terbanyak ${label(chained[0])} ${chained[0].chained}/${chained[0].shell_calls})`,
      fix: "satu perintah per panggilan shell dengan parameter workdir, bukan cd && … && …",
    })
  }
  return issues
}

// --- coverage AGENTS.md proyek (REV-DOC-011) -------------------------------

const PROJECT_MARKERS = ["go.mod", "Cargo.toml", "package.json", "pyproject.toml"]
const SKIP_DIRS = new Set(["node_modules", "target", ".agent-memory", ".reviewer", ".writer", "dist", "build"])

export interface AgentsCoverage {
  checked: string[]
  missing: string[]
}

export function checkAgentsCoverage(root: string): AgentsCoverage {
  const rootAbs = path.resolve(root)
  const isProject = (abs: string): boolean => PROJECT_MARKERS.some((m) => fs.existsSync(path.join(abs, m)))
  const collect = (parent: string, into: Set<string>) => {
    let entries: string[] = []
    try {
      entries = fs.readdirSync(parent)
    } catch {
      return
    }
    for (const ent of entries.sort()) {
      if (ent.startsWith(".") || SKIP_DIRS.has(ent)) continue
      const abs = path.join(parent, ent)
      try {
        if (!fs.statSync(abs).isDirectory()) continue
      } catch {
        continue
      }
      if (isProject(abs) || fs.existsSync(path.join(abs, "AGENTS.md"))) into.add(abs)
      if (into.size >= 40) return
    }
  }
  // Root sesi selalu diperiksa; proyeknya bisa berada sebagai anak
  // (workspace induk seperti /root) maupun sebagai saudara (sesi di dalam
  // satu repo proyek). Marker .git sengaja tidak dipakai: terlalu umum
  // (fixture test sementara pun punya .git).
  const found = new Set<string>([rootAbs])
  collect(rootAbs, found)
  collect(path.dirname(rootAbs), found)
  const checked = [rootAbs, ...[...found].filter((d) => d !== rootAbs).sort()].slice(0, 40)
  const missing = checked.filter((d) => !fs.existsSync(path.join(d, "AGENTS.md")))
  return { checked, missing }
}

export function agentsCoverageIssues(cov: AgentsCoverage): DisciplineIssue[] {
  if (!cov.missing.length) return []
  const names = cov.missing.slice(0, 5).map((d) => path.basename(d)).join(", ")
  return [
    {
      level: "warning",
      path: "AGENTS.md",
      message: `${cov.missing.length} dari ${cov.checked.length} proyek tanpa AGENTS.md lokal (${names}${cov.missing.length > 5 ? ", …" : ""}) — aturan global saja terbukti kurang: model berulang kali memakai shell untuk tugas bertool khusus`,
      fix: "tanam AGENTS.md per proyek via builder_agents_scaffold (pemetaan tugas→tool sesuai stack), lalu tambahkan /AGENTS.md ke .gitignore proyek itu",
    },
  ]
}
