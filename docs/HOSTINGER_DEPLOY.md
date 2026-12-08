# Panduan Deploy Netic di Hostinger (`hostinger.com/id`)

Netic terdiri dari **Frontend Web Terminal (`apps/web`)** dan **Backend 100ms Solver/Keeper (`services/engine-rs` Rust / `apps/solver` Node.js)**.

---

## Paket Hostinger yang Direkomendasikan

| Paket Hostinger | Cocok Untuk | Catatan |
|---|---|---|
| **KVM VPS (KVM 1 / KVM 2)** *(Rekomendasi Utama)* | **Full-Stack Netic** (Frontend + Rust `engine-rs` + Auto-HTTPS SSL) | Pilih template OS **Ubuntu 24.04 with Docker** di hPanel. Total RAM dipakai hanya ~40–60 MB. |
| **Web Hosting / Cloud Hosting (hPanel)** | **Frontend Statis (`apps/web/dist`) saja** | Tidak bisa menjalankan daemon Rust/Node 24/7. Tetap butuh VPS untuk backend solver/keeper. |

---

## Opsi 1 (Rekomendasi): Deploy Full-Stack di Hostinger KVM VPS (5 Menit)

### 1. Siapkan VPS & Domain di hPanel Hostinger
1. Beli/buka paket **KVM VPS** (minimal **KVM 1 — 4 GB RAM** sudah sangat lega).
2. Di hPanel → **OS & Panel → Operating System**, pilih template **Ubuntu 24.04 with Docker** (Docker & Docker Compose otomatis terpasang).
3. Di menu **DNS / Domain** Hostinger, buat **A Record** mengarah ke IP VPS Anda:
   - Type: `A` · Name: `app` (atau `@`) · Points to: `<IP_VPS_HOSTINGER>` · TTL: `300`
4. Di hPanel → **Security / Firewall**, pastikan port **`22` (SSH)**, **`80` (HTTP)**, dan **`443` (HTTPS)** terbuka.

### 2. Clone Repo Netic & Isi `.env`
Login via SSH ke VPS (`ssh root@<IP_VPS_HOSTINGER>`):

```bash
git clone https://github.com/nexgl0/Netic.git /opt/netic
cd /opt/netic

# Salin template production Hostinger menjadi .env
cp deploy/hostinger/.env.hostinger.example .env
nano .env
```

Isi minimal 4 baris wajib di `.env`:
- `NETIC_DOMAIN=domainanda.com` *(atau `:80` jika ingin tes lewat IP dulu tanpa domain)*
- `ALLOWED_ORIGINS=https://domainanda.com`
- `SOLVER_API_AUTH_TOKEN=<buat token acak 32+ karakter>`
- `SOLVER_PRIVATE_KEY=0x...` *(private key wallet solver Anda — JANGAN dibagikan!)*

### 3. Jalankan Seluruh Stack (Auto-HTTPS + Web + Rust Alloy Engine)

```bash
cd /opt/netic/deploy/hostinger
docker compose --env-file ../../.env up -d --build
```

Cek log & status kesehatan:
```bash
docker compose ps
docker logs -f netic-engine-rs
curl https://domainanda.com/api/health
```

> **Selesai!** Caddy otomatis menerbitkan sertifikat **HTTPS SSL Let's Encrypt gratis**, melayani UI **Netic** di `https://domainanda.com`, dan mem-proxy `/api/*` + `/api/stream` langsung ke **Rust `engine-rs`** tanpa masalah CORS!

*(Opsional: jika ingin memakai Node.js solver dengan panel `/api/mainnet/readiness`, ubah `BACKEND_UPSTREAM=solver-node:8787` di `.env` lalu jalankan `docker compose --env-file ../../.env --profile node up -d --build`.)*

### 4. Cara Update Cepat Saat Ada Bugfix Baru di GitHub
Karena repo lokal Anda sudah terhubung auto-sync ke `https://github.com/nexgl0/Netic`, setiap ada perbaikan di laptop Anda, cukup jalankan di VPS:

```bash
cd /opt/netic
git pull origin main
cd deploy/hostinger
docker compose --env-file ../../.env up -d --build
```

---

## Opsi 2: Upload Frontend Saja ke Hostinger Shared Web Hosting (hPanel)

Jika Anda hanya ingin menghosting UI **Netic** di Shared Hosting Hostinger:
1. Di laptop Anda, jalankan build produksi:
   ```powershell
   npm.cmd run build -w @epb/sdk
   npm.cmd run build -w @epb/web
   ```
2. Buka **hPanel → File Manager → `public_html/`**.
3. Upload seluruh isi folder `apps/web/dist/` (termasuk file `.htaccess` yang otomatis ter-copy untuk SPA routing + redirect HTTPS + header keamanan).
4. Set `VITE_SOLVER_API_URL=https://api.domainanda.com` sebelum `npm.cmd run build -w @epb/web` jika backend solver di-host terpisah.
