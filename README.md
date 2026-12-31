# Reviewer — OpenCode Reviewer Tools

[![CI](https://github.com/MinatoAka/reviewer/actions/workflows/ci.yml/badge.svg)](https://github.com/MinatoAka/reviewer/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/github/license/MinatoAka/reviewer)](LICENSE)
[![Version](https://img.shields.io/badge/dynamic/json?label=version&prefix=v&query=%24.version&url=https%3A%2F%2Fraw.githubusercontent.com%2FMinatoAka%2Freviewer%2Fmain%2Fpackage.json)](package.json)
[![OpenCode Plugin](https://img.shields.io/badge/OpenCode-plugin%20server-blueviolet)](https://opencode.ai/docs/build/plugins)
[![Node.js](https://img.shields.io/badge/dynamic/json?label=node&color=brightgreen&query=%24.engines.node&url=https%3A%2F%2Fraw.githubusercontent.com%2FMinatoAka%2Freviewer%2Fmain%2Fpackage.json)](package.json)
![Platform](https://img.shields.io/badge/platform-Linux%20%7C%20macOS%20%7C%20Termux-lightgrey)
[![Support via Saweria](https://img.shields.io/badge/Support-Saweria-orange)](https://saweria.co/AKaAturDompet)

> **English summary:** Pre-release review and antivirus repo screening for
> OpenCode: quarantine preflight scans catch planted payloads and
> worm-style propagation instructions before a repo is adopted, plus diff
> review, static scanners, schema/log audits, LOC stats, and a gated
> report. Tools stay hidden until review intent is detected. Full
> documentation below is in Bahasa Indonesia.

Plugin server OpenCode (V2) untuk pemeriksaan **sebelum rilis** dan
penyaringan antivirus repo baru: saring repo di karantina tanpa eksekusi
(`reviewer_preflight` — payload tanam, rantai unduh-eksekusi, dan
instruksi propagasi ala cacing diblokir sebelum repo diadopsi), tentukan
scope diff dan area risikonya, pindai code/security/performance/database/
style pada perubahan itu, lalu gabungkan temuannya menjadi laporan gerbang.
Builder membuat, writer menulis, deployer merilis — reviewer yang
mengecek semuanya sebelum berangkat.

## On/off otomatis

Tool `reviewer_*` **tersembunyi secara default** — hook `context`
mencabutnya dari request model selama sesi tidak dalam mode review,
jadi beban skemanya nol saat coding biasa. Tool muncul otomatis begitu
niat review terdeteksi dari pesanmu (*review, audit, periksa kode,
sebelum rilis*, dst.), tetap menempel per sesi, dan bisa dipaksa atau
dimatikan kapan pun dengan slash command **`/review-on`** /
**`/review-off`**. Opsi config `forceOn: true` membuatnya selalu tampil
di proyek tertentu; `enabled: false` mematikannya total.

## Fitur

| Tool | Fungsi singkat |
|---|---|
| `reviewer_scope` | Scope review: file berubah (worktree/staged/base-ref/path), commit, statistik diff, klasifikasi area risiko (auth, payment, database, concurrency, network, ui, config). |
| `reviewer_code` | Pola soal kualitas code: catch kosong, promise ditelan, cast paksa, debug tertinggal, marker TODO, supresi linter. |
| `reviewer_security` | Pola keamanan code biasa: injeksi SQL/command, kripto lemah, TLS verify off, CORS wildcard, deserialisasi tak aman, SSRF & traversal shapes. (Secrets ter-hardcode tetap domain `builder_audit_secrets`.) |
| `reviewer_performance` | Hotspot: query/fetch di dalam loop (curiga N+1), `SELECT *`, query tanpa LIMIT, blocking sync call, nested loop, alokasi di loop. |
| `reviewer_database` | Bahaya database di SQL/migrasi/kode: DDL destruktif (DROP/TRUNCATE), DELETE/UPDATE tanpa WHERE, ALTER DROP, `foreign_keys=OFF`, CREATE TABLE tanpa PRIMARY KEY. Heuristik daftar periksa, bukan runner migrasi. |
| `reviewer_style` | Jalankan formatter/linter proyek (`gofmt`, `go vet`, `golangci-lint`/`staticcheck`/`ast-grep scan` kondisional sesuai config proyek, script `lint`) dan parse hasilnya, ekstrak aturan AGENTS.md, cek konsistensi nama fungsi. |
| `reviewer_record` | Catat temuan manual/semantik (bug logika, edge case) ke store yang sama agar ikut ke gerbang report. Kirim ulang temuan identik dengan `resolvedReason` untuk menutupnya dengan alasan (keluar dari gerbang, tetap terdaftar). |
| `reviewer_variants` | Bandingkan dua varian proyek (mis. OSS vs premium): file, fungsi, dan dependensi yang hanya ada di satu sisi, dengan allowlist sisi. |
| `reviewer_outline` | Outline ringkas satu file: deklarasi + tanda tangan + rentang baris (Go penuh termasuk generics/method), pengganti membaca file panjang ke konteks. |
| `reviewer_refs` | Semua definisi/pemakaian satu simbol per file:baris (termasuk test), sadar selector Go dan baris import. |
| `reviewer_report` | Gabungkan temuan tersimpan per kategori menjadi laporan gerbang: `fail` bila ada severity high terbuka. Menyertakan `verdict` (risk_level, merge_recommendation, security_concerns) dan daftar `resolvedFindings` beralasan. |
| `reviewer_schema_audit` | Ukur beban skema tool semua plugin terpasang (karakter + aproksimasi token per tool, porsi selalu-tampil vs ter-gate) untuk menemukan kandidat gating berikutnya. |
| `reviewer_preflight` | Saring repo sebelum diadopsi: fetch ke karantina tmp tanpa menjalankan apa pun (clone `--no-checkout` / arsip lokal tervalidasi), lalu scan pola tanam (unduh-eksekusi, decode+exec, reverse shell/penambang), indikator malware tooling eksploitasi (msfvenom/msfconsole/meterpreter, handler config, modul exploit), stealer credential store (SSH key/AWS/auth.json + eksfiltrasi), wrapper self-deploy (salin diri ke direktori sistem, hapus jejak postinstall, spawn detached tersembunyi, persistence), injeksi prompt di docs, symlink lari, submodule berisiko, workflow tak aman, lifecycle script jaringan, instruksi propagasi diri, dan masalah manifest paket (nama/versi/license/path tak valid, `.env` terbawa). Verdict `blocked`/`warn`/`clean` plus skor quality & trust terpisah; isi submodule di-clone terpisah (depth 1, URL allowlist, path tervalidasi) dan ikut discan dengan temuan berprefix path (`scanSubmodules:false` untuk mematikan); payload ter-obfuscasi (base64/escape/concat) didekode lalu dicocokkan polanya; yang tidak ter-scan dinyatakan eksplisit di `limitations`. Karantina dihapus sesudahnya kecuali `keepQuarantine`. |
| `reviewer_inventory` | Inventaris plugin/paket terpasang: sha256+ukuran per file sumber (node_modules dilewati) dengan digest keseluruhan; dengan baseline JSON, laporkan drift added/removed/changed sejak pemindaian terakhir. Read-only. |
| `reviewer_log_summary` | Ringkas `opencode.log`: kegagalan muat plugin, URL HTTP error terbanyak, hitungan muat per plugin, run terbaru. Kegagalan muat juga bertanda run asal (`in_latest_run`, `last_run`) agar kegagalan historis dari run lama tak tertukar dengan run aktif. |
| `reviewer_doctor` | Pemeriksaan kesehatan instalasi (read-only): beban skema plugin, kegagalan muat di log (fail hanya bila di run aktif; historis = warn), ukuran log, struktur `opencode.json` (pembaca JSONC toleran komentar/trailing comma; provider/model/plugin/MCP — termasuk nama key MCP terlarang), dan validasi spesifikasi skill terpasang (format nama, batas panjang deskripsi, key frontmatter asing, nilai boolean, nilai YAML tak-terquote yang membuat runtime membuang skill). Termasuk selftest scanner: fixture tertanam (deserialisasi/SQLi/unduh-eksekusi) wajib tertangkap dan fixture bersih wajib lolos. Konsistensi versi paket vs tag remote terbaru tiap plugin juga dibandingkan (tag tak terbaca = warn, bukan fail). Anggaran konteks (`compaction`/`tool_output`) diperiksa kewajarannya sebagai check `context_budget` (REV-DOC-008): tipe salah = fail, nilai ekstrem = warn. Kesehatan bank memori sesi (proyek + global) diperiksa sebagai check `memory_health` (REV-DOC-009): konten duplikat persis lintas key, key ganda berkonten berbeda (kontradiktif), baris korup `memories.jsonl`, dan `handoff.json` tanpa bagian wajib (`goal`/`done`/`decisions`/`next`) = warn dengan fix ke plugin memory. Disiplin tool per sesi (`session_discipline`, REV-DOC-010) diagregat read-only dari `opencode.db` (jendela 50 tool call terakhir/sesi): baca-file via shell berulang, suite penuh lokal, dan rantai command dominan = warn. Coverage `AGENTS.md` proyek (`agents_coverage`, REV-DOC-011) menandai proyek tanpa pemetaan tugas→tool lokal. Tiap cek non-pass membawa `fix`. |
| `reviewer_loc` | Statistik baris per bahasa (files/code/comments/blanks) ala tokei — biner tokei bila tersedia, penghitung native sadar-gitignore sebagai fallback; bila tokei ada tetapi gagal (spawn/timeout/output terpotong tak terparse), field `tokei_error` melaporkannya alih-alih diam-diam turun kelas; ekstensi `.v` yang oleh tokei diklasifikasikan sebagai Coq diremap ke V berbasis isi file (token V vs vernakular Coq) dan dihitung ulang secara native; opsi daftar file terbesar. |

Temuan tiap scanner tersimpan di `.reviewer/findings.json` dalam proyek
dan digabung oleh `reviewer_report` — model tidak perlu mengingat
temuan antar-panggilan.

## Struktur

```
reviewer/
├── .github/workflows/ci.yml   CI: test + typecheck
├── docs/                      Dokumentasi lengkap (lihat bawah)
├── src/
│   ├── index.ts               Registrasi plugin, hook auto on/off, slash command, 17 tool
│   ├── review.ts              Scope git, klasifikasi risiko, scanner statis, formatter proyek
│   ├── store.ts               Penyimpanan temuan .reviewer/findings.json
│   ├── preflight.ts           Saring repo di karantina sebelum diadopsi (clone/arisp tanpa eksekusi)
│   └── loc.ts                 Statistik LOC per bahasa (biner tokei bila ada, native fallback)
│   ├── schema-audit.ts        Audit beban skema tool plugin terpasang
│   └── log-summary.ts         Peringkasan opencode.log (failed load, HTTP error, muat plugin)
├── test/reviewer.test.ts      91 test (pure logic + wiring + hook + git fixture + autodetect repo + record/variants + git-lock + outline/refs + database + schema-audit/log-summary + golangci-lint + preflight/manifest/skor + skip biner/cache file + ast-grep + loc + inventory drift + doctor + config-check/context_budget + memory-check + session-audit + malware + skill-spec + collector .v/os.execute + docs drift guard)
├── docs/tools.md              Referensi tool terdaftar (generate dari skema; npm run docs:gen)
├── install.sh                 Installer curl | sh
├── package.json
└── README.md                  File ini
```

## Instalasi

```bash
curl -fsSL https://raw.githubusercontent.com/MinatoAka/reviewer/main/install.sh | sh
```

Installer men-clone ke `~/.config/opencode/plugins/reviewer` (otomatis
ditemukan OpenCode, tanpa `npm install`), lalu verifikasi dengan
`opencode plugin list` → harus ada baris `reviewer`. Ingat: tool-nya
sengaja tersembunyi sampai mode review aktif — ketik `/review-on` di
sesi untuk memunculkannya paksa, atau langsung minta "review perubahan
ini". Detail konfigurasi ada di
[docs/panduan-penggunaan.md](docs/panduan-penggunaan.md).

## Dokumentasi

Detail lengkap ada di folder [`docs/`](docs/) — README ini sengaja hanya
ringkasan. Isinya:

- [Panduan Penggunaan](docs/panduan-penggunaan.md) — mode on/off otomatis, detail tiap tool, contoh input/output, workflow, konfigurasi
- [Arsitektur](docs/arsitektur.md) — peta modul, mekanisme hook context, heuristik scanner, batasan
- [Troubleshooting](docs/troubleshooting.md) — gejala umum dan perbaikan
- [Hasil Test & Verifikasi](docs/hasil-test.md) — bukti test dan smoke test

Lisensi: MIT ([LICENSE](LICENSE)); lisensi tambahan MITNC (MIT + No Claude) di [LICENSE-MITNC](LICENSE-MITNC).
