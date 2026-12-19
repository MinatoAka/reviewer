# Arsitektur Plugin Reviewer

## Peta modul

```
src/
  index.ts    Registrasi plugin, 15 tool reviewer_*, hook context
              (auto on/off), slash command /review-on & /review-off
  review.ts   Scope git + klasifikasi risiko, scanner statis
              (code/security/performance/database), style (formatter + AGENTS.md
              + naming), runCapture untuk git/linter
  store.ts    Penyimpanan temuan .reviewer/findings.json per kategori
  schema-audit.ts Audit beban skema tool plugin (setup vs stub context)
  preflight.ts  Akuisisi karantina (clone/arisp tanpa eksekusi) + verdict
  loc.ts        Statistik LOC per bahasa (tokei bila ada, native fallback)
  log-summary.ts  Parser opencode.log: failed load, HTTP error, muat plugin
test/
  reviewer.test.ts  Pure logic + wiring + hook auto on/off + git fixture
```

Plugin memakai API server V2 dari `@opencode/plugin`
(`Plugin.define`, `ctx.tool.transform`, `ctx.command.transform`,
`ctx.session.hook`, `ctx.location`). Root proyek diambil dari
`ctx.location.project.canonical`, fallback `ctx.location.directory`,
lalu `process.cwd()`. Tool didaftarkan di namespace `reviewer`
sehingga nama efektifnya `reviewer_scope`, `reviewer_code`, dst.
(di Code Mode: `tools.reviewer.*`).

## Mekanisme auto on/off

Ini bagian yang membuat reviewer berbeda dari plugin lain:

- Setup selalu mendaftarkan tool, command, dan hook `context`
  (kecuali `enabled: false`).
- Pada setiap request agent loop, hook `context` memeriksa:
  1. `forceOn` dari opsi — bila true, tool selalu lolos.
  2. Status aktif sesi di memori plugin, dilanjutkan dari
     `storage` plugin (kunci `active:<sessionID>`) agar bertahan
     antar-request.
  3. Deteksi niat pada teks user terakhir
     (`detectReviewIntent`: review/audit/periksa/teliti/
     pre-release/sebelum rilis/cek kode/perubahan, dst.).
     Hasil positif disimpan sebagai aktif per sesi (sticky).
- Bila tidak aktif, hook menghapus semua kunci `reviewer_*` dari
  `event.tools` — yang tidak ada di snapshot request tidak
  dikirimkan sebagai skema ke model (nol beban token).
- Slash command `/review-on` / `/review-off` menulis status yang
  sama lewat storage lalu mengirim prompt penanda sesi lewat
  `ctx.session.prompt`, sehingga request berikutnya langsung
  mengikuti status baru.

Ekstraksi teks pesan user dibuat defensif terhadap berbagai bentuk
pesan hook (konten string, array part `{type:"text"}`, field `parts`).

## Scanner statis

Keempat scanner bekerja di atas daftar file yang dikumpulkan
`collectCodeFiles` (dari input `files` eksplisit, `dir`, atau scope
perubahan working tree) dan memakai pencocokan pola per baris/blok
dengan nomor baris dari indeks baris file:

- `scanCode` — pola global (catch kosong multiline, promise ditelan,
  cast paksa, debugger, marker, supresi) + `console.log`/`print`
  per baris di file non-test.
- `scanSecurity` — pola per baris per bahasa dengan pengecualian
  kontekstual (mis. `Math.random` hanya pada baris bertema sensitif).
  Secrets ter-hardcode **sengaja tidak** diduplikasi di sini — itu
  domain `builder_audit_secrets`.
- `scanPerformance` — pola per baris (SELECT, blocking sync) plus
  pemindaian badan loop (pencarian kata kunci loop lalu pencocokan
  kurung kurawal dengan pelacakan quote) untuk N+1, alokasi,
  nested loop, dan blocking di loop.
- `scanNaming` + `runFormatters` — ekstraksi nama fungsi per bahasa
  dan konsistensi gaya dominan; formatter/linter dijalankan apa
  adanya dari proyek (`gofmt`, `go vet`, script `lint`) sebagai argv
  tanpa shell, outputnya diparse ke temuan. Aturan AGENTS.md
  diekstrak sebagai teks panduan, bukan ditegakkan secara mekanis.

Semua scanner mengembalikan Finding terstruktur
`{file, line, severity, type, message}`; index.ts menyimpannya per
kategori ke `.reviewer/findings.json` dan `reviewer_report`
menggabungkannya dengan gerbang: `fail` bila ada severity `high`.

