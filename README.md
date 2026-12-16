# Premify

Toko langganan digital dengan frontend Vite dan backend Supabase.

- [`frontend/`](frontend/) berisi katalog, checkout QRIS, dan panel admin.
- [`supabase/`](supabase/) berisi migrasi PostgreSQL serta Edge Functions untuk pesanan dan cek penggunaan API.

## Pengembangan lokal

1. Salin [`frontend/.env.example`](frontend/.env.example) menjadi `frontend/.env.local`, lalu isi konfigurasi Supabase dan QRIS.
2. Jalankan `npm ci --prefix frontend` dan `npm run dev --prefix frontend` dari root repositori.
3. Ikuti [panduan Supabase](supabase/README.md) untuk menyiapkan database, Edge Functions, dan admin.

Untuk deploy di Vercel, pilih `frontend` sebagai **Root Directory** dan isi variabel environment frontend di pengaturan proyek.
