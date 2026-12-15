# AI COMMAND CENTER — Cloudflare Workers

Fondasi aplikasi multi-agent untuk menerima perintah melalui Telegram/dashboard, menyimpan tugas di D1, memproses antrean melalui Cloudflare Queues, dan menghasilkan draft konten menggunakan AI API yang kompatibel dengan endpoint OpenAI Chat Completions.

## Fitur yang sudah ada dalam paket

- Dashboard web responsif.
- Health endpoint: `/health`.
- Telegram webhook dengan pemeriksaan secret opsional.
- Perintah Telegram: `/start`, `/help`, `/status`, `/new`, `/pending`, `/approve`.
- Penyimpanan tugas dan activity log di D1.
- Antrean proses menggunakan Cloudflare Queues.
- Persetujuan manusia sebelum tugas diproses (default aktif).
- Pembuatan draft konten melalui AI API.
- Notifikasi hasil ke Telegram jika `TELEGRAM_CHAT_ID` disetel.
- R2 binding untuk penyimpanan media pada tahap integrasi media berikutnya.
- Cron heartbeat untuk memastikan scheduled trigger aktif.

## Batas kemampuan versi 1.0

Paket ini adalah fondasi operasional yang dapat di-deploy, bukan klaim bahwa semua platform sosial sudah terhubung. TikTok, YouTube, Instagram, dan affiliate memerlukan aplikasi developer, OAuth/token, izin publishing, serta review/approval dari masing-masing platform. Proses rendering video juga memerlukan layanan rendering atau API media eksternal. Kredensial tidak boleh ditaruh di source code.

## Deploy melalui browser (tanpa PowerShell)

Cara paling praktis adalah mengunggah project ke GitHub melalui browser, lalu menghubungkannya ke Cloudflare Workers Builds.

1. Buat repository GitHub baru, misalnya `ai-command-center`.
2. Upload seluruh isi folder ZIP ini ke repository (bukan folder ZIP-nya).
3. Di Cloudflare Dashboard, buka Workers & Pages → Create application → Workers → Connect to Git.
4. Pilih repository tersebut.
5. Build command: `npm install`
6. Deploy command: `npx wrangler deploy`
7. Root directory: `/` (kosong/default).
8. Simpan dan deploy.

Jika Cloudflare meminta konfigurasi build tambahan, gunakan Node.js compatibility sesuai petunjuk dashboard.

## Buat resource Cloudflare

Buat resource berikut di dashboard:

### D1
- Workers & Pages → D1 SQL Database → Create database.
- Nama: `ai-command-center-db`.
- Buka database → Console → jalankan seluruh isi `schema.sql`.
- Salin Database ID.
- Ganti `REPLACE_WITH_D1_DATABASE_ID` di `wrangler.toml` dengan ID tersebut.

### R2
- R2 Object Storage → Create bucket.
- Nama: `ai-command-center-media`.
- Binding pada Worker harus bernama `MEDIA`.

### Queues
- Workers & Pages → Queues → Create queue.
- Nama queue: `ai-command-center-tasks`.
- Binding producer `TASK_QUEUE` dan consumer queue sudah didefinisikan di `wrangler.toml`.

Setelah mengubah `wrangler.toml`, commit perubahan ke GitHub agar Cloudflare melakukan deployment ulang.

## Secrets dan Variables

Di Worker → Settings → Variables and Secrets, tambahkan:

| Nama | Keterangan |
|---|---|
| `ADMIN_TOKEN` | Token acak panjang untuk mengakses API dashboard |
| `AI_API_KEY` | API key penyedia AI |
| `AI_BASE_URL` | Default `https://api.openai.com/v1` |
| `AI_MODEL` | Model yang tersedia pada akun penyedia AI |
| `TELEGRAM_BOT_TOKEN` | Token bot dari BotFather |
| `TELEGRAM_CHAT_ID` | Chat ID Telegram pemilik |
| `TELEGRAM_WEBHOOK_SECRET` | Secret acak untuk verifikasi webhook |
| `APPROVAL_REQUIRED` | `true` untuk wajib persetujuan |
| `YOUTUBE_CLIENT_ID` | Disiapkan untuk integrasi YouTube |
| `YOUTUBE_CLIENT_SECRET` | Disiapkan untuk integrasi YouTube |
| `YOUTUBE_REFRESH_TOKEN` | Disiapkan untuk integrasi YouTube |
| `TIKTOK_CLIENT_KEY` | Disiapkan untuk integrasi TikTok |
| `TIKTOK_CLIENT_SECRET` | Disiapkan untuk integrasi TikTok |

Jadikan token/API key sebagai **Secret**, bukan variable publik. Jangan pernah membagikan token kepada orang lain atau mengirimkannya ke chat.

## Menghubungkan Telegram

1. Buat bot melalui `@BotFather` atau gunakan bot yang sudah dimiliki.
2. Isi `TELEGRAM_BOT_TOKEN`.
3. Kirim `/start` ke bot dan dapatkan chat ID menggunakan mekanisme resmi Telegram Bot API (`getUpdates`) sebelum webhook dipasang.
4. Isi `TELEGRAM_CHAT_ID`.
5. Pasang webhook dengan request HTTPS ke Telegram Bot API `setWebhook`, memakai URL Worker:
   `https://NAMA-WORKER.SUBDOMAIN.workers.dev/telegram/webhook`
6. Sertakan `secret_token` yang sama dengan `TELEGRAM_WEBHOOK_SECRET`.
7. Pastikan webhook mengarah ke deployment aktif.

Untuk keamanan, batasi chat ID pemilik. Jika bot sudah memiliki webhook aktif, hapus/pindahkan webhook lama sebelum memasang yang baru.

## Menggunakan dashboard

1. Buka URL Worker.
2. Masukkan `ADMIN_TOKEN` pada kolom token.
3. Buat instruksi di kotak prompt.
4. Klik Buat tugas.
5. Secara default status menjadi `pending_approval`.
6. Setujui melalui Telegram `/approve TASK_ID`. Endpoint approval dashboard juga tersedia.

API:
- `GET /health`
- `GET /api/tasks` (Bearer token)
- `GET /api/logs` (Bearer token)
- `POST /api/tasks` dengan JSON `{"prompt":"..."}` (Bearer token)
- `POST /api/tasks/{id}/approve` (Bearer token)

## Keamanan dan biaya

- Gunakan token acak panjang untuk `ADMIN_TOKEN` dan `TELEGRAM_WEBHOOK_SECRET`.
- Jangan aktifkan auto-publishing sebelum OAuth dan hak akses diuji.
- Periksa kuota dan harga Cloudflare serta penyedia AI.
- Jangan mengirim data sensitif atau password ke prompt.
- Gunakan approval gate sebelum publikasi konten.

## Troubleshooting

- `/health` berhasil tetapi dashboard API 401: periksa `ADMIN_TOKEN`.
- Tugas gagal dengan pesan AI_API_KEY: tambahkan secret `AI_API_KEY`.
- Tugas tidak diproses: periksa Queue producer/consumer binding dan log Worker.
- Telegram tidak merespons: periksa token, webhook URL, secret header, serta chat ID.
- D1 error: pastikan `schema.sql` sudah dijalankan dan binding bernama `DB`.
