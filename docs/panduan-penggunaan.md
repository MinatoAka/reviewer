# Panduan Penggunaan Reviewer Tools

Dokumentasi lengkap plugin **reviewer** untuk OpenCode. Ringkasannya ada
di [README.md](../README.md).

## Mode on/off otomatis

Ini ciri khas plugin ini — **tool-nya tidak selalu tampil**:

- Plugin termuat seperti biasa, tetapi hook `context` mencabut semua
  tool `reviewer_*` dari request model selama sesi belum dalam mode
  review. Nol beban token skema saat coding biasa.
- **Otomatis menyala** begitu pesan user terakhir mengandung niat
  review: *review, audit, periksa, teliti, cek kode/perubahan,
  sebelum rilis, pre-release, code review, database/sqlite/migrasi,
  preflight/clone repo, LOC/ukuran kode*. Status aktif menempel per
  sesi (persist di storage plugin), jadi turn lanjutan dalam sesi
  review yang sama tetap dapat tool-nya.
- **Manual**: slash command `/review-on` menyalakan paksa sesi ini,
  `/review-off` mematikannya. Keduanya selalu terdaftar selama plugin
  aktif.
- **Config**: `forceOn: true` membuat tool selalu tampil (mis. di
  config proyek yang memang khusus untuk review), dan `enabled: false`
  mematikan plugin total. Default: `enabled: true`, `forceOn: false`.

Setelah menyalakan (deteksi/command), perubahan berlaku mulai request
berikutnya dalam sesi yang sama. Deteksi keyword bisa luput untuk
phrasing baru — `/review-on` adalah override yang selalu bekerja.

## Tool

Semua scanner menerima `{files?, dir?}`: `files` eksplisit menang;
`dir` memindai direktori itu; tanpa keduanya, scope-nya file berubah
pada working tree (hasil `reviewer_scope` mode worktree). Temuan tiap
kategori tersimpan ke `.reviewer/findings.json` dan digabung
`reviewer_report`. Balasan tool dibatasi 50 temuan (dengan `total`
dan `truncated` bila lebih).

### `reviewer_scope` `{base?, staged?, path?, repo?}`

Menentukan cakupan review:

- default: working tree vs HEAD (`git status -uall` + diff stat),
- `staged: true`: hanya perubahan ter-index,
- `base: <ref>`: `base...HEAD` beserta commit log-nya,
- `path`: satu file/direktori eksplisit (tanpa git),
- `repo`: subdirektori berisi repo git yang dimaksud. Bila cwd sesi
  bukan repo (mis. folder induk berisi banyak proyek), repo
  **dideteksi otomatis**: bila tepat satu repo ditemukan di bawah
  cwd (kedalaman 2) ia dipakai dan dilaporkan di field `repo`;
  bila banyak, balasannya error berisi daftar kandidatnya untuk
  dipilih lewat `repo`/`path`.

Output: daftar file (maks. 500, `truncated` bila lebih), commit
(maks. 50), statistik insertions/deletions, dan `areas` — klasifikasi
risiko per file berdasarkan path/nama: `auth`, `payment`, `database`,
`concurrency`, `network`, `config`, `ui`, `tests`, atau `general`.
Area risiko inilah yang memberi tahu model (dan kamu) bagian mana
yang pantas dibaca paling teliti.

Catatan git-lock: semua operasi git reviewer adalah read-only.
Bila `.git/index.lock` ada (kemungkinan `git add`/`commit` lain
sedang berjalan), reviewer **menunggu sebentar** (maks. 15 detik,
dapat diatur lewat env `REVIEWER_INDEX_LOCK_TIMEOUT_MS`) lalu
prosedur-prosedur git-nya jalan normal; bila lock tidak hilang,
balasannya error berjenis `index_locked` dengan pesan jelas —
bukan hang dan bukan lock yang sengaja ditinggalkan reviewer.

### `reviewer_code` — pola soal kualitas code

Pola deterministik per file (bukan penilaian logika — itu tugas model
yang membaca paket konteksnya):

