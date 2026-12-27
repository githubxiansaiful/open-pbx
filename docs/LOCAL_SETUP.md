# GTA PBX — Local Development Setup Guide

## 1. Audited Local Environment (2026-12-28)

All versions below were verified read-only on the local Windows development workstation:

| Component | Verified Version / Details |
| --- | --- |
| Operating System | Windows 11 (`Microsoft Windows NT 10.0.26300.0`) |
| WSL | WSL2 default (`docker-desktop` distribution) |
| Node.js | `v24.22.1` |
| npm | `11.19.1` (lockfile: `package-lock.json`) |
| Next.js | `16.5.3` (App Router in root `app/`, Turbopack, `cacheComponents: true`) |
| React / React DOM | `19.3.1` |
| Tailwind CSS | `4.3.3` (`@tailwindcss/turbopack`) |
| TypeScript / ESLint | `typescript ^5`, `eslint ^10`, `eslint-config-next 16.5.3` |
| Docker Desktop | `4.96.3` (Engine `29.9.2`, `linux/amd64`) |
| Docker Compose | `v5.6.1` |
| Host PostgreSQL | `postgresql-x64-18` (`psql 18.6`, running on port `5432` — **untouched**) |

## 2. Port Allocation and Detected Host Conflicts

Read-only port scanning identified active processes on several default ports. GTA PBX local lab defaults are adjusted to avoid every conflict (see [ADR-0004](./adr/ADR-0004-local-networking-and-ports.md)):

| Service | Protocol | GTA PBX Local Port | Bind Scope | Status / Notes |
| --- | --- | --- | --- | --- |
| Next.js UI & API | TCP | `3000` | `localhost` | Free |
| `services/pbx-agent` (Phase 3+) | TCP | `4000` | `127.0.0.1` | Free; private service-to-service |
| Dedicated PostgreSQL 17 (Phase 1+) | TCP | `5434` | `127.0.0.1` | Free (avoids default `5432` and existing local Postgres containers on `5433`/`5435`) |
| Asterisk AMI (Phase 1+) | TCP | `5038` | `127.0.0.1` | Free; private loopback only |
| Asterisk SIP PJSIP (Phase 1+) | UDP | `5062` | Lab host/LAN | Free (`5060`/`5061` occupied by running `MicroSIP.exe`) |
| Asterisk RTP Media (Phase 1+) | UDP | `10200–10300` | Lab host/LAN | Free (`10010–10012` occupied by NVIDIA Overlay/NvContainer) |
| Asterisk ARI (Optional, disabled) | TCP | `8088` | `127.0.0.1` | Free; disabled unless explicitly enabled |
| Asterisk WSS (Phase 8 only) | TCP | `8089` | `127.0.0.1` | Free; disabled until WebRTC phase |

## 3. Environment Configuration

1. Copy `.env.example` to `.env` (never commit `.env` or `.env.local`; `.gitignore` ignores `.env*` while keeping `.env.example` tracked):
   ```powershell
   Copy-Item .env.example .env
   ```
2. Generate strong secrets for `AUTH_SECRET`, `ENCRYPTION_KEY`, `PBX_AGENT_TOKEN`, database passwords, and AMI secrets:
   ```powershell
   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
   ```
3. Default timezone is `America/Toronto` (`PBX_TIMEZONE`). All database timestamps are stored in UTC.

### Optional Database Override (Host PostgreSQL 18.6)
The default local strategy uses a dedicated Docker Compose PostgreSQL 17 container on `127.0.0.1:5434` so Asterisk ODBC traffic stays inside Docker without altering host `pg_hba.conf` or Windows Firewall. If you prefer using host PostgreSQL 18.6 (`localhost:5432`) for the application database, create a dedicated database and least-privilege role manually and override `DATABASE_URL` in `.env` — never use `trust` auth or expose PostgreSQL publicly.

## 4. Verified Phase 0 Commands (Windows PowerShell 5.1)

All commands below were tested from the repository root:

```powershell
# Inspect local toolchain
node -v
npm -v
docker version
docker compose version

# Install dependencies without altering lockfile (CI/clean checkout)
npm ci

# Code quality, type checking, tests, and production build
npm run lint
npm run typecheck
npm run test
npm run build

# Run all Phase 0 verification checks sequentially
npm run verify

# Start Next.js development server (http://localhost:3000)
npm run dev

# Start production Next.js server after `npm run build`
npm run start
```

> **Windows PowerShell 5.1 note:** Do not use bash `&&` chaining in PowerShell 5.1. Run commands on separate lines or check `$LASTEXITCODE` between `;`-separated commands.

## 5. Verified Phase 1 Local Telephony Lab Commands

```powershell
# 1. Generate local .env with unique cryptographic secrets (never overwrites existing .env)
npm run env:init

# 2. Build pinned Asterisk 22.12.0 LTS and start PostgreSQL 17 + Asterisk lab stack
docker compose up -d --build

# 3. Verify container health and Asterisk status
docker compose ps
docker exec gta-pbx-asterisk asterisk -rx "core show version"
docker exec gta-pbx-asterisk asterisk -rx "pjsip show endpoints"
docker exec gta-pbx-asterisk asterisk -rx "odbc show"

# 4. Run live SIP, two-way RTP, reject/voicemail, *97 retrieval, and AMI acceptance test
npm run test:lab

# 5. View logs
docker compose logs -f asterisk
docker compose logs -f postgres

# 6. Non-destructive stop (preserves volumes, configs, voicemails, and DB data)
docker compose stop
```

