# Netic — Mainnet Launch Runbook (Elysium 99901 + HyperEVM 999)

Panduan operasional lengkap untuk memindahkan **Netic** dari **Elysium Testnet (`99801`)** ke **Production Mainnet (`Elysium 99901` + `Papertrade Contract Set 2 on HyperEVM 999`)**.

---

## 1. Registrasi Builder Papertrade (Wajib Sebelum Mainnet)

Agar setiap posisi profit yang dibuka melalui terminal **Netic** menghasilkan **0.5% PnL Builder Fee** (dibayarkan ke `feeAddress` pada `RegisterSessionKey`):

1. Cek panduan resmi Builder Codes di [https://docs.papertrade.xyz/how/builder-codes/](https://docs.papertrade.xyz/how/builder-codes/) dan ajukan whitelist alamat builder melalui kanal resmi tim Papertrade di [https://papertrade.xyz](https://papertrade.xyz) *(catatan: halaman `papertrade.xyz/builders` yang disebut di docs saat ini masih mengembalikan 404, sehingga pendaftaran builder masih melalui tim Papertrade secara manual)*.
2. Hubungkan/ajukan **Builder Wallet** resmi Netic (`PAPERTRADE_BUILDER_ADDRESS`). Selama menunggu approval, terminal tetap dapat berjalan di Mainnet dengan `feeAddress = address(0)` (0% builder fee).
3. Tunggu **24-hour Timelock** Papertrade (`0xB915Fa41e824D6aA31BB833Ee81220C0F2c8EA0F`) mengaktifkan alamat builder Anda pada `BuilderRegistry` (`0xFdc6550436Dd75Ce8a0B145f935B7D3A64F53248`).
4. Verifikasi status on-chain kapan saja via:
   ```powershell
   npm.cmd run mainnet:preflight
   ```

> **Catatan keamanan:** Jika `feeAddress` belum disetujui di `BuilderRegistry`, Papertrade `SessionKeyManager` akan menolak registrasi session key di Mainnet.

---

## 2. Persiapan Wallet & Konfigurasi `.env`

1. Siapkan minimal **0.1 HYPE** pada `DEPLOYER_PRIVATE_KEY` di **Elysium Mainnet (`99901`)** untuk gas deploy kontrak & operasional solver/keeper.
2. Siapkan alamat kontrak **USDC resmi di Elysium Mainnet (`99901`)** dan isi pada `.env`:
   ```env
   EPB_NETWORK=mainnet
   ELYSIUM_MAINNET_RPC_URL=https://rpc.elysium.kinetiq.xyz
   ELYSIUM_MAINNET_USDC_ADDRESS=0x...REAL_ELYSIUM_MAINNET_USDC...
   PAPERTRADE_BUILDER_ADDRESS=0x...APPROVED_BUILDER_ADDRESS...
   PAPERTRADE_RELAYER_URL=https://api.papertrade.xyz
   PAPERTRADE_RELAYER_API_KEY=... # opsional jika diberikan tim Papertrade
   SOLVER_DRY_RUN=false
   ```
3. Jalankan preflight check sebelum deploy:
   ```powershell
   npm.cmd run mainnet:preflight
   ```

---

## 3. Deploy Kontrak ke Elysium Mainnet (`99901`)

Skrip deploy Mainnet memiliki pengaman keras:
- Menolak deploy `MockUSDC` di Mainnet (wajib alamat USDC live dengan bytecode terverifikasi).
- Memerlukan flag eksplisit `--confirm-mainnet`.

Jalankan:
```powershell
npm.cmd run deploy:mainnet -- --confirm-mainnet
```

Manifest hasil deploy otomatis disimpan di `contracts/deployments/elysium-mainnet-99901.json` dan disinkronkan ke `.env` & `apps/web/.env.local`.

---

## 4. Bootstrap Solver & Keeper Production

1. **Approve Solver** di `ElysiumFastBridge.setSolverApproved(solverAddress, true)`.
2. **Deposit Solver Bond** minimal `1,000 USDC` di `ElysiumFastBridge.depositSolverBond(...)`.
3. **Isi Likuiditas HyperCore** pada wallet solver agar transfer USDC ke `DepositProxy` user selesai dalam ~3–4 detik sebelum `confirmFill` dieksekusi di Elysium.
4. **Verifikasi Keeper** di `ConditionalOrderRegistry.approvedKeepers(keeperAddress) == true`.

---

## 5. Build, Restart & Klaim Builder Fee

1. Build seluruh workspace:
   ```powershell
   npm.cmd run build
   npm.cmd run test
   ```
2. Jalankan solver & web dalam mode Mainnet:
   ```powershell
   node --env-file=.env apps/solver/dist/src/index.js
   ```
3. Cek kesehatan live: `GET http://localhost:8787/api/mainnet/readiness`.
4. Cek & klaim akumulasi Builder Fee (0.5% PnL) di HyperEVM Mainnet (`999`):
   ```powershell
   npm.cmd run builder:claim             # dry-run (cek saldo)
   npm.cmd run builder:claim -- --execute # klaim on-chain ke Exchange balance
   ```