Scope git sekarang mengautodetect root repo
(`detectRepoRoot`): repo yang membungkus cwd sesi dipakai apa adanya;
bila cwd hanya folder induk, subdirektori berkedalaman ≤2 yang berisi
`.git` dipindai — tepat satu kandidat dipakai otomatis (dilaporkan di
field `repo`, dan pengumpulan file + formatter berjalan di root repo
itu), banyak kandidat menghasilkan error berisi daftarnya. Pemindaian
naming khusus Go memperlakukan PascalCase exported dan camelCase
unexported sebagai sama-sama idiomatis; yang ditandai hanya
snake_case.

Temuan manual masuk lewat `reviewer_record` ke kategori `manual`
di store yang sama (validasi batch penuh dulu, dedupe persis),
sehingga model yang menilai logika/edge-case bisa ikut digerbangkan
report tanpa berpura-pura regex yang menemukan itu. Perbandingan
varian (`compareVariants`) menginventarisasi file/fungsi/require
Go dari dua direktori dan melaporkan selisihnya dikurangi
allowlist per sisi — murni pembacaan filesystem, tanpa git.

## Keputusan desain

- **Terpisah dari builder, default tersembunyi.** Builder sudah
  menanggung 23 tool; reviewer yang selalu tampil akan menggemukkan
  skema setiap sesi coding. Auto on/off berbasis niat memberi
  keduanya: nol biaya saat tidak dipakai, muncul tepat saat review
  dimulai.
- **Scope berbasis diff, bukan seluruh repo.** Review pre-release
  yang berguna menilai *perubahan*, bukan mengulang audit seluruh
  pohon proyek. Default scope adalah working tree; base-ref dan
  staged didukung eksplisit.
- **Tidak pura-pura mengerti logika.** Bug logika/edge case adalah
  penilaian model atas paket konteks (diff + area risiko +
  checklist implisit dari scope). Tool hanya menyiapkan paket itu
  dan mencatat temuan deterministik — tidak ada klaim "AI menemukan
  bug" dari regex.
- **Tanpa dependensi runtime** selain `@opencode/plugin`. Git dan
  formatter proyek adalah alat eksternal yang dipanggil apa adanya.

## Batasan yang disadari

- Deteksi niat berbasis kata kunci bisa luput untuk phrasing baru
  (`/review-on` adalah jalan keluarnya) dan bisa false-positive pada
  kata "cek" biasa — keduanya per sesi dan bisa dimatikan
  `/review-off`.
- Pola statis adalah heuristik baris/blok: false-positive mungkin
  (mis. query di dalam loop yang memang disengaja), dan bug logika
  murni tidak akan tertangkap scanner mana pun di sini.
- Pencocokan kurung untuk deteksi loop mengabaikan kurung di dalam
  komentar/string secara sederhana (pelacakan quote dasar), bukan
  parser bahasa penuh.
- `reviewer_style` hanya menjalankan formatter yang memang
  terkonfigurasi di proyek; proyek tanpa konfigurasi linter hanya
  dapat pemeriksaan naming + aturan AGENTS.md.

## Kontrak urutan hook antar-plugin

Plugin-plugin di ekosistem ini tidak berkomunikasi langsung (tidak ada
RPC/event bus antar-plugin). Integrasinya lewat urutan hook OpenCode
yang harus dipertahankan:

1. **Memory** (`session.hook("context")`) — pertama: prune ringkasan
   compaction → auto-recall (suntik `event.system`) → gating tool
   `memory_*` → ukur budget (dengan cache sidik jari per sesi).
2. **Reviewer, deployer, builder, writer** (`session.hook("context")`) —
   deteksi niat dari teks user terakhir, lalu hapus tool berawalnya
   sendiri dari `event.tools`. Prefix (`reviewer_`, `deployer_`,
   `builder_`, `writer_`) saling disjoint, jadi urutan di antara
   keempatnya bebas. Writer hanya terdaftar bila `enabled: true`;
   `forceOn: true` membuat tool-nya selalu tampil.
3. **OTF** (`tool.hook("execute.after")`) — terakhir: kompresi output
   tool sesudah semua plugin lain selesai membaca hasil mentah. Builder
   juga membaca output shell mentah di `execute.after` untuk
   `builder_get_errors`; mode safe OTF mempertahankan baris error, jadi
   pembacaan itu tetap bekerja meski OTF berjalan duluan.

Helper `extractLatestUserText`/`collectText` adalah satu-satunya kode
yang disalin antar-plugin (memory, reviewer, deployer, builder, writer)
sebagai `src/context-text.ts` yang identik dan di-hash oleh test tiap
repo — ubah hanya lewat kelima repo sekaligus.

Mengubah urutan di atas memerlukan pembaruan kontrak ini di keenam repo
(otf, memory, reviewer, deployer, builder, writer).