- `empty_catch` — `catch {}` / catch berbadan kosong.
- `swallowed_promise` — `.catch(() => {})` dan kawanannya.
- `unsafe_cast` — `as any` / `as unknown as`.
- `debug_statement` — `debugger` tertinggal.
- `debug_leftover` — `console.log`/`print` di code non-test.
- `incomplete_marker` — TODO/FIXME/XXX/HACK.
- `suppression` — `eslint-disable`, `nolint`, `@ts-ignore`, dll.

### `reviewer_security` — pola keamanan code biasa

Lebih dalam dari `builder_audit_secrets` (yang khusus secret
ter-hardcode dan tetap domainnya sendiri):

- `sql_injection_risk` — query dibangun dengan konkatenasi/interpolasi.
- `command_injection_risk` — eksekusi shell dari interpolasi.
- `weak_crypto` — MD5/SHA1/DES/RC4/ECB untuk data apa pun.
- `insecure_random` — `Math.random` pada baris bertema token/password/sesi.
- `tls_verify_disabled` — `verify=False`, `rejectUnauthorized: false`,
  `InsecureSkipVerify: true`.
- `cors_wildcard` — Allow-Origin `*`.
- `unsafe_deserialization` — pickle/marshal/yaml.load tak aman/
  ObjectInputStream/unserialize.
- `ssrf_risk` / `path_traversal_risk` — fetch/path-join dari input
  pengguna tanpa allowlist yang terlihat.
- `ssti_risk` — template dirender dari input pengguna
  (`render_template_string`, `Template(input)`, `ERB.new`, handlebars
  compile dari input).
- `xxe_risk` — parser XML dengan entitas eksternal aktif
  (`resolve_entities=True`, DTD diizinkan, `ACCESS_EXTERNAL_DTD=all`).
- `upload_filename_trust` — nama file dari upload
  (`getOriginalFilename`, `upload.filename`, `$_FILES[...]['name']`)
  berpotensi dipakai mentah sebagai path/konten.
- `debug_mode_risk` — mode debug framework production-boundary
  (`app.run(debug=True)`, `DEBUG=True`, `debug: true`).

Ini heuristik baris — berguna sebagai daftar periksa, bukan audit
keamanan formal (SAST sungguhan tetap alat seperti CodeQL/Semgrep).

### `reviewer_performance` — hotspot

- `n_plus_one_risk` — panggilan DB/jaringan (`query`, `fetch`,
  `findMany`, SQL) di dalam badan loop yang terdeteksi.
- `select_star`, `query_without_limit` — SQL tanpa paginasi.
- `blocking_in_loop` / `blocking_sync_call` — `readFileSync`,
  `execSync`, sleep sinkron.
- `nested_loop` — loop di dalam loop.
- `allocation_in_loop` — koleksi baru dialokasikan di badan loop.

Ukuran bundle dan waktu load halaman **bukan** domain sini — itu
`builder_audit_performance`.

### `reviewer_database` — bahaya SQL/migrasi

Heuristik baris atas file `.sql` dan kode (file `.sql` kini ikut
terkumpul scanner):

- `destructive_ddl` / `truncate_table` — DROP/TRUNCATE: pastikan ada
  backup/rollback dan gerbang eksplisit sebelum production.
- `delete_without_where` / `update_without_where` — statement tanpa
  WHERE (jendela 3 baris) menyentuh semua baris.
- `alter_drop` — `ALTER ... DROP` menghapus kolom/tabel permanen.
- `fk_enforcement_off` — `PRAGMA foreign_keys=OFF` mematikan FK.
- `create_table_no_pk` — CREATE TABLE tanpa PRIMARY KEY.

Ini daftar periksa untuk mata manusia, bukan validator migrasi.
Injeksi SQL tetap domain `reviewer_security`, N+1/`SELECT *` tetap
`reviewer_performance`.

### `reviewer_preflight` — saring repo sebelum diadopsi

