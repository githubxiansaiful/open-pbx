# open-pbx (GTA PBX)

An open-source, commercial-grade enterprise PBX management platform powered by **Asterisk 22 LTS**, **Next.js 16**, **PostgreSQL 17**, **Prisma**, and **SIP.js WebRTC**.

Built with clean architectural separation between management UI, persistent stateful telephony control (`services/pbx-agent`), deterministic Asterisk configuration provisioning, and private media/recording storage.

---

## Core Capabilities (Phases 0–9 Verified)

- **Self-Managed Asterisk 22.12.0 LTS Lab Stack** (`infra/asterisk/Dockerfile`): Pinned upstream tarball verified by SHA-256, bundled PJPROJECT, non-root `asterisk` user, `cap_drop: ALL`, `no-new-privileges`, unixODBC PostgreSQL CDR/CEL + durable CSV spool.
- **Enterprise Auth, RBAC & Audit Logging:** Server-side `HttpOnly` sessions, `scrypt` password hashing, 4-role RBAC (`ADMIN`, `MANAGER`, `AGENT`, `AUDITOR`), CSRF origin protection, login brute-force throttling, security headers (`CSP`, `X-Frame-Options`, `nosniff`), and redacted audit trails.
- **Realtime PBX Monitoring:** Persistent Fastify `services/pbx-agent` bound privately on loopback with bounded AMI reconnect, event deduplication, live SSE stream, and idempotent linked-call CDR/CEL reconciliation.
- **Deterministic Extension Provisioning:** AES-256-GCM encrypted SIP/voicemail credentials, strict dialplan injection validation, staged atomic publish, non-disruptive module reloads, post-reload verification, and automatic/explicit revision rollback.
- **Routing & SIP Trunk Management:** PJSIP trunks with masked credentials, exact DID + `ANY` catch-all inbound routes, permission-isolated outbound contexts (`INTERNAL_ONLY` -> `LOCAL` -> `NATIONAL` -> `INTERNATIONAL`), digit strip/prepend normalization, failover trunks, and live route simulator.
- **Call Flows (IVR, Ring Groups, Queues & Schedules):** Pure-TypeScript WAV validation & conversion to Asterisk 8 kHz mono WAV + G.711 μ-law (zero shell execution), Visual IVR Flow Builder, Ring Groups (`RINGALL`, `HUNT`, `MEMORYHUNT`), ACD Queues (`app_queue`), IANA timezone-aware Business Schedules & Holidays with DST edge-case simulator, and 3-color DFS route-graph cycle detection.
- **Voicemail, Recordings & Reporting:** Protected HTTP Range (`206 Partial Content`) media streaming using opaque `storageId`s, cross-mailbox/participant RBAC enforcement, opt-in MixMonitor recording with consent announcements (disabled by default), retention dry-run & purge jobs, and linked-call analytics with CSV export.
- **Browser Softphone (WebRTC / SIP.js):** Paired DTLS-SRTP PJSIP WebRTC endpoints, mobile-friendly touch dialpad (`/softphone`), mic permission & device selection, incoming/outgoing calls, mute, hold, DTMF, blind transfer, live `RTCPeerConnection` stats, and transparent browser-limitation disclosures.
- **Operations & Hardening:** AES-256-GCM encrypted backups (`pg_dump` + Asterisk config/media), verified clean-environment restore script, health/toll-fraud alerting, storage quotas, Prometheus metrics (`/api/v1/metrics`), Linux logrotate config, security validation suite, and isolated load testing.
- **Responsive Enterprise UI:** Linear/Stripe/Vercel-inspired design system in Light & Dark modes, audited across all 9 viewports (`320px`–`2560px`) with zero horizontal overflow.

---

## Architecture Overview

