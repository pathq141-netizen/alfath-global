# Alfath Global — Hasil Audit Awal Repository

Tanggal audit: 29 Desember 2026
Sumber: `alfath-global-main (1).zip` yang diunggah pengguna.

## Kesimpulan

Arsip yang diterima adalah **starter/fondasi**, bukan implementasi full-stack sesuai master prompt. Arsip berisi 19 entri (10 file project utama dan direktori), dengan frontend React satu file utama, backend Express satu file utama, dan satu SQL schema sederhana. README project sendiri menyebut login/chat persisten/upload/WebRTC/SFU/moderasi/admin API masih perlu implementasi.

## Temuan penting

1. **Skema SQL tidak cocok dengan database existing yang dijelaskan di master prompt.** `server/db/schema.sql` mendefinisikan ulang model yang berbeda: `users.display_name` wajib di tabel `users`, tabel pesan memakai `conversation_key`, tabel status bernama `user_statuses`, dan log bernama `audit_logs`. Sementara aplikasi/backend menggunakan `user_profiles`, `conversations`, `conversation_members`, `messages.conversation_id`, `messages.message_type`, `messages.deleted_at`, `statuses`, serta `admin_logs`. Jangan jalankan schema.sql ini pada database produksi.
2. **Backend belum kompatibel secara konsisten dengan schema.sql yang disertakan.** Kode backend melakukan query ke `users.status`, `sessions`, `user_profiles`, `conversations`, `conversation_members`, `messages.conversation_id`, `messages.deleted_at`, dan kolom lain yang tidak didefinisikan oleh schema.sql.
3. **Autentikasi baru sebagian tersedia.** Ada register/login/me/logout dengan bcrypt dan token acak yang hash-nya disimpan di `sessions`, tetapi beberapa detail skema bergantung pada database existing yang belum dapat diverifikasi. Pemeriksaan banned memakai `status`, sedangkan master prompt juga mensyaratkan tabel `bans` dan larangan pendaftaran ulang berdasar identitas yang dibanned; belum ada implementasinya.
4. **Private chat masih REST saja.** Endpoint baca/kirim pesan ada, tetapi Socket.IO belum diinisialisasi meskipun dependensi tersedia. Event real-time, read receipts, attachment, dan upload belum ada.
5. **Fitur grup, room, status, announcements, dan admin belum diimplementasikan sebagai API.** Pada UI, halaman terkait hanya placeholder. Tombol buat grup, buat room, tambah status belum terhubung ke aksi backend.
6. **Panggilan belum ada.** UI menampilkan pesan “Fitur panggilan belum aktif”; tidak ada WebRTC, signaling, LiveKit SDK, atau endpoint token LiveKit.
7. **Profil belum fungsional.** Pengaturan profil ditampilkan sebagai daftar statis; endpoint update profil, username, password, tema belum tersedia.
8. **Keamanan/deployment perlu penyesuaian.** CORS hanya menerima satu origin, SSL PostgreSQL dipatok `false`, belum ada upload validation, Socket.IO auth, graceful handling untuk koneksi aktif, atau endpoint admin. Jangan menganggap konfigurasi ini siap produksi.

## Pengujian yang dapat dibuktikan

- `npm run build` **belum dapat dijalankan** karena dependency `vite` tidak tersedia.
- Percobaan `npm install --no-audit --no-fund` tidak selesai dalam batas waktu lingkungan eksekusi; tidak ada hasil build yang valid.
- Backend belum dijalankan karena dependency belum berhasil dipasang dan tidak tersedia kredensial database/layanan eksternal.
- Register/login, health endpoint, database, Socket.IO, LiveKit, upload, dan authorization belum dapat diuji.

## Data/akses yang dibutuhkan untuk integrasi penuh

- Akses repository GitHub atau arsip lengkap terbaru jika ada perubahan di luar ZIP ini.
- DDL aktual (hasil `pg_dump --schema-only`) untuk 18 tabel existing, tanpa data pengguna dan tanpa kredensial.
- Konfirmasi kolom/constraint aktual pada `users`, `sessions`, `conversations`, `conversation_members`, `messages`, `groups`, `rooms`, `statuses`, `announcements`, `bans`, dan `admin_logs`.
- Environment secrets hanya melalui panel deployment (jangan kirim secret melalui chat): `DATABASE_URL`, konfigurasi LiveKit, dan origin frontend.

## Aturan keselamatan database

Tidak ada tabel yang dihapus, tidak ada data yang diubah, dan tidak ada migrasi yang dijalankan. `server/db/schema.sql` yang disertakan harus diperlakukan sebagai artefak starter yang tidak aman untuk dijalankan pada database existing sampai direkonsiliasi dengan DDL aktual.