> **Never run `docker compose down -v` automatically** — `-v` permanently deletes persistent PostgreSQL data, generated configs, and voicemail spools.

### Connecting Desktop Softphones (MicroSIP / Zoiper) to the Local Lab
Read your generated credentials for `101` and `102` from local `.env` (`EXT_101_SECRET`, `EXT_102_SECRET`, `EXT_101_VM_PIN`, `EXT_102_VM_PIN`):
- **SIP Server / Domain:** `127.0.0.1:5062` (or your Windows LAN IP `:5062` if connecting from another LAN device — update `ASTERISK_EXTERNAL_IP` and re-init once if using LAN IP)
- **Transport:** UDP
- **Username / Login:** `101` (client 1) and `102` (client 2)
- **Codecs:** PCMU (`ulaw`) / PCMA (`alaw`), DTMF RFC 4733
- **Local SIP port on Windows softphones:** Set to random/ephemeral (avoid `5060` conflict when running two clients on the same host)
- **Test dial codes:** `101` / `102` (direct call + busy/unavail voicemail), `*97` (own voicemail), `*98` (any voicemail), `*43` (two-way audio echo test), `*65` (speak extension number).

## 6. Verified Phase 2 Application, Migration & Auth Commands

```powershell
# 1. Generate Prisma client and apply SQL migrations to local PostgreSQL 17
npm run db:generate
npm run db:migrate:deploy

# 2. Bootstrap the initial ADMIN account from .env (idempotent; never ships default passwords)
npm run seed:admin

# 3. Verify lint, typecheck, unit tests, and Next.js 16 production build
npm run verify

# 4. Run live Phase 2 integration tests (start `npm run start` or `npm run dev` first)
npm run test:phase2

# 5. Run mandatory 9-viewport (320px–2560px) light & dark responsive browser audit
npm run test:viewports
```

## 7. Verified Phase 3 Realtime PBX Agent & Integration Commands

```powershell
# 1. Apply Phase 3 database migration (CallSession, CallLeg, ImportCheckpoint)
npm run db:migrate:deploy

# 2. Start the persistent Node.js PBX agent privately on 127.0.0.1:4000 (keep running alongside Next.js)
npm run agent:start

# 3. In a second terminal, start the Next.js UI
npm run dev

# 4. Run live Phase 3 integration suite (live SIP call, SSE, CDR/CEL reconciliation, duplicate replay, Asterisk restart reconnect)
npm run test:phase3
```

## 8. Verified Phase 4 Extension Provisioning Commands

```powershell
# 1. Apply Phase 4 database migration (Extension, ConfigRevision, ConfigApplyJob)
npm run db:migrate:deploy

# 2. Seed existing lab extensions 101 & 102 into PostgreSQL with AES-256-GCM encrypted credentials
npm run seed:extensions

# 3. Start pbx-agent (Terminal 1) and Next.js (Terminal 2)
npm run agent:start
npm run dev

# 4. Run live Phase 4 provisioning gate (create 103, register & call, reload during active call, rotate secret, injected failure rollback, delete dependency guard)
npm run test:phase4

# 5. Run live provisioning synchronization & SIP/WebRTC credential rotation regression suite (includes Asterisk container restart persistence)
npm run test:provisioning-sync
```

## 9. Verified Phase 5 Routing & Trunk Management Commands

```powershell
# 1. Apply Phase 5 database migration (Trunk, InboundRoute, OutboundRoute)
npm run db:migrate:deploy

# 2. Ensure Asterisk container has latest compose config (host.docker.internal extra_hosts)
docker compose up -d asterisk

# 3. Start pbx-agent (Terminal 1) and Next.js (Terminal 2)
npm run agent:start
npm run dev

# 4. Run live Phase 5 routing & trunk gate (simulated local SIP trunk on UDP 5080, outbound normalization & CID, unauthorized call denial, DID match & ANY fallback)
npm run test:phase5

# 5. Run full 9-viewport (320px–2560px) Light & Dark audit across all 12 routes
npm run test:viewports
```

> **Note:** Phase 5 tests spin up a safe, ephemeral local simulated SIP trunk peer on loopback UDP `5080` and automatically clean up temporary test trunks/routes afterward. No real external trunks or paid PSTN calls are used.

## 10. Verified Phase 6 IVR, Ring Groups, Queues & Schedules Commands

