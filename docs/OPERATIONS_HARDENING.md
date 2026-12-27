# GTA PBX — Operations, Security & Hardening Report (Phase 9)

**Verified Date:** 2026-12-28  
**Environment:** Isolated Windows 11 + Docker Desktop (`linux/amd64`) Local Lab (Live FreePBX VPS untouched)

---

## 1. Security Verification Matrix

All controls below were verified by automated integration tests (`npm run test:phase9`) and unit tests (`tests/unit/phase9-ops-hardening.test.mts`):

| Defense Category | Enforcement Mechanism | Verified Result |
| --- | --- | --- |
| Authentication | Server-side opaque session tokens (SHA-256 hashed in PostgreSQL), `HttpOnly` `SameSite=Lax` cookie | Unauthenticated `/api/v1/{operations,backups,metrics,...}` rejected with `401` |
| Authorization / RBAC / IDOR | Server-side 4-role RBAC (`ADMIN`/`MANAGER`/`AGENT`/`AUDITOR`) + mailbox/extension ownership checks | `AGENT` denied `/operations` & `/backups` (`403`); `AUDITOR` denied all write mutations (`403`) |
| CSRF | Same-origin `Origin`/`Host` verification on all state-changing API mutations | Forged `Origin: https://attacker.example.com` blocked with `403 CSRF_ERROR` |
| XSS & Clickjacking | Strict allowlist Zod schemas + `Content-Security-Policy`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff` | `<script>alert(1)</script>` rejected (`400`); security headers confirmed on responses |
| SSRF | Strict hostname/IP validation (`^[A-Za-z0-9.-]{1,128}$`) with zero server-side outbound HTTP fetches from user URLs | `http://169.254.169.254/latest/meta-data` rejected (`400`) |
| SQL / Dialplan / Command Injection | Parameterized Prisma queries, `execFile` fixed-arg invocation (zero shell interpolation), `${FILTER(0-9,...)}` in MixMonitor, regex allowlist on Asterisk identifiers | `${SHELL(id)}; rm -rf /` rejected (`400`) |
| Media Path Traversal | Opaque `storageId` / `storageKey` DB lookup + canonical `path.resolve` root prefix enforcement | `..%2f..%2f.env` blocked (`400`/`404`) |
| Secret Leakage | Encrypted secrets (`AES-256-GCM`), masked responses, audit redaction | Verified zero leakage of `ENCRYPTION_KEY`, `AUTH_SECRET`, `AMI_SECRET`, `PBX_AGENT_TOKEN`, or SIP secrets across APIs & Prometheus metrics |
| Brute-Force Throttling | Sliding-window login rate limiter per IP + email | Burst of invalid logins triggered `429 RATE_LIMITED` |
| Toll-Fraud Guardrails | Per-extension permission contexts (`INTERNAL_ONLY` default), global `GROUP_COUNT(company_outbound)` cap, `blockInternationalDefault=true`, hourly outbound velocity alert | Configurable & enforced in Asterisk dialplan + `/operations` alerts |

---

## 2. Dependency Vulnerability Audit (`npm audit --omit=dev`)

- **Critical production vulnerabilities:** **0**
- **Runtime production dependency advisories** (`next`, `react`, `fastify`, `pg`, `sip.js`, `zod`, `recharts`, `@prisma/client`): **0**
- **Remaining non-critical findings:** 4 transitive `high` advisories (`deepmerge-ts`, `effect`) inside the build-time `prisma` CLI (`@prisma/config`), not bundled into the Next.js or `pbx-agent` runtime code. Tracked for Prisma major upgrade review during Phase 10 staging.

---

## 3. Encrypted Backup & Clean-Environment Restore Proof

- **Archive Format:** Gzipped JSON bundle containing PostgreSQL `pg_dump --clean --if-exists --no-owner --no-privileges` + all `asterisk-generated`, `asterisk-sounds`, `asterisk-voicemail`, and `asterisk-monitor` files with per-file SHA-256 hashes, wrapped in an authenticated **AES-256-GCM** envelope (`GTABKP01` header + 12B IV + 16B GCM auth tag).
- **Verified Backup:** `bkp_20261227T204616Z_76ebe0d7` (`81,564` bytes, `AES-256-GCM`, tamper resistance unit-tested).
- **Verified Clean Restore (`npm run ops:restore-verify`):**
  - Restored decrypted SQL into a brand-new clean database (`gta_pbx_restore_verify`) without touching `gta_pbx_dev`.
  - Exact table row match confirmed: `companies=1`, `users=3`, `extensions=2`, `calls=25`, `voicemails=1`.
  - Extracted and verified **281/281** media & config files against their recorded SHA-256 checksums in an isolated temp directory, then cleanly removed the temporary verification database and directory.

---

## 4. Measured Local Load Test Capacity & Resource Usage

Executed strictly against the isolated local lab (`npm run ops:load-test`, `20` concurrent authenticated workers × `10` requests = `200` requests across `/api/v1/overview`, `/api/v1/calls`, `/api/v1/operations`, `/api/v1/reports/calls`):

| Metric | Measured Value |
| --- | --- |
| Total Requests / Concurrency | `200` requests @ `20` concurrent workers |
| HTTP Error Rate | `0` errors (`0.0%`) |
| Sustained Throughput | `124.8 req/s` |
| Latency — p50 / p95 / p99 / max | `131.4 ms` / `297.7 ms` / `333.9 ms` / `341.4 ms` |
| `gta-pbx-asterisk` Container | `CPU 0.51%` · `RAM 48.29 MiB` |
| `gta-pbx-postgres` Container | `CPU 0.01%` · `RAM 114.7 MiB` |

> **Capacity Disclaimer:** These figures reflect actual measured management-API load on a single local development workstation. Production telephony capacity depends primarily on concurrent active SIP/WebRTC media legs, codec transcoding, and MixMonitor recording I/O, and must be re-measured on the target Phase 10 Linux VPS.

---

## 5. Log Rotation & Storage Quotas

- **Asterisk Log Rotation:** Linux logrotate configuration provided at [infra/logrotate/gta-pbx-asterisk](../infra/logrotate/gta-pbx-asterisk) (daily rotation, 14-day retention, gzip compression, safe `asterisk -rx "logger reload"`).
- **Storage Quotas:** Company-wide `storageQuotaMb` (default `1024 MB`) monitored across all storage directories, warning at `80%`, raising critical alert and rejecting new audio uploads (`413`) at `>= 95%`.
