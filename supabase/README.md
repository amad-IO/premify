# Backend Premify

Gunakan proyek Supabase untuk database, Auth admin, dan Edge Function `orders`. Frontend Vite tetap di Vercel dengan Root Directory `frontend`.

1. Dari root repositori, jalankan `supabase login`, `supabase link --project-ref PROJECT_REF`, lalu `supabase db push`. Migrasi membuat katalog, tabel pesanan, dan alokasi nominal unik.
2. Buat akun di **Authentication → Users** lewat dashboard Supabase. Salin UUID akun admin. Checkout pembeli tetap tanpa akun.
3. Atur secret `PREMIFY_ADMIN_IDS` berisi UUID admin (pisahkan dengan koma bila lebih dari satu). Atur `PREMIFY_ORIGINS` berisi domain frontend tanpa garis miring akhir, misalnya `https://premify.vercel.app,http://127.0.0.1:4173`. Gunakan `supabase secrets set PREMIFY_ADMIN_IDS=... PREMIFY_ORIGINS=...` atau dashboard.
4. Jalankan `supabase functions deploy orders` dan `supabase functions deploy api-usage`. Aksi admin memverifikasi sesi Auth dan daftar UUID di fungsi, sedangkan checkout, lacak pesanan, dan cek penggunaan API tersedia untuk tamu.
5. Atur `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, dan `VITE_QRIS_MERCHANT_PAYLOAD` sesuai [contoh](../frontend/.env.example) di Vercel, lalu build ulang. Untuk lokal, gunakan `frontend/.env.local`. Isi variabel QRIS dengan payload QRIS statis merchant. Payload tersebut tersedia di build frontend untuk menampilkan kode pembayaran. Gunakan publishable key di frontend dan simpan kunci service role di Supabase.

Pembeli mendapat UUID untuk melacak pesanan. Halaman status menampilkan barang, nominal, status, dan QR, sementara email dan WhatsApp hanya tersedia untuk admin. Data checkout demo lama tetap berada di browser dan tidak diimpor.

## Cek API Key

Buka `/#cek-api-key`. Fungsi `api-usage` memakai `PREMIFY_ORIGINS` yang sama dan meneruskan key pembeli ke endpoint AISubs `/v1/usage` untuk satu pemeriksaan. Fungsi ini memakai key dari formulir tanpa menyimpannya di database atau konfigurasi Supabase.

## Konfirmasi pembayaran

Buka `/#*H`, masuk, lalu cocokan pesanan dengan transaksi pada aplikasi merchant **Digital Store**. Ketik nominal yang benar-benar masuk dan referensi transaksi dari aplikasi merchant. Konfirmasi menyimpan nominal terkait, waktu, dan identitas admin. Satu referensi transaksi hanya dapat dipakai pada satu pesanan.

PostgreSQL mencegah total bayar ganda pada pesanan berstatus menunggu. Setiap pesanan menunggu tetap memegang nominalnya sampai statusnya ditangani. Generator frontend merender QR merchant yang sudah ada dari nominal hasil backend. QRIS ini memakai pemeriksaan manual, dan transaksi nyata perlu diuji dengan aplikasi pembayaran sebelum dibuka ke pelanggan.

## Login admin dengan authenticator

Simpan satu UUID akun Supabase Auth yang memiliki email dan kata sandi di secret `PREMIFY_ADMIN_IDS`. Email tersebut dipakai di backend. Admin memasukkan kata sandi dan kode 6 digit di `/#*H`.

Untuk aktivasi pertama, buat kode acak minimal 32 karakter dan simpan sementara sebagai secret `PREMIFY_ADMIN_MFA_SETUP_CODE` di Supabase. Buka **Siapkan authenticator pertama kali**, lalu isi kata sandi dan kode setup. Pindai QR yang tampil dengan aplikasi authenticator, masukkan kode 6 digit, dan pastikan panel bisa dibuka. Setelah berhasil, hapus secret setup dari dashboard. Edge Function memeriksa UUID admin dan tingkat autentikasi AAL2 untuk akses panel.

## Foto produk

Di panel admin, buka **Produk** lalu **Tambah produk** atau **Edit**. Pilih foto hingga 20 MB. Browser membuat pratinjau WebP dan membatasi hasil hingga 1 MB. Gambar animasi atau gambar multihalaman menghasilkan satu foto. Simpan produk untuk mengunggah hasil ke bucket publik `product-images`. Foto yang diganti atau dihapus tidak lagi dipakai di katalog. Upload dan perubahan foto melewati Edge Function dengan akun admin AAL2.

## Pemeriksaan bukti dengan AI

Terapkan migrasi terbaru dan deploy ulang fungsi `orders`. Atur `PREMIFY_RECEIPT_AI_KEY` sebagai secret Supabase dengan API key milik toko. Untuk key AISubs, atur juga `PREMIFY_RECEIPT_PROVIDER=aisubs`; jika tidak diisi, fungsi memakai OpenAI. Untuk pengujian lokal, simpan konfigurasi di `supabase/.env.local` yang dipakai oleh `supabase functions serve --env-file supabase/.env.local`. Opsional, ubah `PREMIFY_RECEIPT_MODEL` ke model yang mendukung gambar dan Structured Outputs.

Pembeli mengunggah tangkapan layar JPG, PNG, atau WebP hingga 4 MB. Unggahan dari tab checkout menggunakan token sesi. Jika tab tidak memiliki token pesanan, pembeli memasukkan email pesanan. Bukti tersimpan di bucket privat. AI membaca nominal, nama toko, referensi dan status yang tertulis. Kecocokan hanya membantu peninjauan. Admin tetap harus mencocokkan transaksi masuk yang sukses di GoPay Merchant sebelum mengubah status pesanan menjadi Dibayar.