```powershell
# 1. Apply Phase 6 database migration (AudioAsset, IvrMenu, RingGroup, Queue, BusinessSchedule)
npm run db:migrate:deploy

# 2. Ensure Asterisk container mounts custom sounds read-only (./storage/asterisk-sounds)
docker compose up -d --build asterisk

# 3. Start pbx-agent (Terminal 1) and Next.js (Terminal 2)
npm run agent:start
npm run dev

# 4. Run live Phase 6 acceptance gate (WAV upload/conversion, route cycle check, DST simulation, live IVR DTMF/invalid/timeout, Ring Group busy fallback, Queue overflow, Open/Holiday schedule)
npm run test:phase6

# 5. Run full 9-viewport (320px–2560px) Light & Dark audit across all 17 routes
npm run test:viewports
```

## 11. Verified Phase 7 Voicemail, Recordings & Reporting Commands

```powershell
# 1. Apply Phase 7 database migration (VoicemailMessage, Recording, RetentionJobRun)
npm run db:migrate:deploy

# 2. Ensure Asterisk mounts local voicemail and MixMonitor directories (./storage/asterisk-voicemail, ./storage/asterisk-monitor)
docker compose up -d asterisk

# 3. Start pbx-agent (Terminal 1) and Next.js (Terminal 2)
npm run agent:start
npm run dev

# 4. Run live Phase 7 acceptance gate (HTTP 206 Range streaming, 401/403 RBAC & audit, live MixMonitor call recording, retention DRY_RUN + EXECUTE, 1:1 CDR/CEL reports + CSV)
npm run test:phase7

# 5. Run full 9-viewport (320px–2560px) Light & Dark audit across all 20 routes
npm run test:viewports
```

## 12. Verified Phase 8 Browser Softphone (WebRTC / SIP.js) Commands

```powershell
# 1. Apply Phase 8 database migration (Extension.webrtcEnabled)
npm run db:migrate:deploy

# 2. Rebuild & start Asterisk with WebSocket (127.0.0.1:8088), WSS TLS (127.0.0.1:8089), and dynamic ICE NAT mapping
docker compose up -d --build asterisk

# 3. Start pbx-agent (Terminal 1) and Next.js (Terminal 2)
npm run agent:start
npm run dev

# 4. Run live Phase 8 real-Chrome WebRTC acceptance gate (ARI disabled check, WSS TLS check, RBAC, SIP.js registration, *43 Echo two-way DTLS-SRTP audio, hangup cleanup, denied mic)
npm run test:phase8

# 5. Run full 9-viewport (320px–2560px) Light & Dark audit across all 21 routes
npm run test:viewports
```

### Documented Browser Softphone Limitations
- **Open Tab Required:** Incoming calls only ring while the `/softphone` browser tab is open and active. Closed browser tabs or OS-suspended mobile browsers cannot receive SIP signaling (no native push wake-up is claimed).
- **Secure Context Required:** Browsers restrict microphone access (`getUserMedia`) to HTTPS origins (or `localhost` / `127.0.0.1` in local development).
- **STUN/TURN for Remote Networks:** Local loopback testing works offline without internet; set `WEBRTC_STUN_URLS` and `WEBRTC_TURN_URL` in `.env` when deploying across external NAT/corporate firewalls.

## 13. Verified Phase 9 Operations & Hardening Commands

```powershell
# 1. Apply Phase 9 database migration (BackupRecord, SystemAlert, Company quota/fraud fields)
npm run db:migrate:deploy

# 2. Run Phase 9 security & operations verification suite (Auth/RBAC/IDOR, CSRF, XSS, SSRF, injection, path traversal, secret leakage, rate limit, encrypted backup)
npm run test:phase9

# 3. Verify clean-environment restore of the latest AES-256-GCM encrypted backup into temporary gta_pbx_restore_verify DB + temp media dir
npm run ops:restore-verify

# 4. Run bounded isolated local load test (200 requests @ 20 concurrency + container CPU/RAM metrics)
npm run ops:load-test

# 5. Audit production npm dependencies
npm audit --omit=dev

# 6. Run full 9-viewport (320px–2560px) Light & Dark audit across all 22 routes
npm run test:viewports
```

## 14. Planned Commands (Upcoming Phases)

- **Phase 10 (VPS Staging & Production):** Linux Docker Compose overlay, Caddy HTTPS/WSS reverse proxy, firewall & backup runbooks (keeping existing live FreePBX VPS strictly untouched).

## 15. Windows Docker Desktop / WSL2 Networking Notes

- Docker Desktop runs Linux containers inside a WSL2 VM behind NAT.
- In Phase 1, Asterisk PJSIP will be explicitly configured with NAT traversal settings (`external_media_address`, `external_signaling_address`, `rtp_symmetric=yes`, `force_rport=yes`, `rewrite_contact=yes`) and verified with two real SIP clients (extensions `101` and `102`) for bidirectional audio.
- When running two softphones (e.g., two MicroSIP instances) on the same Windows host, configure each softphone with a distinct local SIP port (or random ephemeral port) and register to `127.0.0.1:5062` (or host LAN IP `:5062`).
- Restrict Windows Defender Firewall rules for lab SIP/RTP ports (`5062/udp`, `10200-10300/udp`) to the Private network profile only.
- If Docker Desktop UDP/NAT proves unsuitable for two-way RTP audio during Phase 1 testing, we will evaluate running Asterisk inside a dedicated WSL2 Linux distribution or local Linux VM before advancing to Phase 2.
