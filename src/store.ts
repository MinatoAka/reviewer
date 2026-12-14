import * as fs from "node:fs"
import * as path from "node:path"
import type { Finding } from "./review.ts"

// Temuan per kategori disimpan di .reviewer/findings.json dalam proyek;
// reviewer_report menggabungkannya menjadi laporan gerbang pre-release.

export type FindingsByCategory = Record<string, Finding[]>

function file(root: string): string {
  return path.join(path.resolve(root), ".reviewer", "findings.json")
}

export function loadFindings(root: string): FindingsByCategory {
  try {
    const data = JSON.parse(fs.readFileSync(file(root), "utf8"))
    return data && typeof data === "object" ? data : {}
  } catch {
    return {}
  }
}

export function saveCategory(root: string, category: string, findings: Finding[]): void {
  const all = loadFindings(root)
  all[category] = findings
  const abs = file(root)
  fs.mkdirSync(path.dirname(abs), { recursive: true })
  const tmp = `${abs}.tmp-${process.pid}`
  fs.writeFileSync(tmp, JSON.stringify(all, null, 2) + "\n", "utf8")
  fs.renameSync(tmp, abs)
}