```text
Browser (Desktop / Mobile / SIP.js WebRTC)
  ├── HTTPS/HTTP ──► Next.js 16 App Router UI & /api/v1/* (Auth, RBAC, Validation)
  │                    ├──► PostgreSQL 17 (Prisma App Schema + Audit + Reconciled Calls)
  │                    └──► services/pbx-agent (Private Loopback Fastify Service)
  │                           ├──► Asterisk AMI (Private Read-Only Monitor + Controlled Reloader)
  │                           ├──► Deterministic Staged Config Publisher + Rollback
  │                           └──► Idempotent ODBC CDR/CEL Reconciler + SSE Stream
  └── WSS/WebRTC ──► Asterisk 22.12.0 LTS (PJSIP / DTLS-SRTP / ICE / Voicemail / Queues / MixMonitor)
```

---

## Quick Start (Local Development)

Prerequisites: **Node.js 20+** (tested on `v24`), **Docker Desktop / Docker Engine** with Compose v2.

```bash
# 1. Install dependencies
npm ci

# 2. Generate local .env with unique cryptographic secrets (never committed)
npm run env:init

# 3. Start PostgreSQL 17 + pinned Asterisk 22.12.0 LTS containers
docker compose up -d --build

# 4. Apply database migrations, bootstrap admin user, and seed lab extensions (101, 102)
npm run db:migrate:deploy
npm run seed:admin
npm run seed:extensions

# 5. Start the private PBX agent (Terminal 1) and Next.js UI (Terminal 2)
npm run agent:start
npm run dev
```

Open `http://localhost:3000` and sign in with the `BOOTSTRAP_ADMIN_EMAIL` and `BOOTSTRAP_ADMIN_PASSWORD` generated in your local `.env`.

> **Safety Note:** Never commit `.env` or `/storage/`, and never run `docker compose down -v` unless you intentionally want to destroy local lab volumes.

---

## Verification & Testing

```bash
npm run verify              # ESLint, TypeScript, unit tests, and Next.js production build
npm run test:lab            # Live SIP, bidirectional RTP, voicemail, DTMF, and AMI lab test
npm run test:phase2         # Auth, sessions, RBAC, and concurrency tests
npm run test:phase3         # Live calls, SSE, CDR/CEL reconciliation, and AMI reconnect
npm run test:phase4         # Extension provisioning, live reload, rotation, and rollback
npm run test:phase5         # Simulated trunk, outbound normalization/permissions, DID routing
npm run test:phase6         # Audio upload, route-graph cycle checks, IVR DTMF, queues, DST schedules
npm run test:phase7         # Protected HTTP 206 Range media streaming, MixMonitor, retention, reports
npm run test:phase8         # Real Chrome SIP.js WebRTC two-way DTLS-SRTP audio & denied-mic check
npm run test:phase9         # Security suite (Auth, CSRF, XSS, SSRF, injection, traversal, rate limit)
npm run ops:restore-verify  # Clean-environment AES-256-GCM backup decrypt & PostgreSQL/media restore proof
npm run ops:load-test       # Bounded isolated local load test & container resource measurement
npm run test:viewports      # 9-viewport (320px–2560px) Light & Dark browser audit across all 22 routes
```

---

## Roadmap Status

- **Completed (Phases 0–9):** Full single-company enterprise PBX platform, browser softphone, operations & hardening. See [docs/PROJECT_STATUS.md](./docs/PROJECT_STATUS.md).
- **Planned Next (Phase 10):** Linux VPS staging & production Compose overlay, Caddy HTTPS/WSS reverse proxy, firewall & cutover runbooks.
- **Future (Phase 11):** Multi-company commercial SaaS tenant isolation, usage ledger, and billing sandbox.

---

## Documentation

- [Architecture & Phased Plan](./docs/ARCHITECTURE.md)
- [Local Development Setup](./docs/LOCAL_SETUP.md)
- [Project Status Tracker](./docs/PROJECT_STATUS.md)
- [Operations, Security & Hardening Report](./docs/OPERATIONS_HARDENING.md)
- [Architecture Decision Records](./docs/adr/)

---

## License

Released under the [MIT License](./LICENSE).