Gerbang akuisisi: URL git di-clone `--no-checkout --depth 1` (submodule induk tidak direkursif; isi submodule
di-clone terpisah dan ikut discan — lihat poin submodule di bawah) ke direktori karantina tmp, atau arsip lokal
(`.zip`/`.tar`/`.tar.gz`, daftar isinya divalidasi dulu — path
absolut/`..`/symlink di arsip ditolak) diekstrak di karantina yang
sama; direktori lokal discan di tempat. Tidak ada apa pun dari
repo yang dijalankan (tanpa install/build/test). Yang diperiksa:

- Scanner biasa atas file karantina (code/security/performance/database).
- Rantai unduh-eksekusi (`curl|sh`, unduhan PowerShell, certutil/
  bitsadmin), reverse shell, indikator penambang, decode-base64 +
  eksekusi dalam satu file, blob base64 raksasa.
- Konten menyerupai prompt injection dan instruksi exfiltrasi secret
  di docs/komentar, termasuk instruksi propagasi diri (menyalin/
  memfork repo ini lalu menerbitkannya ulang — temuan high) dan
  perintah publish polos di docs/komentar (medium); keberadaan
  `AGENTS.md`/`CLAUDE.md`/`.cursorrules`
  dilaporkan (file itu akan dimuat otomatis oleh sesi yang bekerja
  di repo tsb).
- Symlink yang menunjuk keluar pohon repo, URL submodule lokal/
  berflag, `build.rs`, lifecycle script `package.json` yang
  menjangkau jaringan.
- Isi submodule (clone manual depth 1, URL allowlist https/http/git
  atau path lokal superproject lokal, path tujuan wajib di dalam
  pohon repo; maks 10, kedalaman 1): file discan dengan temuan
  berprefix path submodule. Submodule bertingkat, URL ssh/skema
  lain, path kabur, dan kegagalan clone menjadi temuan + tercatat
  di `limitations`; `scanSubmodules: false` mematikannya. Payload
  ter-obfuscasi (base64, escape hex/unicode, string-concat)
  didekode lalu dicocokkan pola eksekusi kuatnya
  (`obfuscated_payload`); tanpa pola kuat hanya indikator sedang.
- Workflow GitHub: action tak-terpin SHA, `pull_request_target` +
  checkout, interpolasi event ke `run:`, `permissions: write-all`.

Verdict: `blocked` bila ada temuan high, `warn` bila hanya medium,
`clean` bila tidak. Karantina dihapus setelah scan kecuali
`keepQuarantine: true`. Checkout karantina yang kosong padahal
tree HEAD berisi diperlakukan sebagai error — verdict tidak
pernah bersih dari scan kosong.

**Kontrak**:
- *requires*: tepat satu dari `url`/`path`; `ref` mengikuti sintaks
  nama ref git yang aman.
- *ensures*: tidak ada kode repo yang dieksekusi; karantina dihapus
  kecuali `keepQuarantine`; verdict mengikuti severity tertinggi.

**Asumsi & lubang yang diketahui**:
- Dipercaya: biner `git`/`tar`/`unzip` di PATH, filesystem lokal,
  dan host yang menjalankannya. Isi repo *tidak* dipercaya.
- Pola adalah heuristik daftar-periksa, bukan bukti: obfuskasi di
  luar pola yang dikenal bisa lolos; `clean` berarti "tidak ada pola
  dikenal yang kena", bukan "terbukti aman".
- Checkout karantina menulis file apa adanya (termasuk symlink);
  symlink tidak diikuti saat scan, dan bila `keepQuarantine`
  dipakai, tidak mengikutinya adalah tanggung jawab pemanggil.
- File di luar daftar ekstensi yang discan, file >256KB, dan file
  setelah 2.500 pertama tidak diperiksa isinya.

**Manifest & skor (v0.12.0)**: preflight juga memeriksa manifest
paket (nama/versi tidak valid, field license dan README hilang, path
yang dideklarasikan `main`/`exports` tidak ada, file `.env` terbawa,
workflow tanpa `permissions` eksplisit) — hanya bila ada
`package.json` di root. Hasil menyertakan
`scores.quality_score/quality_grade` (deduction-based dari findings:
high 25, medium 10, low 3) yang sengaja terpisah dari
`scores.trust_score/provenance` (asal sumber: lokal home/tmp atau URL
remote + pinned ref).

