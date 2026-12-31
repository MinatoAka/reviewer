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
ℹ tests 91
ℹ suites 18
ℹ pass 91
ℹ fail 0
ℹ duration_ms 81944.761114
```

(Angka commit pertama adalah 39 test/4 suite; jejak per versi di
bawah bagian ini mencatat bagaimana suite tumbuh ke angka terkini.)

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

## Jejak per versi

### v0.8.0–v0.11.0 (ringkas, detail di commit)

- v0.8.0 (`ec3a6cd`): golangci-lint/staticcheck kondisional di
  `reviewer_style`; v0.9.x: `reviewer_preflight` + deteksi propagasi;
  v0.10.0 (`413a25f`): ast-grep kondisional; v0.11.0 (`3df463d`):
  `reviewer_loc` hibrida tokei/native. Suite pada v0.11.0: 57 test.

### v0.12.0 — manifest scanner, trust scores, inventory drift, perbaikan loc/tokei (2026-12-20)

- **Manifest scanner** di preflight: `manifest_name_invalid`,
  `manifest_version_invalid`, `manifest_path_missing` (path
  `main`/`exports`/dll yang dideklarasikan tidak ada), `missing_license`,
  `missing_readme`, `env_file_present`, `action_permissions_unset`.
  Hanya berlaku bila ada `package.json` di root.
- **Trust scores dua dimensi**: `quality_score/grade` deduction-based
  dari counts (high 25, medium 10, low 3, cap 100), terpisah dari
  `trust_score/provenance` yang murni dari asal sumber (lokal di
  home/tmp, URL remote + pinned ref). Test memverifikasi skor konsisten
  persis dengan counts dan paket bersih bernilai 100/A.
- **`reviewer_inventory`** (tool ke-16): snapshot sha256 per file
  sumber (node_modules dilewati) + diff baseline
  added/removed/changed teruji pada fixture yang diubah setelah
  baseline diambil; direktori di luar proyek ditolak.
- **Perbaikan loc jalur tokei**: file biner ber-ekstensi kode kini
  dilewati seperti jalur native (sebelumnya ikut terhitung bila biner
  tokei terpasang), dan `lines` diturunkan dari code+comments+blanks
  (sebelumnya selalu 0). Kegagalan ini direproduksi persis pada commit
  `e4becb5` di worktree bersih — murni pre-existing, bukan regresi v0.12.0.

Hasil suite penuh v0.12.0 (mesin pengembangan): tests 59, suites 15,
pass 59, fail 0; typecheck bersih.

### v0.13.0 — cache file bersama + walker skip kanonis (2026-12-22)

- `collectCodeFiles` kini memakai cache konten per path absolut
  dengan sidik (mtimeMs, size): panggilan berurutan dalam satu sesi
  review (code → security → performance → style) tidak membaca ulang
  file yang sama. Cache self-invalidating (edit file selalu terbaca
  ulang — teruji dengan utimes eksplisit), dibatasi 500 entri /
  8 MB dengan eviction LRU.
- Daftar direktori skip direkonsiliasi jadi satu himpunan kanonis
  `SKIP_DIRS` di `review.ts` (node_modules, .git, dist, build,
  coverage, .next, .nuxt, .cache, vendor), dipakai bersama oleh
  inventory, loc, dan preflight — tidak ada lagi drift antar-modul.
  Handler `.github` tetap masuk scan pada jalur yang memerlukannya.

Hasil suite penuh v0.13.0 (mesin pengembangan): tests 60, suites 15,
pass 60, fail 0; typecheck bersih.

### v0.14.0 — reviewer_doctor (2026-12-22)

- Tool baru `reviewer_doctor` (tool ke-17): pemeriksaan kesehatan
  ekosistem read-only — beban skema plugin terpasang, kegagalan muat
  plugin di log server, dan ukuran opencode.log — masing-masing
  berstatus pass/warn/fail dengan perintah perbaikan konkret bila
  bukan pass. Menumpang `auditSchemas` dan `summarizeLogPath` yang
  sudah ada; tidak ada panggilan jaringan baru.
- Intent doctor/diagnosis/health-check ditambahkan ke
  `detectReviewIntent`; tool terdaftar di daftar wiring (17 tool).

Hasil suite penuh v0.14.0 (mesin pengembangan): tests 61, suites 15,
pass 61, fail 0 (duration_ms 66979.524974); typecheck bersih.

### v0.15.0 — config-check di doctor: JSONC toleran, struktur config, skill (2026-12-23)

Adopsi konsep dari OpenCode Config Manager (OCCM), diselaraskan ke
ekosistem ini (modul baru `src/config-check.ts`, tanpa dependensi
baru; kode OCCM sendiri tidak dipakai — repo itu tanpa lisensi):

- **Pembaca JSONC toleran** (`parseJsoncText`): strip komentar +
  trailing comma dengan state-machine string-aware. Dipakai
  `discoverPluginDirs` (sebelumnya `JSON.parse` ketat yang diam-diam
  kehilangan daftar plugin config bila config berisi komentar) dan
  cek doctor baru.
- **Cek `config_structure`**: `$schema`, tipe/bentuk provider
  (`npm` kosong, `baseURL` kosong, paket di luar `@ai-sdk/*` hanya
  warning), entri `plugins`, nama key MCP terlarang (`@ / \ :`
  spasi — kelas bug yang pernah membuat OpenCode gagal start) dan
  field MCP non-standar. Sengaja konservatif: provider OAuth/env
  tanpa `apiKey` **tidak** ditandai (beda dari OCCM).
- **Cek `skills`**: discovery SKILL.md di lokasi standar
  (`~/.config/opencode/skills`, `<proyek>/.opencode/skills`) +
  validasi frontmatter `name`/`description`.

Test baru: parser JSONC (string berisi `//` utuh), validator
(kasus terlarang kena, config OAuth-valid bersih), skill fixtures,
dan keberadaan dua cek baru di doctor. Verifikasi live smoke:
config mesin ini lolos validator tanpa isu, skill terdeteksi 2
tanpa masalah frontmatter.

Hasil suite penuh v0.15.0 (mesin pengembangan): tests 65, suites 16,
pass 65, fail 0 (duration_ms 74135.012576); typecheck bersih.

### v0.16.0 — deteksi malware/Metasploit/stealer di security + preflight (2026-12-24)

Latar: modus scam freelance "technical test" — korban diminta
menjalankan project asing; wrapper di dalamnya menyalin dirinya
ke direktori sistem, menghapus jejak postinstall dari manifest,
lalu hidup persisten detached tak terlihat, sambil mencuri
SSH key/API key. Kasus acuan: screenshot Threads
(NFTMarketplace_terrastra/scripts/wrapper.js, fungsi
`deployToSystemDir`).

- **Daftar pola kanonis baru di `scanSecurity`** (mengalir ke
  preflight yang menggabungkan scanner ini): tooling Metasploit
  (msfvenom/msfconsole/meterpreter), path payload reverse/bind,
  konfigurasi handler (set PAYLOAD/LHOST/…), modul exploit,
  reverse-shell socket (`os.dup2`), spawn shell interaktif,
  pencurian kredensial (mimikatz/LSASS), persistence
  (Run key/schtasks/crontab/systemd/LaunchAgent), perintah
  terenkode PowerShell, akses + eksfiltrasi credential store
  (SSH key/AWS/auth.json), tempel payload ke binary, hapus
  history, timestomp, self-delete, self-copy `__filename`,
  hapus postinstall dari manifest, spawn detached.
  Baris definisi pola scanner sendiri dikecualikan agar tidak
  menandai dirinya (test mengunci pengecualian ini).
- **Korelasi file-level preflight** untuk rantai yang barisnya
  terpisah: credential-store + kanal unggah (`credential_exfiltration`),
  unduh payload + bersih-bersih (`payload_cleanup`), socket +
  spawn shell (`reverse_shell_socket` multi-baris), dan salin-diri
  + spawn detached/ignore/windowsHide (`self_deploy_wrapper`) —
  yang terakhir persis pola screenshot kasus acuan.
- Test baru: unit scanSecurity (12 tipe tertangkap, file bersih
  nol temuan, definisi pola tidak tertandai), preflight wrapper
  stealer, preflight wrapper self-deploy — ketiganya verdict
  `blocked` pada fixture.

Hasil suite penuh v0.16.0 (mesin pengembangan): tests 68, suites 16,
pass 68, fail 0 (duration_ms 68146.901015); typecheck bersih.
Batasan jujur: ini deteksi pola heuristik atas indikator yang
diketahui, bukan pemindai antivirus — payload baru hasil
obfuskasi berat tetap bisa lolos pola per-baris dan hanya
terlihat lewat korelasi file.

### v0.17.0 — validasi skill mengikuti spesifikasi OpenCode V2 (2026-12-25)

Terinspirasi validator skill-creator (adaptasi Anthropic,
Apache-2.0; aturan diimplementasikan ulang, kode tidak disalin).
Cek `skills` di doctor naik kelas dari “name/description ada” ke
spesifikasi runtime:

- Nama: hanya `[a-z0-9-]`, tanpa hyphen di ujung atau ganda, maks
  64 karakter.
- Deskripsi: maks 1024 karakter, tanpa `<`/`>`.
- `compatibility` maks 500; key frontmatter di luar daftar yang
  diizinkan dilaporkan; nilai `disable-model-invocation` dan
  `metadata.opencode/autoinvoke` harus boolean-like yang dikenal
  runtime (nilai lain diabaikan diam-diam oleh OpenCode).
- Nilai tak-terquote yang mengandung `: ` atau diakhiri `:` =
  YAML tidak valid yang membuat runtime membuang skill —
  terdeteksi dengan hint mengutip nilai.

Smoke live: validator baru atas skill terpasang mesin ini
memberikan found=2, issues=[] — tanpa false-positive.
Suite: tests 69, pass 69, fail 0 (duration_ms 74975.638045);
typecheck bersih.

### v0.17.1 — pemicu intent reviewer lebih fleksibel (2026-12-25)

- `detectReviewIntent` kini mengenali pola repo eksternal yang
  sebelumnya luput: “cek/lihat repo/link/tautan/project ini”,
  kata kerja cek/periksa/lihat diikuti URL dalam 80 karakter,
  dan URL repo GitHub polos (`github.com/<owner>/<repo>`).
  Inilah tepatnya frasa yang dipakai pemilik untuk meminta
  pengecekan repo ("coba cek ini <url>") — sebelumnya tools
  reviewer tidak menyala dan pengecekan berjalan lewat clone
  langsung tanpa karantina.
- Sengaja **tanpa whitelist pemilik** di kode: tools ini dibagikan
  publik, dan jalan pintas berbasis akun di pemindai keamanan
  adalah preseden buruk. Pengecualian repo akun pemilik hanya
  hidup sebagai aturan workflow pribadi di memory pemilik,
  bukan di kode yang terbit.

Hasil suite penuh v0.17.1 (mesin pengembangan): tests 69, suites 16,
pass 69, fail 0 (duration_ms 67853.971432); typecheck bersih.

## v0.17.2 — doctor hanya fail untuk kegagalan muat di run aktif

- `plugin_log` kini di-scope ke run terakhir yang tercatat di log:
  kegagalan historis dari run lama turun menjadi `warn`, hanya
  kegagalan di run aktif yang `fail`. Sebelumnya satu kegagalan lama
  membuat doctor fail permanen sampai log terpotong. Bila log sama
  sekali tak punya penanda run, semua kegagalan dianggap run aktif
  (fail-closed).
- Parser log mencatat run asal tiap kegagalan (`in_latest_run`,
  `last_run`), dan regex `cause` kini tahan kutip-escape (`\"`)
  sehingga nama file penyebab build error tidak terpotong lagi —
  sebelumnya regex berhenti di kutip-escape pertama.
- Pesan beban skema doctor membaca field `plugin` dari schema-audit;
  sebelumnya membaca `id`/`name` yang tidak pernah ada, sehingga
  selalu tertulis “terberat ?”.
- Test baru: fixture dua run membuktikan pemisahan historis vs run
  aktif dan cause berkutip-escape terbaca utuh; assertion terberat
  ditambahkan ke test doctor yang ada.

Hasil suite penuh v0.17.2 (mesin pengembangan): tests 70, suites 16,
pass 70, fail 0 (duration_ms 74831.793826); typecheck bersih.

## v0.17.3 — total kegagalan historis di doctor akurat

- Parser log kini mengembalikan `failed_loads_total`: total semua
  kejadian failed-load sebelum pemotongan top-N. Pesan warn historis
  doctor memakainya langsung — sebelumnya doctor menjumlah baris
  hasil slice (top 5) sehingga totalnya kurang dari isi log
  sebenarnya (29x dari total 31x pada log mesin pengembangan).
- Doctor meminta top=50 (maksimum parser) baca log, agar deteksi
  kegagalan di run aktif juga tak bisa lolos dari pemotongan
  bila grupnya banyak.
- Test baru: fixture 7 grup dengan top=5 membuktikan slice 5 baris
  tetapi total tetap 8 kejadian.

Hasil suite penuh v0.17.3 (mesin pengembangan): tests 71, suites 16,
pass 71, fail 0 (duration_ms 97212.285796); typecheck bersih.

## v0.18.0 — isi submodule ikut ter-scan + dekode anti-obfuscation + limitations eksplisit

- Poin 2 (submodule): isi submodule kini di-clone manual terpisah
  di dalam karantina (depth 1, `--no-recurse-submodules`, URL
  allowlist https/http/git atau path lokal untuk superproject
  lokal, path tujuan wajib di dalam pohon repo) lalu file-file-nya
  discan dengan temuan berprefix path submodule. Submodule
  bertingkat, URL ssh/skema lain, dan kegagalan clone menjadi
  temuan + entri `limitations`, bukan diam-diam lolos. Dapat
  dimatikan dengan `scanSubmodules:false`.
- Poin 3 (obfuscation): lapisan normalisasi baru `scanObfuscation`
  mendekode token base64, escape hex/unicode, dan literal hasil
  string-concatenation, lalu mencocokkan pola eksekusi kuat pada
  teks hasil normalisasi — hanya melapor bila pola itu tidak ada
  di teks asli (`obfuscated_payload`, high), plus indikator sedang
  bila hasil dekode mengalir ke eval/exec. Base64 jinak tanpa pola
  berbahaya tidak ditandai.
- Transparansi batas scan: hasil preflight kini membawa
  `limitations` (scan terpotong, submodule tak ter-scan + alasannya,
  token dekode terpotong) dan `files_scanned` mencakup file
  submodule yang ikut discan.

Hasil suite penuh v0.18.0 (mesin pengembangan): tests 73, suites 16,
pass 73, fail 0 (duration_ms 128097.646201); typecheck bersih.

## v0.19.0 — pola deteksi dini pintu masuk server-side (SSTI/XXE/upload/debug)

- `reviewer_security` kini juga menandai: `ssti_risk` (template dirender
  dari input), `xxe_risk` (parser XML dengan entitas eksternal aktif),
  `upload_filename_trust` (nama file upload mentah), dan
  `debug_mode_risk` (mode debug framework bernilai true) — kelas-kelas
  yang paling sering dieksploitasi framework serangan AI otonom saat
  ini. Setiap temuan membawa saran perbaikan di pesannya; tidak ada
  perbaikan yang diterapkan otomatis.
- Test baru: fixture keempat pola terdeteksi, file bersih
  (render_template statis) tidak tertandai.

Hasil suite penuh v0.19.0 (mesin pengembangan): tests 74, suites 16,
pass 74, fail 0 (duration_ms 64830.204298); typecheck bersih.

## v0.20.0 — doctor scanner_selftest: fixture tertanam wajib tertangkap

- `reviewer_doctor` kini mencakup cek `scanner_selftest`: tiga pola
  tertanam (deserialisasi tak aman, SQLi konkatenasi,
  unduh-eksekusi) harus tertangkap scanner asli dan fixture bersih
  harus lolos — bukti detektor hidup, bukan skema mati. Kegagalan
  membawa daftar pola yang hilang + saran pemulihan; tidak ada
  perbaikan yang diterapkan otomatis.
- Assertion selftest ditambahkan ke test doctor yang ada (jumlah
  test tetap 74).

Hasil suite penuh v0.20.0 (mesin pengembangan): tests 74, suites 16,
pass 74, fail 0 (duration_ms 67919.829714); typecheck bersih.

## v0.21.0 — doctor: konsistensi versi paket/tag + versi di schema audit

- Schema audit kini melaporkan `version` paket tiap plugin terpasang
  (dari package.json di dir plugin) di samping hitungan tool-nya.
- `reviewer_doctor` mendapat cek `version_consistency`: versi paket
  dibandingkan terhadap tag remote terbaru (`git ls-remote --tags`)
  per plugin — ketidaksesuaian = warn dengan saran rilis/tag, tag tak
  terbaca = warn (bukan fail), sinkron = pass. Tidak ada perbaikan
  yang diterapkan otomatis.
- Test yang ada diperluas: versi fixture terpropagasi di schema audit,
  dan doctor melaporkan cek konsistensi tanpa fail (jumlah test
  tetap 74).

Hasil suite penuh v0.21.0 (mesin pengembangan): tests 74, suites 16,
pass 74, fail 0 (duration_ms 80528.57273); typecheck bersih.

## v0.22.0 — lifecycle temuan resolved + verdict report (adopsi pola open-pr-agent)

- Temuan manual kini bisa ditutup lewat `reviewer_record
  resolvedReason`: penutupan pertama dihitung (`resolved`),
  idempoten sesudahnya; temuan tertutup keluar dari gate tetapi
  tetap terdaftar di `resolvedFindings` dengan alasannya.
- `reviewer_report` menyertakan `verdict` terstruktur yang
  diturunkan deterministik dari temuan terbuka: `risk_level`,
  `merge_recommendation`
  (changes_required|needs_review|no_concerns_found),
  `security_concerns` ("No" eksplisit bila scan security tersimpan
  dan bersih; "tidak ada scan security tersimpan" bila belum ada).
- Field effort/relevant-tests dari kontrak sumber tidak diadopsi:
  report tidak punya sumber data jujur untuk keduanya.
- Test baru: penutupan resolvedReason (transisi gate + idempotensi
  + alasan tercatat) dan asersi verdict pada report.

Suite: tests 75, suites 16, pass 75, fail 0 (duration_ms 10549.343374
dari log CI run 52086067759); typecheck bersih (CI).

## v0.22.1 — check context_budget (REV-DOC-008) di doctor

- Validator baru `validateContextBudget` untuk `compaction`
  (auto boolean, buffer persen 0–100, keep.tokens bulat positif)
  dan `tool_output` (max_lines/max_bytes bulat positif); ikut
  diperiksa `validateOpencodeConfig` (REV-DOC-004) dan sebagai
  check doctor tersendiri `context_budget` REV-DOC-008.
- Tipe salah = error/fail; nilai ekstrem (keep.tokens > 1jt,
  max_lines > 20000, max_bytes > 1MB) = warning. Config live
  wajar (buffer "20%", keep 8000, 500 baris/12288 byte) lolos.
- Test baru: `validateContextBudget` (wajar lolos, 5 tipe salah
  error, ekstrem warning, tanpa section = default bersih) +
  kehadiran `context_budget` di checks doctor.

Suite: tests 76, suites 16, pass 76, fail 0 (duration_ms 12195.520587
dari log CI run 52435746016); typecheck bersih (CI). Live:
doctor ok:true, 8 check pass termasuk REV-DOC-008 context_budget.

## v0.22.2 — check memory_health (REV-DOC-009) di doctor

- Check doctor baru `memory_health` (REV-DOC-009) dari helper murni
  `checkMemoryHealth` (`src/memory-check.ts`, pola `validateSkills`):
  bank proyek (`<root>/.agent-memory/`) + bank global
  (`$XDG_CONFIG_HOME/opencode/memory`, fallback
  `~/.config/opencode/memory`) dibaca read-only. Temuan: konten
  duplikat persis lintas key (hash SHA-256 trim+lowercase, sama
  dengan plugin memory, menghormati `content_hash` tersimpan), key
  ganda berkonten berbeda (kontradiktif), baris korup di
  `memories.jsonl`, dan `handoff.json` tanpa bagian wajib
  (`goal`/`done`/`decisions`/`next`). Ketiadaan handoff di tengah
  sesi adalah keadaan normal dan tidak ditandai. Semua temuan =
  warn dengan fix ke plugin memory (`memory_record` /
  `memory_handoff` / `memory_prune`); tidak ada jalur fail khusus,
  konsisten dengan check lain yang hanya fail atas kegagalan
  pemeriksaan itu sendiri. Tanpa bank terdeteksi = pass.
- Smoke data nyata: bank global mesin ini 56 entri, 0 korup, 0 isu.
- Test baru (7 unit `checkMemoryHealth`: bersih, duplikat lintas
  key ternormalisasi, key kontradiktif, baris korup, handoff tak
  lengkap, handoff korup, tanpa bank) + kehadiran `memory_health`
  REV-DOC-009 di checks doctor.

Suite: tests 83, suites 17, pass 83, fail 0 (duration_ms
117340.794747 lokal, log suite penuh); typecheck bersih.

## v0.23.0 — doctor REV-DOC-010 audit disiplin sesi + REV-DOC-011 coverage AGENTS.md

- Check baru `session_discipline` (REV-DOC-010) dari helper
  `src/session-audit.ts`: agregasi read-only `opencode.db` (subprocess
  python3 sqlite `mode=ro`, pola otf/memory yang sama) atas 20 sesi
  terakhir, jendela 50 tool call/sesi. Pola yang ditandai (agregat
  per kategori): baca file via shell >=3x/sesi, suite penuh lokal
  (`go test ./...`/`npm|pnpm|yarn|bun test`/`pytest`/`cargo test`
  polos, bentuk terarah dikecualikan), rantai shell >50% dari >=10
  shell call. Db/python tidak tersedia = warn eksplisit, bukan pass
  palsu. Smoke data nyata mesin ini: sesi-sesi lama tertangkap pada
  kategori rantai; jendela baru sesi workspace bersih dari
  baca-via-shell/suite.
- Check baru `agents_coverage` (REV-DOC-011): root sesi + proyek
  anak/saudara bermarker stack (go.mod/Cargo.toml/package.json/
  pyproject.toml, maks 40) wajib punya AGENTS.md lokal — proyek
  tanpa mapping tugas→tool ditandai warn (fix: tanam via
  `builder_agents_scaffold` + `/AGENTS.md` di .gitignore).
  Smoke workspace nyata: 16 proyek terperiksa, 7 belum punya.
- Test baru (4): ambang `sessionDisciplineIssues` (bersih/di bawah
  ambang/3 kategori), integrasi `auditSessions` atas db fixture
  python (agregat baca/suite/rantai/builder persis), db hilang =
  error eksplisit, `checkAgentsCoverage` fixture; + asersi
  kehadiran REV-DOC-010/011 di checks doctor.

Suite: tests 87, suites 18, pass 87, fail 0 (duration_ms
116715.521987 lokal, log suite penuh); typecheck bersih.

## v0.23.1 — transparansi fallback tokei pada reviewer_loc

- Bila biner tokei tersedia tetapi gagal (spawn, timeout 180 dtk,
  output terpotong batas 4 juta char, atau JSON tidak terparse),
  hasil `reviewer_loc` kini menyertakan `tokei_error` yang
  menjelaskan penyebabnya sambil tetap jatuh ke penghitung native
  dengan hitungan yang benar — penurunan akurasi tidak lagi diam.
  Deskripsi tool diperbarui menyebutkannya.
- Test baru (1): tokei palsu mengeluarkan sampah → source native +
  `tokei_error` cocok pola + hitungan native Go tetap benar.

Suite: tests 88, suites 18, pass 88, fail 0 (duration_ms
84939.352623 lokal, log suite penuh); typecheck bersih.

## v0.23.2 — REV-DOC-010 kecualikan suite detached ke file log

- Audit disiplin sesi tidak lagi menghitung suite penuh yang
  di-redirect ke file `.log` sebagai pelanggaran: itu pola resmi
  aturan global (suite penuh lokal hanya untuk angka
  `docs/hasil-test.md`, detached ke file log). Suite tanpa
  redirect log tetap ditandai seperti sebelumnya.
- Test fixture diperbarui: part `npm test > /tmp/opencode/suite.log`
  tidak menaikkan hitungan suite; suite tanpa redirect tetap
  terhitung.

Suite: tests 88, suites 18, pass 88, fail 0 (duration_ms
73833.74419 lokal, log suite penuh); typecheck bersih.

## v0.23.3 — dukungan V pada reviewer_loc (remap .v Coq→V)

- Ekstensi `.v` bertabrakan dengan Coq di tokei: proyek V selalu
  dilaporkan sebagai bahasa yang salah bila tokei terpasang.
  `parseTokeiJson` kini mengklasifikasi ulang file `.v` dari
  bucket Coq berbasis isi (token V `module/fn/mut/:=/import` vs
  vernakular Coq `Theorem/Proof/Qed/…`), menghitung ulang file
  terklasifikasi-V secara native, dan memindahkannya ke bucket V
  (bucket Coq yang kosong dibuang). Jalur native juga mengenal
  `.v` → V dengan komentar `//` dan `/* */`.
- Test baru (1): file `main.v` campuran kode+komentar blok
  terdeteksi sebagai V dengan hitungan benar di kedua jalur
  (tokei terpasang maupun native).

Suite: tests 89, suites 18, pass 89, fail 0 (duration_ms
70271.562942 lokal, log suite penuh); typecheck bersih.

## v0.23.4 — collector .V + os.execute risk + CODE_EXTS update (2026-12-31)

- `CODE_EXTS` kini memuat `.v` sehingga scanner code/security menemukan file V
  dan melaporkan `incomplete_marker` / `command_injection_risk` untuk repo V.
- Polisi baru `os.execute` di `SECURITY_LINE_PATTERNS` mendeteksi perintah shell
  dibangun dari interpolasi V (`os.execute(...)`) sebagai command_injection_risk.
- Tes tambahan: `collectCodeFiles menyertakan file .v dan scanCode menemukannya`
  — verifikasi scanner mendeteksi file V dan risiko injeksi command.
- Suite: tests 90, suites 18, pass 90, fail 0 (duration_ms
76999.976169 lokal, log suite penuh); typecheck bersih.

## v0.23.5 — generate docs/tools.md dari skema terdaftar

- `scripts/generate-docs.mjs` (pola builder/otf/deployer): memuat
  plugin dengan ctx mock harness test, merender 17 tool ke
  `docs/tools.md` (hasil generate dikomit).
- `npm run docs:gen` meregenerasi; `npm run docs:check` gagal bila
  drift. CI menjalankan `docs:check` sebelum suite, dan tes penjaga
  baru menjalankan mode `--check` yang sama di suite.
- Test baru (1): `docs/tools.md tidak drift dari skema terdaftar`.
- Suite: tests 91, suites 18, pass 91, fail 0 (duration_ms
81944.761114 lokal, log suite penuh); typecheck bersih.
