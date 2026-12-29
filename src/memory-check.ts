import * as crypto from "node:crypto"
import * as fs from "node:fs"
import * as path from "node:path"

// Kesehatan bank memori sesi (plugin memory): duplikat konten persis
// lintas key, key ganda dengan konten berbeda (kontradiktif), baris
// korup di memories.jsonl, dan handoff.json tanpa bagian wajib
// (goal/done/decisions/next). Read-only: bank tidak pernah diubah di
// sini — perbaikan lewat memory_record/memory_handoff/memory_prune
// di plugin memory. Hash konten memakai normalisasi yang sama dengan
// plugin memory (trim + lowercase, SHA-256) dan menghormati field
// content_hash tersimpan bila ada.

export interface MemoryHealthIssue {
  level: "warning"
  path: string
  message: string
  fix: string
}

export interface MemoryBankReport {
  label: string
  dir: string
  entries: number
  corrupt_lines: number
}

const MEMORIES_FILE = "memories.jsonl"
const HANDOFF_FILE = "handoff.json"
// Bagian wajib handoff: tanpa ini sesi berikutnya tidak punya
// keputusan/langkah berikut yang bisa dilanjutkan.
const HANDOFF_REQUIRED = ["goal", "done", "decisions", "next"] as const

function contentHashOf(content: string): string {
  return crypto.createHash("sha256").update(content.trim().toLowerCase()).digest("hex")
}

interface BankEntry {
  key: string
  hash: string
}

function readBank(bank: { label: string; dir: string }, issues: MemoryHealthIssue[]): MemoryBankReport | undefined {
  const file = path.join(bank.dir, MEMORIES_FILE)
  let text: string
  try {
    text = fs.readFileSync(file, "utf8")
  } catch {
    return undefined
  }
  const entries: BankEntry[] = []
  let corrupt = 0
  for (const line of text.split("\n")) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      const parsed = JSON.parse(trimmed)
      if (parsed && typeof parsed.key === "string" && parsed.key && typeof parsed.content === "string") {
        const hash =
          typeof parsed.content_hash === "string" && parsed.content_hash ? parsed.content_hash : contentHashOf(parsed.content)
        entries.push({ key: parsed.key, hash })
      } else {
        corrupt++
      }
    } catch {
      corrupt++
    }
  }
  const report: MemoryBankReport = { label: bank.label, dir: bank.dir, entries: entries.length, corrupt_lines: corrupt }
  if (corrupt > 0) {
    issues.push({
      level: "warning",
      path: file,
      message: `bank ${bank.label}: ${corrupt} baris korup di ${MEMORIES_FILE} (dilewati plugin memory, tapi tanda korupsi file)`,
      fix: `perbaiki ${file} secara manual atau tulis ulang lewat memory_record (backup bank dulu)`,
    })
  }
  // Key ganda: key yang sama muncul lebih dari sekali dalam satu bank.
  // Konten berbeda pada key yang sama = kontradiksi; konten sama =
  // duplikat baris murni.
  const byKey = new Map<string, Set<string>>()
  for (const e of entries) {
    const set = byKey.get(e.key) ?? new Set<string>()
    set.add(e.hash)
    byKey.set(e.key, set)
  }
  const dupKeyNames: string[] = []
  let contradictory = 0
  for (const [key, hashes] of byKey) {
    const lines = entries.filter((e) => e.key === key).length
    if (lines > 1) {
      dupKeyNames.push(key)
      if (hashes.size > 1) contradictory++
    }
  }
  if (dupKeyNames.length) {
    issues.push({
      level: "warning",
      path: file,
      message: `bank ${bank.label}: ${dupKeyNames.length} key ganda (${dupKeyNames.slice(0, 3).join(", ")}${dupKeyNames.length > 3 ? ", …" : ""})${contradictory ? `, ${contradictory} di antaranya berkonten berbeda (kontradiktif)` : ""}`,
      fix: "tulis ulang entri itu lewat memory_record dengan key yang sama agar bank menyimpan satu versi per key",
    })
  }
  // Konten duplikat persis lintas key berbeda: makna sama, key beda —
  // kandidat memory_prune/konsolidasi, bukan korupsi.
  const keysByHash = new Map<string, Set<string>>()
  for (const e of entries) {
    const set = keysByHash.get(e.hash) ?? new Set<string>()
    set.add(e.key)
    keysByHash.set(e.hash, set)
  }
  const dupGroups = [...keysByHash.values()].filter((keys) => keys.size > 1)
  if (dupGroups.length) {
    const examples = dupGroups.slice(0, 3).map((keys) => [...keys].join(" = ")).join("; ")
    issues.push({
      level: "warning",
      path: file,
      message: `bank ${bank.label}: ${dupGroups.length} kelompok konten duplikat persis lintas key (${examples})`,
      fix: "jalankan memory_prune (dedupe) atau gabungkan lewat memory_record pada satu key, lalu hapus key duplikatnya",
    })
  }
  // Handoff: hanya dinilai bila file-nya ada — ketiadaan handoff di
  // tengah sesi adalah keadaan normal, bukan masalah kesehatan.
  const handoffFile = path.join(bank.dir, HANDOFF_FILE)
  if (fs.existsSync(handoffFile)) {
    let handoff: any
    try {
      handoff = JSON.parse(fs.readFileSync(handoffFile, "utf8"))
    } catch {
      issues.push({
        level: "warning",
        path: handoffFile,
        message: `bank ${bank.label}: handoff.json tidak bisa diparse`,
        fix: "tulis ulang handoff lewat memory_handoff; backup handoff.json korup itu dulu bila masih bernilai",
      })
    }
    if (handoff) {
      const missing = HANDOFF_REQUIRED.filter((field) => {
        const v = handoff[field]
        if (field === "goal") return typeof v !== "string" || !v.trim()
        return !Array.isArray(v) || v.length === 0
      })
      if (missing.length) {
        issues.push({
          level: "warning",
          path: handoffFile,
          message: `bank ${bank.label}: handoff.json tanpa bagian wajib: ${missing.join(", ")}`,
          fix: "lengkapi lewat memory_handoff (goal, done, decisions, next wajib terisi) sebelum sesi berikutnya bergantung padanya",
        })
      }
    }
  }
  return report
}

/**
 * Periksa kesehatan bank memori sesi pada direktori yang diberikan
 * (label bebas, mis. "proyek" / "global"). Bank yang tidak ada
 * dilewati senyap; hasil kosong berarti tidak ada bank terdeteksi.
 */
export function checkMemoryHealth(banks: { label: string; dir: string }[]): { banks: MemoryBankReport[]; issues: MemoryHealthIssue[] } {
  const issues: MemoryHealthIssue[] = []
  const reports: MemoryBankReport[] = []
  for (const bank of banks) {
    const report = readBank(bank, issues)
    if (report) reports.push(report)
  }
  return { banks: reports, issues }
}