### `reviewer_inventory` — inventaris & drift plugin terpasang

Snapshot direktori plugin/paket menjadi inventaris:
path, ukuran, dan sha256 per file sumber (`node_modules`/`.git`/
`dist` dilewati, symlink tidak diikuti) plus digest keseluruhan.
Simpan hasilnya sebagai baseline JSON, lalu panggil lagi dengan
`baselinePath` untuk melihat drift — file added/removed/changed
sejak baseline — misalnya untuk mengawasi plugin yang sudah terpasang
dari perubahan tak terduga antar-sesi.

### `reviewer_loc` — statistik baris per bahasa

Hitung files/lines/code/comments/blanks per bahasa untuk proyek
atau subdirektori (`path`), sadar `.gitignore` (repo git memakai
`git ls-files --exclude-standard`) dan melewatkan file biner.
Bila biner `tokei` tersedia di PATH, hasilnya dipakai (termasuk
akuntansi bahasa tertanam); tanpa itu, penghitung native
heuristik per keluarga bahasa dipakai — cukup untuk ukuran dan
komposisi, bukan angka absolut. `files: true` menyertakan daftar
file terbesar menurut jumlah baris.

### `reviewer_schema_audit` — beban skema plugin

Mengukur skema tool semua plugin terpasang (dari `opencode.json` +
direktori plugins auto-discovered) sebagai JSON nama+deskripsi+input:
total per plugin, tool terberat, dan — bila plugin mengekspor set
core-nya (mis. `BUILDER_CORE_TOOLS`) — porsi yang selalu tampil vs
ter-gate. Setup plugin dijalankan melawan stub context di direktori
temp; tidak ada tool yang dieksekusi. Pakai untuk menemukan kandidat
gating berikutnya dengan angka, bukan tebakan. Opsi: `configPath`,
`pluginsDir`, `top`.

### `reviewer_log_summary` — ringkasan opencode.log

Meringkas log server OpenCode (default
`~/.local/share/opencode/log/opencode.log`, maksimal 8 MB terakhir):
kegagalan muat plugin per target+penyebab, URL HTTP error (>=400)
terbanyak, hitungan `loading plugin` per id, dan run terbaru. Tiap kelompok kegagalan juga membawa
`failed_loads_total` (total semua kejadian sebelum potongan `top`)
serta `in_latest_run`/`last_run` agar kegagalan historis dibedakan
dari yang sedang berjalan. Opsi:
`path` (harus file `.log` di home/tmpdir), `top`.

### `reviewer_style`

Tiga lapis, semuanya memanfaatkan alat yang sudah dipakai proyekmu:

1. **Formatter/linter proyek dijalankan apa adanya**: `gofmt -l .`
   dan `go vet ./...` bila ada `go.mod`; di atas vet, `golangci-lint
   run ./...` bila ada `.golangci.*` di root, atau `staticcheck
   ./...` bila ada `staticcheck.conf`/binernya di PATH, serta
   `ast-grep scan` bila ada `sgconfig.yml`/`sgconfig.yaml` (aturan
   struktural proyek sendiri, output JSON stream di-parse menjadi
   temuan); script `lint` dari `package.json` (npm/pnpm/yarn/bun
   sesuai lockfile)
   bila ada. Outputnya diparse menjadi temuan terstruktur — tidak
   ada linter baru yang ditanam plugin.
2. **Aturan AGENTS.md diekstrak** dari root proyek (baris-baris
   bertema naming/format/konvensi/error/komentar) dan dikembalikan
   sebagai `rules` — bahan penilaian model, bukan aturan yang
   dikarang plugin.
3. **Konsistensi nama fungsi**: diekstrak per bahasa (JS/TS, Python,
   Go, Rust), dikelompokkan gayanya (snake/camel/Pascal), dan yang
   menyimpang dari gaya dominan ≥70% pada bahasanya ditandai
   `naming_inconsistent`. Nama ber-tanda `-` selalu ditandai.
   Khusus Go, PascalCase (exported) dan camelCase (unexported)
   sama-sama idiomatis sehingga tidak saling bertentangan — yang
   ditandai hanya snake_case.

