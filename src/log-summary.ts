import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"

// Ringkas opencode.log: kegagalan muat plugin, URL HTTP error terbanyak,
// dan hitungan muat per plugin — pengganti grep manual berulang ke log
// belasan MB. Parser murni (teks masuk, ringkasan keluar) agar mudah
// diuji dengan fixture.

export interface FailedLoad {
  target: string
  count: number
  cause_sample: string
  last_seen: string
  /** true bila kegagalan ini juga terjadi di run terakhir yang tercatat di log */
  in_latest_run: boolean
  /** run tempat kejadian terakhir kegagalan ini */
  last_run?: string
}

export interface HttpErrorRow {
  method: string
  url: string
  status: number
  count: number
  last_seen: string
}

export interface LogSummaryResult {
  ok: boolean
  path: string
  lines: number
  latest_run?: string
  failed_loads: FailedLoad[]
  /** total semua kejadian failed-load di log, sebelum pemotongan top-N */
  failed_loads_total: number
  http_errors: HttpErrorRow[]
  plugin_loads: Array<{ id: string; count: number }>
  error?: string
}

const MAX_READ_BYTES = 8_000_000

export function defaultLogPath(): string {
  const xdg = process.env.XDG_DATA_HOME?.trim()
  const base = xdg ? path.join(xdg, "opencode") : path.join(os.homedir(), ".local", "share", "opencode")
  return path.join(base, "log", "opencode.log")
}

function field(line: string, key: string): string {
  const m = line.match(new RegExp(`(?:^|\\s)${key}=(\\S+)`))
  return m?.[1] ?? ""
}

export function parseOpencodeLog(text: string, topN = 10): Omit<LogSummaryResult, "ok" | "path"> {
  const cap = Math.min(50, Math.max(1, Math.round(topN)))
  const lines = text.split("\n")
  const failed = new Map<string, FailedLoad & { runs: Set<string> }>()
  const httpErrors = new Map<string, HttpErrorRow>()
  const loads = new Map<string, number>()
  let latestRun = ""

  for (const line of lines) {
    if (!line) continue
    const ts = field(line, "timestamp")
    const run = field(line, "run")
    if (run) latestRun = run

    if (line.includes("failed to load plugin")) {
      const target = field(line, "target") || "?"
      // cause di-escape log dengan \" di dalamnya; regex harus tahan
      // kutip-escape, kalau tidak nama file penyebab terpotong sebelum terbaca.
      const causeMatch = line.match(/cause="((?:[^"\\]|\\.)*)"/)
      const cause = (causeMatch?.[1] ?? "").replace(/\\"/g, '"').slice(0, 160)
      const key = `${target}|${cause.slice(0, 80)}`
      const row = failed.get(key) ?? { target, count: 0, cause_sample: cause, last_seen: ts, in_latest_run: false, runs: new Set<string>() }
      row.count++
      row.last_seen = ts
      if (run) {
        row.runs.add(run)
        row.last_run = run
      }
      failed.set(key, row)
      continue
    }

    if (line.includes("loading plugin")) {
      const id = field(line, "id")
      if (id) loads.set(id, (loads.get(id) ?? 0) + 1)
      continue
    }

    const http = line.match(/http\.method=(\w+).*http\.url=(\S+) http\.status=(\d+)/)
    if (http && Number(http[3]) >= 400) {
      const key = `${http[1]} ${http[3]} ${http[2]}`
      const row = httpErrors.get(key) ?? {
        method: http[1],
        url: http[2],
        status: Number(http[3]),
        count: 0,
        last_seen: ts,
      }
      row.count++
      row.last_seen = ts
      httpErrors.set(key, row)
    }
  }

  // latest_run baru diketahui di akhir parse; in_latest_run dihitung dari
  // himpunan run yang tercatat per baris kegagalan. Tanpa run= sama sekali
  // di log, semua kegagalan dianggap run aktif (fail-closed untuk doctor).
  const failedTotal = [...failed.values()].reduce((s, r) => s + r.count, 0)
  const failedLoads = [...failed.values()]
    .map(({ runs, ...row }) => ({ ...row, in_latest_run: latestRun ? runs.has(latestRun) : true }))
    .sort((a, b) => b.count - a.count)
    .slice(0, cap)

  return {
    lines: lines.length,
    latest_run: latestRun || undefined,
    failed_loads: failedLoads,
    failed_loads_total: failedTotal,
    http_errors: [...httpErrors.values()].sort((a, b) => b.count - a.count).slice(0, cap),
    plugin_loads: [...loads.entries()]
      .map(([id, count]) => ({ id, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, cap),
  }
}

export function summarizeLogPath(rawPath: string | undefined, topN = 10): LogSummaryResult {
  const abs = path.resolve(rawPath?.trim() ? rawPath : defaultLogPath())
  const home = os.homedir() + path.sep
  const tmp = os.tmpdir() + path.sep
  if (!abs.endsWith(".log") || (!abs.startsWith(home) && !abs.startsWith(tmp))) {
    return {
      ok: false,
      path: abs,
      lines: 0,
      failed_loads: [],
      failed_loads_total: 0,
      http_errors: [],
      plugin_loads: [],
      error: "path log harus file .log di dalam home/tmpdir",
    }
  }
  let text: string
  try {
    const buf = fs.readFileSync(abs)
    text = buf.length > MAX_READ_BYTES ? buf.subarray(buf.length - MAX_READ_BYTES).toString("utf8") : buf.toString("utf8")
  } catch {
    return {
      ok: false,
      path: abs,
      lines: 0,
      failed_loads: [],
      failed_loads_total: 0,
      http_errors: [],
      plugin_loads: [],
      error: `log tidak ditemukan: ${abs}`,
    }
  }
  return { ok: true, path: abs, ...parseOpencodeLog(text, topN) }
}
