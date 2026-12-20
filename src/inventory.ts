import * as crypto from "node:crypto"
import * as fs from "node:fs"
import * as path from "node:path"

// Inventory + drift ala AI-BOM: rekam sidik (path, ukuran, sha256) semua
// file sumber di sebuah direktori plugin/paket, lalu bandingkan dengan
// baseline tersimpan untuk mendeteksi file ditambah/dihapus/diubah
// sejak pemindaian terakhir — celah yang tidak ditutup preflight
// (preflight menyaring repo baru; ini mengawasi yang sudah terpasang).
// node_modules/.git/dist dilewati: churn dependensi bukan drift sumber.

const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", "coverage", ".next", ".cache", "vendor"])
const MAX_FILES = 5000
const MAX_HASH_BYTES = 10 * 1024 * 1024
const MAX_DIFF_LIST = 100

export interface InventoryEntry {
  path: string
  bytes: number
  sha256: string | null
}

export interface InventoryResult {
  ok: boolean
  dir: string
  files: number
  total_bytes: number
  truncated?: boolean
  digest: string
  entries: InventoryEntry[]
  diff?: {
    baseline_digest: string
    added: string[]
    removed: string[]
    changed: string[]
    counts: { added: number; removed: number; changed: number }
    unchanged: number
  }
  error?: string
}

function hashFile(abs: string, size: number): string | null {
  if (size > MAX_HASH_BYTES) return null
  try {
    return crypto.createHash("sha256").update(fs.readFileSync(abs)).digest("hex")
  } catch {
    return null
  }
}

export function inventoryDir(rootAbs: string): { entries: InventoryEntry[]; truncated: boolean } {
  const entries: InventoryEntry[] = []
  let truncated = false
  const visit = (absDir: string, depth: number): void => {
    if (entries.length >= MAX_FILES) {
      truncated = true
      return
    }
    let list: fs.Dirent[]
    try {
      list = fs.readdirSync(absDir, { withFileTypes: true })
    } catch {
      return
    }
    list.sort((a, b) => a.name.localeCompare(b.name))
    for (const ent of list) {
      if (entries.length >= MAX_FILES) {
        truncated = true
        return
      }
      if (ent.isSymbolicLink()) continue
      const abs = path.join(absDir, ent.name)
      if (ent.isDirectory()) {
        if (SKIP_DIRS.has(ent.name) || ent.name.startsWith(".")) continue
        if (depth < 10) visit(abs, depth + 1)
        continue
      }
      if (!ent.isFile()) continue
      let size = 0
      try {
        size = fs.statSync(abs).size
      } catch {
        continue
      }
      entries.push({
        path: path.relative(rootAbs, abs).split(path.sep).join("/"),
        bytes: size,
        sha256: hashFile(abs, size),
      })
    }
  }
  visit(rootAbs, 0)
  entries.sort((a, b) => a.path.localeCompare(b.path))
  return { entries, truncated }
}

export function inventoryDigest(entries: InventoryEntry[]): string {
  const h = crypto.createHash("sha256")
  for (const e of entries) h.update(`${e.path}\0${e.sha256 ?? "-"}:${e.bytes}\n`)
  return h.digest("hex")
}

export interface InventoryDiff {
  baseline_digest: string
  added: string[]
  removed: string[]
  changed: string[]
  counts: { added: number; removed: number; changed: number }
  unchanged: number
}

export function diffInventory(baseline: InventoryEntry[], current: InventoryEntry[]): InventoryDiff {
  const base = new Map(baseline.map((e) => [e.path, e]))
  const now = new Map(current.map((e) => [e.path, e]))
  const added: string[] = []
  const removed: string[] = []
  const changed: string[] = []
  let unchanged = 0
  for (const [p, cur] of now) {
    const old = base.get(p)
    if (!old) added.push(p)
    else if (old.sha256 !== cur.sha256 || old.bytes !== cur.bytes) changed.push(p)
    else unchanged++
  }
  for (const p of base.keys()) if (!now.has(p)) removed.push(p)
  added.sort()
  removed.sort()
  changed.sort()
  return {
    baseline_digest: inventoryDigest(baseline),
    added: added.slice(0, MAX_DIFF_LIST),
    removed: removed.slice(0, MAX_DIFF_LIST),
    changed: changed.slice(0, MAX_DIFF_LIST),
    counts: { added: added.length, removed: removed.length, changed: changed.length },
    unchanged,
  }
}

export function parseBaseline(text: string): InventoryEntry[] | string {
  let parsed: any
  try {
    parsed = JSON.parse(text)
  } catch {
    return "baseline bukan JSON yang valid"
  }
  const list = Array.isArray(parsed) ? parsed : parsed?.entries
  if (!Array.isArray(list)) return "baseline harus berupa array entries atau objek {entries:[...]}"
  const out: InventoryEntry[] = []
  for (const item of list) {
    if (!item || typeof item !== "object" || typeof item.path !== "string") return "ada entri baseline tanpa path string"
    out.push({
      path: item.path,
      bytes: typeof item.bytes === "number" && Number.isFinite(item.bytes) ? item.bytes : 0,
      sha256: typeof item.sha256 === "string" ? item.sha256 : null,
    })
  }
  return out
}

export function buildInventory(rootAbs: string, baseline?: InventoryEntry[]): InventoryResult {
  const { entries, truncated } = inventoryDir(rootAbs)
  const result: InventoryResult = {
    ok: true,
    dir: rootAbs,
    files: entries.length,
    total_bytes: entries.reduce((s, e) => s + e.bytes, 0),
    ...(truncated ? { truncated: true } : {}),
    digest: inventoryDigest(entries),
    entries,
  }
  if (baseline) result.diff = diffInventory(baseline, entries)
  return result
}