### `reviewer_record` `{findings, repo?}` → `{ok, added, resolved, total}`

Mencatat temuan manual/semantik (bug logika, edge case — hal yang
memang tidak bisa dideteksi pola statis) ke store yang sama dengan
scanner, supaya `reviewer_report` ikut menggerbangkannya. Setiap
temuan wajib `{file (relatif), line ≥1, severity high|medium|low,
type slug, message}`; satu item tidak valid menolak seluruh batch.
Duplikat persis (file:line:type:message) diabaikan
(`added` hanya menghitung yang benar-benar baru).

Temuan manual bisa **ditutup** setelah dicek ulang: kirim ulang
temuan yang sama persis dengan field ekstra `resolvedReason`
(alasan satu kalimat, 3–200 char). Penutupan pertama dihitung di
field `resolved`, pengiriman ulang setelahnya idempoten. Temuan
tertutup keluar dari gate `reviewer_report` tetapi tetap tampil
di `resolvedFindings` bersama alasannya.

### `reviewer_variants` `{a, b, allowAOnly?, allowBOnly?}`

Membandingkan dua direktori proyek — pola pakainya varian OSS vs
premium dari produk yang sama. Menginventarisasi file, nama fungsi
per file (JS/TS, Python, Go, Rust), dan require `go.mod` dari kedua
sisi, lalu melaporkan yang hanya ada di satu sisi
(`only_in_a`/`only_in_b`: files, functions, goRequires) plus jumlah
yang bersama. `allowAOnly`/`allowBOnly` adalah daftar prefix/path/
nama yang memang boleh hanya ada di sisi itu (mis. fitur premium)
dan dikeluarkan dari laporan — sisanya adalah divergensi yang
layak ditinjau: fitur hilang di tengah jalan atau bocor ke varian
yang salah.

### `reviewer_outline` `{path}` → `{ok, path, lines, declarations}`

Outline ringkas satu file — deklarasi beserta tanda tangan dan
rentang barisnya — sebagai pengganti membaca file ratusan baris ke
konteks. Go diparse penuh: `func` dan method (termasuk receiver dan
generics `[T any]`), `type struct/interface`, dan alias type, lengkap
dengan baris akhir bloknya. Python via indentasi; JS/TS dkk. via pola
deklarasi umum. Output dibatasi 200 deklarasi (`truncated` bila lebih). Tiap deklarasi
berbentuk `{kind, name, signature, line, end_line}` — nomor barisnya ada
di `line`/`end_line` (bukan `start`/`end`).

### `reviewer_refs` `{symbol, path?, includeTests?}` → `{ok, symbol, scope, files_scanned, occurrences}`

Semua definisi dan pemakaian satu simbol dalam cakupan file/direktori
(default: seluruh proyek), termasuk file test kecuali
`includeTests: false`. Tiap kemunculan diklasifikasi
`definition`/`reference`/`test`/`import` dan digabung menurut
file:baris. Pencarian sadar selector Go — `pkg.Symbol` maupun
`x.Method()` ikut terhitung, dan nama sederhana dipakai untuk
mencocokkan definisi di outline, jadi tidak ada lagi grep pecahan
nama yang meleset.

### `reviewer_report` `{}`

Menggabungkan temuan tersimpan dari semua kategori (scanner +
temuan manual `reviewer_record`) menjadi satu
laporan: `gate` adalah `fail` bila ada satu pun severity `high`
**terbuka**, selain itu `pass`; `counts` (high/medium/low/total
terbuka, plus `resolved`) dan daftar temuan terbuka terurut
severity lalu file:line (maks. 100). Temuan manual yang ditutup
lewat `resolvedReason` tampil terpisah di `resolvedFindings`
beserta alasannya. Field `verdict` merangkum keadaan terbuka:
`risk_level`, `merge_recommendation`
(`changes_required`/`needs_review`/`no_concerns_found`), dan
`security_concerns` (`"No"` eksplisit bila scan security tersimpan
dan bersih). Belum ada temuan
tersimpan sama sekali → `ok:false` + penjelasan menjalankan scanner
dulu. Hasil report inilah yang layak dibaca sebelum
`deployer_check_release`.

