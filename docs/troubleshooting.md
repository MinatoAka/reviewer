# Troubleshooting Reviewer

## Tool reviewer_* tidak muncul di sesi

Itu perilaku default-nya (tersembunyi sampai mode review aktif).
Penyebab dan jalan keluarnya:

- **Belum ada niat review terdeteksi** — ketik `/review-on`, atau
  minta dengan kata kunci yang jelas ("review perubahan ini",
  "audit kode ini sebelum rilis").
- **Sesi ini sebelumnya dimatikan** dengan `/review-off` — nyalakan
  lagi dengan `/review-on`.
- **Opsi `enabled: false`** di config-mu mematikan plugin total —
  ubah ke `true` (atau hapus opsi itu) lalu `/reload`.
- **Plugin belum termuat** — perubahan config/installasi baru terpakai
  setelah `/reload` atau sesi baru; verifikasi `opencode plugin list`
  memuat `reviewer`.

## Tool reviewer tetap muncul padahal sedang coding biasa

Deteksi niat menganggap kata seperti "cek" + "perubahan/kode" sebagai
sinyal review, dan status aktif menempel per sesi. Matikan dengan
`/review-off` — tool langsung disembunyikan dari request berikutnya,
tanpa menyentuh config apa pun.

## reviewer_scope: "bukan git repository"

Mode default dan `base`/`staged` butuh git. Bila cwd sesi adalah
folder induk yang berisi repo, root repo sekarang **dideteksi
otomatis** (kedalaman ≤2, dilaporkan di field `repo`). Bila isinya
banyak repo, balasannya error berisi daftar kandidat — pilih lewat
input `repo` (nama subdirektorinya) atau `path`. `path` tetap bisa
dipakai untuk meninjau file/direktori tertentu tanpa git.

## Scanner melewatkan file / temuan terasa kurang

- Scope default hanya file yang berubah di working tree. File yang
  tidak berubah tidak dipindai — gunakan `dir` atau `files` eksplisit
  untuk cakupan lebih luas.
- Ekstensi di luar daftar code (mis. `.txt`, `.md`) dilewati scanner
  code/security/performance. File lebih dari 1 MiB juga dilewati.
- Symlink tidak diikuti pemindaian (selaras dengan path-guard).
- Pola scanner adalah heuristik baris/blok; bug logika murni memang
  di luar jangkauan mereka — bagian itu tugas penilaian model atas
  paket scope-nya.

## reviewer_report: "belum ada temuan tersimpan"

Tidak ada file `.reviewer/findings.json` (langkah scanner belum
pernah jalan di proyek ini). Jalankan minimal satu dari
`reviewer_code` / `reviewer_security` / `reviewer_performance` /
`reviewer_style` dulu — tiap scanner menyimpan hasil kategorinya
sendiri dan report menggabungkannya.

## reviewer_style: formatter_run kosong

Berarti proyekmu tidak punya `go.mod` (gofmt/go vet dilewati) dan
tidak ada script `lint` di `package.json`, atau alatnya tidak ada di
PATH. Style tetap memeriksa nama fungsi dan aturan AGENTS.md.
Tambahkan script `lint` di proyekmu bila ingin lapis ini aktif.

## Gate report fail padahal temuannya sepele

Gate `fail` hanya jika ada severity `high`. Bila satu-satunya high
adalah false-positive heuristik (mis. query di dalam loop yang memang
disengaja dan sudah di-batch dengan cara lain), nilai konteksnya
manusiawi: perbaiki kodenya, atau terima risikonya secara sadar —
tapi jangan diamkan tanpa catatan di `.reviewer/findings.json`.
