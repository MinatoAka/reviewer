# Hasil Test & Verifikasi

Halaman ini mendokumentasikan bukti pengujian plugin reviewer. Semua
angka adalah keluaran perintah yang benar-benar dijalankan di mesin
pengembangan (Linux, Node 24), bukan perkiraan.

## Test otomatis

Perintah:

```bash
npm install
npm test          # node --test test/reviewer.test.ts
npm run typecheck # tsc --noEmit
```

Hasil:

```text
ℹ tests 21
ℹ suites 4
ℹ pass 21
ℹ fail 0
```

Typecheck (`tsc --noEmit`): bersih, tanpa error.

### Yang dicakup test (`test/reviewer.test.ts`)

| Suite | Isi |
|---|---|
| `wiring + auto on/off` | Enam tool `reviewer_*` + dua slash command terdaftar; `detectReviewIntent` mengenali frasa review Indonesia/Inggris dan menolak perintah coding biasa; ekstraksi teks user terakhir dari berbagai bentuk pesan; hook context **menyembunyikan** tool reviewer pada prompt coding, **memunculkannya** pada prompt review dan menempelkannya per sesi (sesi lain tetap tersembunyi); `/review-off` lalu `/review-on` membalik status sesi dengan benar; opsi `forceOn` selalu menampilkan tool |
| `scope + klasifikasi risiko` | Klasifikasi path ke area auth/payment/database/concurrency/ui/tests; scope worktree pada repo git fixture sungguhan menemukan file baru `src/auth/session.ts` (untracked, `-uall`) dan file berubah beserta area auth; mode `path` pada satu file tanpa git |
| `scanner code/security/performance/style` | Code: empty catch, promise ditelan, cast paksa, debugger, sisa console.log tertangkap. Security: konkatenasi SQL, pickle, MD5, verify=False tertangkap. Performance: panggilan query di dalam loop (N+1), SELECT \*, blocking sync tertangkap. Style: nama fungsi Python minoritas (camel di tengah snake_case) tertandai |
| `report gate` | Tanpa temuan tersimpan report menolak jujur; setelah `reviewer_security` pada fixture SQL-injection, report tergabung dengan gate `fail` dan hitungan high benar; style membaca aturan dari AGENTS.md fixture dan menyimpan temuannya |

Semua test offline (repo git temp, direktori temp, mock `ctx` plugin
V2 termasuk hook context dan command transform) — tanpa jaringan,
API key, browser, atau model.

Tambahan v0.2.0: autodetect repo root teruji pada fixture induk berisi
satu subrepo (terdeteksi sebagai `ChronosPrem`) dan pada induk berisi
dua repo (error berisi kedua kandidat); naming Go teruji bahwa
PascalCase/camelCase lolos sedangkan snake_case tertandai; dan
performance mengenali `db.Query` di dalam loop Go sebagai risiko N+1.

### Bug yang ketahuan saat pengembangan

Satu hal ketahuan test scope: `git status --porcelain` melipat
direktori untracked menjadi satu entri `src/` sehingga file barunya
tidak terlihat. Diperbaiki dengan `-uall` agar file untracked
terdaftar satu-satu.