### `reviewer_doctor` — pemeriksaan kesehatan ekosistem

Read-only. Ceknya: beban skema plugin terpasang (termasuk versi paket
dan porsi always-on builder), kegagalan muat plugin pada run aktif
(historis = warn dengan total persis), ukuran log, struktur
`opencode.json`, spesifikasi skill, selftest scanner (fixture
tertanam wajib tertangkap, fixture bersih wajib lolos), dan
konsistensi versi paket vs tag remote terbaru tiap plugin
(ketidaksesuaian = warn dengan saran rilis/tag; tag tak terbaca =
warn, bukan fail).

## Workflow yang disarankan

1. Minta review dengan kata kunci (atau `/review-on`) — tool muncul.
2. `reviewer_scope` — putuskan base/path-nya; baca `areas`-nya.
3. Jalankan `reviewer_code`, `reviewer_security`,
   `reviewer_performance`, `reviewer_style` pada scope yang sama.
4. Model membaca file-file berisiko (packet-nya dari scope) dan
   menilai logika/edge case-nya — bagian yang memang tidak bisa
   dilakukan regex; catat temuannya lewat `reviewer_record` supaya
   ikut ke gerbang report.
5. `reviewer_report` — gerbangnya: `fail` berarti bereskan dulu
   severity high sebelum lanjut ke deployer.
6. `/review-off` bila sesi lanjut ke coding biasa.

## Batas dengan plugin lain (anti-redundan)

Empat plugin ini sengaja dipisah per domain; pasangan yang namanya
mirip memang berbeda fungsi:

| Pasangan mirip | Bedanya |
|---|---|
| `reviewer_performance` vs `builder_audit_performance` | Reviewer: hotspot **code** (N+1, blocking call, nested loop). Builder: ukuran **bundle** output build + waktu load preview. |
| `reviewer_security` vs `builder_audit_secrets` | Reviewer: pola injeksi/kripto/TLS/CSRF-shape di code biasa. Builder: secret ter-hardcode (issue tanpa nilai). |
| `reviewer_security` vs `builder_audit_web_security` | Reviewer: keamanan code umum per file berubah. Builder: pola web spesifik (eval/innerHTML/http/CSP) statis + preview lokal. |
| `reviewer_code` vs `builder_get_errors` | Reviewer: bau statis pada **perubahan code**. Builder: error build/runtime/syntax **yang sedang terjadi** dari log & probe. |
| `reviewer_scope` vs `builder_list_files` | Reviewer: scope diff + area risiko. Builder: daftar isi direktori biasa. |
| `reviewer_report` vs `deployer_check_release` | Reviewer: gerbang dari **temuan review**. Deployer: kesiapan **repo** (git bersih, versi, tag, remote). |
| `deployer_smoke` vs audit DOM builder | Deployer: URL **yang sudah ter-deploy**. Builder: preview lokal (layout/kontras/aksesibilitas/CSP pada route). |
| `writer_fact_check` vs `reviewer_code` | Writer: klaim **prosa** vs bank sumber. Reviewer: kualitas **code** pada diff. |

OTF bukan tool melainkan hook kompresi output shell — ia melengkapi
semua plugin di atas dengan memampatkan log `shell` mentah sebelum
masuk konteks, dan tidak menggantikan satu pun fungsi di tabel ini.

## Konfigurasi

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    { "package": "/home/kamu/reviewer", "options": { "enabled": true, "forceOn": false } }
  ]
}
```

| Opsi | Default | Keterangan |
|---|---|---|
| `enabled` | `true` | `false` = plugin tidak mendaftar apa pun (master switch) |
| `forceOn` | `false` | `true` = tool selalu tampil tanpa deteksi niat (pastikan di config proyek review khusus) |

Atau pakai installer (folder plugins global terdeteksi otomatis):

```bash
curl -fsSL https://raw.githubusercontent.com/MinatoAka/reviewer/main/install.sh | sh
```

Folder `.reviewer/` berisi temuan tersimpan — tambahkan ke
`.gitignore` proyekmu bila tidak mau ikut ter-commit.
