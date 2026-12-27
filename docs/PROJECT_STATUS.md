# GTA PBX — Project Status Tracker

**Current Phase:** Phase 9 — Operations and hardening (**Complete — Awaiting Approval for Phase 10**)  
**Last Updated:** 2026-12-28  
**Live VPS Status:** Untouched (never accessed or modified)

---

## Phase Summary

| Phase | Name | Status | Gate Date |
| --- | --- | --- | --- |
| 0 | Audit and foundation | **Complete** | 2026-12-28 |
| 1 | Local telephony lab | **Complete** | 2026-12-28 |
| 2 | Application shell and authentication | **Complete** | 2026-12-28 |
| 3 | Read-only PBX integration | **Complete** | 2026-12-28 |
| 4 | Extension provisioning | **Complete** | 2026-12-28 |
| 5 | Routing and trunk management | **Complete** | 2026-12-28 |
| 6 | IVR, ring groups, queues and schedules | **Complete** | 2026-12-28 |
| 7 | Voicemail, recordings and reporting | **Complete** | 2026-12-28 |
| 8 | Browser softphone | **Complete** | 2026-12-28 |
| 9 | Operations and hardening | **Complete (Awaiting Approval)** | 2026-12-28 |
| 10 | VPS staging and production | Not started | — |
| 11 | Commercial multi-company SaaS (future) | Not started | — |

---

## Phase 0 — Audit and Foundation (Completed 2026-12-28)

### Key Decisions Recorded
1. **Repository & Next.js 16 Layout ([ADR-0001](./adr/ADR-0001-architecture-and-layout.md)):** Retain root `app/` (`Next.js 16.5.3`, React `19.3.1`, Tailwind CSS `4.3.3`, `npm` + `package-lock.json`); account for `cacheComponents: true` with `<Suspense>` boundaries and server-only DAL in Phase 2+.
2. **Asterisk Strategy ([ADR-0002](./adr/ADR-0002-asterisk-build-and-modules.md)):** Pin **Asterisk `22.12.0` LTS** (full support until Oct 2028, EOL Oct 2029) built from official tarball verified by SHA-256 (`f8b2ba98aac6c4ff3376bc0a2868bea6ed577ca684efb7ec739ae6e8ce6e35e2`) on multi-stage `debian:bookworm-slim` with bundled PJPROJECT, non-root runtime user, and verified PJSIP/AMI/voicemail/queue/MixMonitor/ODBC/SRTP module list.
3. **Database Strategy ([ADR-0003](./adr/ADR-0003-database-and-cdr-strategy.md)):** Dedicated Docker Compose PostgreSQL 17 container bound to `127.0.0.1:5434` with isolated roles (`gta_pbx_admin`, `gta_pbx_app`, `gta_pbx_cdr`) so host PostgreSQL 18.6 (`5432`) and existing containers (existing local Postgres containers on `5433`/`5435`) remain untouched.
4. **Local Port Allocation ([ADR-0004](./adr/ADR-0004-local-networking-and-ports.md)):** Shifted lab SIP to `5062/udp` (avoiding running `MicroSIP.exe` on `5060`/`5061`) and lab RTP to `10200–10300/udp` (avoiding NVIDIA Overlay/NvContainer on UDP `10010–10012`).
5. **UI/UX Governance ([ADR-0005](./adr/ADR-0005-ui-ux-design-system.md)):** Preserved permanent Linear/Stripe/Vercel enterprise SaaS design standards, Geist typography, light/dark themes, WCAG 2.2 AA, and 9-viewport verification matrix (`320px`–`2560px`) for Phase 2+.

### Changed & Created Files
- Modified: `.gitignore` (added `!.env.example` so `.env.example` is tracked while `.env*` stays ignored)
- Modified: `package.json` (added `typecheck`, `test`, and `verify` scripts; lockfile untouched)
- Created: `.env.example`
- Created: `docs/ARCHITECTURE.md`
- Created: `docs/LOCAL_SETUP.md`
- Created: `docs/PROJECT_STATUS.md`
- Created: `docs/adr/ADR-0001-architecture-and-layout.md`
- Created: `docs/adr/ADR-0002-asterisk-build-and-modules.md`
- Created: `docs/adr/ADR-0003-database-and-cdr-strategy.md`
- Created: `docs/adr/ADR-0004-local-networking-and-ports.md`
- Created: `docs/adr/ADR-0005-ui-ux-design-system.md`
- Created: `tests/unit/foundation.test.mts`

### Verification Commands & Evidence
- `npm run lint` — Passed (`eslint`, zero errors/warnings)
- `npm run typecheck` — Passed (`tsc --noEmit`, zero errors)
- `npm run test` — Passed (`4/4` foundation unit tests via `node --test`, zero warnings)
- `npm run build` — Passed (`next build` with Next.js `16.5.3` Turbopack)
- Next.js runtime check — Started production server on `http://127.0.0.1:3000`, verified HTTP `200 OK`, stopped cleanly
- Repository safety check — `package-lock.json` untouched; existing `app/` pages untouched; existing Docker containers and PostgreSQL instances untouched; live VPS untouched

### Known Limitations & Risks
- Asterisk `22.12.0` container image has not yet been built or runtime-tested (scheduled for Phase 1).
- Windows Docker Desktop WSL2 NAT behavior for bidirectional SIP/RTP audio on `5062/udp` and `10200–10300/udp` must be proven with two real SIP clients in Phase 1 before proceeding to Phase 2.
- `next.config.ts` has `cacheComponents: true` enabled; Phase 2 authentication/session code must wrap request-time reads in `<Suspense>` boundaries per Next.js 16 documentation.

### Rollback Instructions (Phase 0)
Phase 0 contains only documentation, `.env.example`, `.gitignore`, `package.json` script additions, and a unit test file, with zero database or infrastructure mutations. To revert Phase 0 completely:
```powershell
git checkout -- .gitignore package.json
Remove-Item -Recurse -Force docs, tests, .env.example
```

### Blockers
- None.

### Next Actions (Awaiting User Approval)
Phase 0 approved by user on 2026-12-28; Phase 1 completed below.

---

## Phase 1 — Local Telephony Lab (Completed 2026-12-28)

### Delivered Components
- **Pinned Asterisk `22.12.0` LTS multi-stage container** ([infra/asterisk/Dockerfile](../infra/asterisk/Dockerfile)) verified against upstream SHA-256 (`f8b2ba98aac6c4ff3376bc0a2868bea6ed577ca684efb7ec739ae6e8ce6e35e2`), built with `--with-pjproject-bundled`, `--with-srtp`, `--with-unixodbc`, English WAV/ULAW core sounds, build-time `ldd` check, non-root `asterisk` runtime user, `cap_drop: ALL`, and `no-new-privileges:true`.
- **Dedicated Compose PostgreSQL 17 container** ([docker-compose.yml](../docker-compose.yml)) pinned by digest (`postgres:17-alpine@sha256:eee6c6e1b0894fa4fe0075eb054af9fd1cf39a35321c2d4110626cfe506411fb`) on loopback `127.0.0.1:5434` with isolated roles (`gta_pbx_admin`, `gta_pbx_app`, `gta_pbx_cdr`) and `telephony.asterisk_cdr` / `telephony.asterisk_cel` tables ([01-init-roles-and-telephony.sh](../infra/postgres/init/01-init-roles-and-telephony.sh)).
- **Version-controlled Asterisk baseline config + persistent generated includes** ([infra/asterisk/config/](../infra/asterisk/config/), [docker-entrypoint.sh](../infra/asterisk/docker-entrypoint.sh)): PJSIP extensions `101`/`102` with Windows Docker Desktop WSL2 NAT resolution (`media_address`, `external_media_address`, `external_signaling_address`, `external_signaling_port`, `rtp_symmetric`, `force_rport`, `rewrite_contact`, `direct_media=no`), internal-only `[from-internal]` dialplan (`101`, `102`, `*97`, `*98`, `*43`, `*65`, default-deny external), voicemail in `America/Toronto` zone, private read-only AMI monitor user (`127.0.0.1:5038`), ODBC CDR/CEL + CSV durable spool.
- **Unique local credential generator** ([scripts/init-local-env.mts](../scripts/init-local-env.mts)) and real RFC 3261 SIP / RFC 3550 bidirectional RTP / RFC 4733 DTMF / AMI acceptance test suite ([tests/sip/lab-smoke.mts](../tests/sip/lab-smoke.mts)).

### Phase 1 Acceptance Gate Evidence (Sanitized)
- **Containers healthy:** `gta-pbx-postgres` (`127.0.0.1:5434`) and `gta-pbx-asterisk` (`5062/udp`, `10200-10300/udp`, `127.0.0.1:5038/tcp`).
- **Modules verified Running:** `res_pjsip.so`, `chan_pjsip.so`, `app_voicemail.so`, `app_queue.so`, `app_mixmonitor.so`, `res_srtp.so`, `cdr_adaptive_odbc.so`, `cel_odbc.so`, `cdr_csv`.
- **ODBC verified:** `gta_pbx_pg` active connection `1/5`; live calls inserted `5` CDR rows into `telephony.asterisk_cdr`, `36` CEL events into `telephony.asterisk_cel`, and `5` CSV rows in `/var/log/asterisk/cdr-csv/Master.csv`.
- **Live SIP/RTP/Voicemail/AMI test (`npm run test:lab`):**
  - AMI login + Ping/Pong succeeded (`Asterisk Call Manager/11.0.0`); invalid AMI credentials rejected.
  - Invalid SIP password rejected (`401`); extensions `101` & `102` registered (`200 OK`).
  - Call `101 -> 102` answered with verified bidirectional RTP audio over Windows Docker Desktop WSL2 NAT (`101 rx=46 pkts`, `102 rx=46 pkts`, RTP ports inside `10200–10300`) and clean `BYE`/`200 OK` on both legs.
  - Call reject (`486 Busy Here`) routed to voicemail and saved `msg0000.wav` (`46,444` bytes) + `msg0000.WAV` + `msg0000.txt` in `/var/spool/asterisk/voicemail/default/102/INBOX`.
  - Voicemail retrieval via `*97` + RFC 4733 DTMF PIN + playback verified (`342` RTP audio packets received).
  - External dial attempt (`914165550199`) blocked by internal-only dialplan.
- **Restart persistence verified:** `docker compose restart asterisk` preserved `.phase1_initialized` (`2026-12-27T19:12:18Z` unchanged), generated configs, PJSIP endpoints, ODBC connectivity, and `msg0000.wav` voicemail files.

### Known Limitations & Risks (Phase 1)
- Automated SIP/RTP smoke test proves host-loopback (`127.0.0.1`) bidirectional RTP through Docker Desktop NAT; if registering softphones from separate LAN hosts, set `ASTERISK_EXTERNAL_IP` to the host LAN IP and permit `5062/udp` + `10200-10300/udp` on the Private Windows Firewall profile.
- Emergency calling is not supported by the local lab.

### Rollback Instructions (Phase 1)
To stop the lab non-destructively without losing volumes:
```powershell
docker compose stop
```
To remove containers while keeping named volumes: `docker compose down`. Only remove volumes manually (`docker volume rm ...`) if explicitly resetting the local lab.

---

## Phase 2 — Application Shell and Authentication (Completed 2026-12-28)

### Delivered Components
- **PostgreSQL Prisma Schema & Migration** ([prisma/schema.prisma](../prisma/schema.prisma), [migration.sql](../prisma/migrations/20261228000000_phase2_auth_and_shell/migration.sql)): UUID primary keys, UTC `timestamptz` columns, company-scoped `Company`, `User`, `Membership` (`ADMIN`/`MANAGER`/`AGENT`/`AUDITOR`), `Session`, `AuditLog`, and `SystemHealthSnapshot` tables applied under least-privilege role `gta_pbx_app`.
- **Explicit Admin Bootstrap** ([prisma/seed-admin.mts](../prisma/seed-admin.mts)): Idempotent CLI seed (`npm run seed:admin`) reading `BOOTSTRAP_ADMIN_EMAIL` / `BOOTSTRAP_ADMIN_PASSWORD` from local `.env`, hashing with `scrypt` + unique salt, and recording a bootstrap audit entry. Never ships hardcoded credentials.
- **Server-Side Auth, Sessions, RBAC & Audit** ([server/auth.ts](../server/auth.ts), [server/audit.ts](../server/audit.ts), [server/health.ts](../server/health.ts), [lib/rbac.ts](../lib/rbac.ts), [lib/password.ts](../lib/password.ts)): `HttpOnly` `SameSite=Lax` cookie storing opaque token hashed via SHA-256 in PostgreSQL, server-side session expiry & revocation, login sliding-window rate limiting (`429`), same-origin CSRF checks, automatic audit metadata redaction, security headers in [next.config.ts](../next.config.ts), and versioned `/api/v1/*` endpoints (`auth/login`, `auth/logout`, `auth/me`, `health`, `settings`, `users`, `users/[id]`, `audit`).
- **Enterprise Design System & Responsive Application Shell** ([app/globals.css](../app/globals.css), [components/ui/primitives.tsx](../components/ui/primitives.tsx), [components/ui/toast.tsx](../components/ui/toast.tsx), [components/theme-provider.tsx](../components/theme-provider.tsx), [components/shell/app-shell.tsx](../components/shell/app-shell.tsx)): Linear/Stripe/Vercel-inspired neutral palette, Geist & Geist Mono typography, persistent light/dark mode with anti-FOUC initialization, collapsible desktop sidebar, mobile navigation drawer, top bar with breadcrumbs/timezone/live health indicator, reusable primitives (cards, stat cards, tables, modals, confirmation dialogs, tooltips, badges, skeletons, empty/error/permission-denied states).
- **Functional Phase 2 Screens:** `/login`, `/` (Overview with live health + recent audit + honest Phase 3 live-stream empty state), `/health` (live PostgreSQL + Asterisk AMI + ODBC CDR/CEL diagnostics), `/settings` (company profile, IANA timezone, recording consent policy disabled by default, retention, session TTL with optimistic concurrency & confirmation modal), `/users` (user directory, search/filter, create user modal, role/status editor with last-admin protection & RBAC matrix), `/audit` (searchable, cursor-paginated audit trail).

### Phase 2 Acceptance Gate Evidence
- `npm run db:migrate:deploy` & `npm run seed:admin` — Applied migration `20261228000000_phase2_auth_and_shell` cleanly and bootstrapped `ADMIN` user.
- `npm run verify` — Passed (`eslint` 0 errors/warnings, `tsc --noEmit` 0 errors, `8/8` unit tests passing, `next build` with Next.js `16.5.3` Turbopack & Partial Prerendering).
- `npm run test:phase2` — Passed all 7 live server + DB checks:
  - Unauthenticated `/api/v1/*` requests fail server-side with `401`; protected pages redirect to `/login`.
  - Invalid login credentials rejected (`401`).
  - Admin login, `/api/v1/auth/me`, and live PostgreSQL + Asterisk AMI health verified.
  - Settings update and optimistic concurrency (`409 CONFLICT` on stale revision) verified.
  - Server-side RBAC verified across `ADMIN`, `MANAGER`, `AGENT`, and `AUDITOR` (`403 FORBIDDEN` on unauthorized routes/mutations).
  - Server-side session expiry enforced (`401` immediately when `Session.expiresAt` expires in PostgreSQL).
  - Logout revokes DB session (`401` on replayed cookie).
- `npm run test:viewports` — Passed live headless Chrome audit across **all 9 mandatory viewport widths** (`320`, `375`, `390`, `768`, `1024`, `1280`, `1440`, `1920`, `2560` px) × **2 themes** (Light & Dark) × **6 routes** (`/login`, `/`, `/health`, `/settings`, `/users`, `/audit`) = **108 checks** with zero horizontal overflow and zero uncaught JS errors.

### Known Limitations & Risks (Phase 2)
- Login rate limiting currently uses an in-memory sliding window per Next.js process (sufficient for local single-instance lab; Phase 9 hardening will evaluate persistent/distributed rate limiting).
- MFA is planned before production admin access (Phase 9/10 per `project.md` Section 10).
- Live telephony call streams and endpoint registration status await Phase 3 (`services/pbx-agent`) and are honestly displayed as not yet configured.

### Rollback Instructions (Phase 2)
- Application rollback: `git checkout` prior commit and rebuild (`npm run build`).
- Database rollback: Do not blindly drop schemas; take a `pg_dump` backup first. To undo the Phase 2 migration in a disposable local lab only, revoke/drop the Phase 2 tables in `public` while leaving `telephony.asterisk_cdr` and `telephony.asterisk_cel` untouched.

### Next Actions (Awaiting User Approval)
Phase 2 approved by user on 2026-12-28; Phase 3 completed below.

---

## Phase 3 — Read-Only PBX Integration (Completed 2026-12-28)

### Delivered Components
- **Shared Realtime & Metric Contracts** ([packages/contracts/pbx.ts](../packages/contracts/pbx.ts)): Canonical event envelope `{version, eventId, instanceId, companyId, type, occurredAt, correlationId, payload}`, explicit `METRIC_DEFINITIONS`, `classifyLinkedCall` (groups multi-leg calls by `linkedId` into `ANSWERED`/`VOICEMAIL`/`MISSED`/`ABANDONED`/`FAILED`), and `mapDeviceStateToPresence` (`available`/`ringing`/`busy`/`offline`/`unregistered`).
- **Database Schema & Migration** ([20261228120000_phase3_pbx_readonly/migration.sql](../prisma/migrations/20261228120000_phase3_pbx_readonly/migration.sql)): `CallSession` (`@@unique([instanceId, linkedId])`), `CallLeg` (`@@unique([instanceId, cdrRowId])`), and `ImportCheckpoint` (`@@unique([instanceId, source])`) ensuring durable, idempotent linked-call reconciliation.
- **Persistent Node.js PBX Service (`services/pbx-agent/`)** ([index.mts](../services/pbx-agent/index.mts), [ami-client.ts](../services/pbx-agent/ami-client.ts), [cdr-reconciler.ts](../services/pbx-agent/cdr-reconciler.ts)): Fastify server bound strictly to `127.0.0.1:4000` with timing-safe Bearer token auth, persistent read-only AMI monitor (`gta_pbx_monitor`), bounded exponential backoff (`1s -> 2s -> 4s -> 8s -> 15s`), 10s Ping heartbeat watchdog, full initial & post-reconnect resnapshot (`PJSIPShowEndpoints`, `PJSIPShowContacts`, `CoreShowChannels`), bounded event deduplication, SSE stream with 15s heartbeats, and checkpointed ODBC CDR/CEL reconciler.
- **Authorized Next.js BFF & SSE Routes:** `/api/v1/overview`, `/api/v1/calls/live`, `/api/v1/calls` (cursor pagination, filters, CSV export), `/api/v1/events/stream` (authenticated SSE proxy with server-side `AGENT` role filtering), and live `pbx_agent` health probing in [server/health.ts](../server/health.ts). Never exposes raw AMI or `PBX_AGENT_TOKEN` to browsers.
- **Live Enterprise UI Screens:** Upgraded [Overview](../app/(dashboard)/page.tsx) (live KPIs, Recharts linked-call outcome bar chart backed strictly by reconciled CDR data, live endpoint presence, recent calls, visible disconnected/stale banner), [Live Calls](../app/(dashboard)/calls/live/page.tsx) (incremental SSE updates, ticking call timer, expandable legs, endpoint grid), and [Call History](../app/(dashboard)/calls/page.tsx) (filters, expandable per-leg breakdown, CSV export, metric definitions).

### Phase 3 Acceptance Gate Evidence
- `npm run db:migrate:deploy` — Applied `20261228120000_phase3_pbx_readonly` cleanly.
- `npm run verify` — Passed (`eslint` 0 errors/warnings, `tsc --noEmit` 0 errors, `11/11` unit tests including [pbx-contracts.test.mts](../tests/unit/pbx-contracts.test.mts), `next build` Turbopack).
- `npm run test:phase3` ([phase3-pbx-readonly.test.mts](../tests/integration/phase3-pbx-readonly.test.mts)):
  - Private `pbx-agent` rejected unauthenticated requests (`401`) and connected to Asterisk AMI (`2` endpoints snapshotted).
  - Unauthenticated `/overview`, `/calls/live`, `/calls`, and `/events/stream` failed server-side (`401`).
  - Real local SIP call `101 -> 102` appeared live in `/api/v1/calls/live` (`state=up`, `legs=2`) and streamed `snapshot.sync`, `endpoint.status`, `call.started`, `call.updated`, `call.answered`, and `call.ended` over authenticated SSE.
  - Linked-call reconciliation counted `1` `CallSession` for the multi-leg call (`9` linked sessions across `11` legs).
  - Forced CDR/CEL replay from `fromRowId=0` twice produced **0 duplicate** `CallSession` or `CallLeg` rows.
  - `docker compose restart asterisk` triggered bounded AMI backoff (`1s -> 2s -> 4s -> 8s`), automatic reconnect, and full endpoint resnapshot recovery.
  - Authorized CSV call history export verified.
- Disconnected/stale state check: stopping `pbx-agent` surfaced `agentReachable=false`, `amiStatus=disconnected`, `stale=true` in API and visible disconnected warning banner in Overview UI without errors.
- `npm run test:phase2` — Full Phase 2 regression passed (`7/7`).
- `npm run test:viewports` — Passed live headless Chrome audit across **all 9 viewports (`320`–`2560` px) × 2 themes (Light & Dark) × 8 routes = 144 checks** with zero horizontal overflow and zero uncaught JS errors.

### Known Limitations & Risks (Phase 3)
- `services/pbx-agent` runs locally via `npm run agent:start` in development (containerizing `pbx-agent` alongside Compose production overlay is part of Phase 10, or optional earlier).
- Live calls screen is strictly read-only in Phase 3 (authorized hangup/transfer with audit comes in a later phase per `project.md`).

### Rollback Instructions (Phase 3)
- Stop `services/pbx-agent` (`Ctrl+C`) — Next.js continues running cleanly and displays the disconnected/stale status banner without crashing.
- Application rollback: `git checkout` prior commit and rebuild (`npm run build`); take a `pg_dump` backup before reverting any schema migrations.

### Next Actions (Awaiting User Approval)
Phase 3 approved by user on 2026-12-28; Phase 4 completed below.

---

## Phase 4 — Extension Provisioning (Completed 2026-12-28)

### Delivered Components
- **Schema & Migration** ([prisma/schema.prisma](../prisma/schema.prisma), [20261228180000_phase4_extension_provisioning/migration.sql](../prisma/migrations/20261228180000_phase4_extension_provisioning/migration.sql), [seed-lab-extensions.mts](../prisma/seed-lab-extensions.mts)): Added `Extension`, `ConfigRevision`, and `ConfigApplyJob` with unique constraints on `(companyId, number)` and `(instanceId, sipUsername)`, optimistic concurrency `version`, and seeded lab extensions `101` & `102` with encrypted credentials.
- **AES-256-GCM Secret Encryption & Deterministic Generator** ([lib/crypto.ts](../lib/crypto.ts), [lib/pbx-config-generator.ts](../lib/pbx-config-generator.ts)): Encrypts SIP secrets & voicemail PINs with `ENCRYPTION_KEY`; validates strict identifiers and rejects dialplan expressions (`${...}`), newlines, wildcards, brackets, and duplicates; generates deterministic `pjsip_endpoints.conf`, `extensions_internal.conf`, and `voicemail_boxes.conf` with SHA-256 manifest hashing.
- **Separate Provisioning AMI User & Safe Staging Mount** ([docker-compose.yml](../docker-compose.yml), [infra/asterisk/docker-entrypoint.sh](../infra/asterisk/docker-entrypoint.sh), [infra/asterisk/config/extensions.conf](../infra/asterisk/config/extensions.conf)): Added separate `gta_pbx_provision` AMI user (`write = system,config`, zero `command`/arbitrary CLI privilege) and gitignored `./storage/asterisk-generated` shared mount (zero Docker socket mounts).
- **Provisioning Orchestrator (`services/pbx-agent/provisioner.ts`)**: Instance mutex lock, pre-apply snapshot, staged atomic publish, controlled module reload (`res_pjsip.so`, `pbx_config.so`, `app_voicemail.so`), post-reload `PJSIPShowEndpoints` verification, automatic rollback to prior snapshot on failure, and explicit revision rollback (`/internal/config/{validate,apply,rollback}`).
- **Authorized `/api/v1/*` Routes & Enterprise UI:** `/api/v1/extensions`, `/api/v1/extensions/[id]`, `/api/v1/extensions/[id]/rotate-secret`, `/api/v1/config/{validate,apply,rollback,revisions}`, plus [Extensions UI](../app/(dashboard)/extensions/page.tsx) ([extensions-view.tsx](../components/pbx/extensions-view.tsx)) featuring desired-vs-applied status banner, guided Create/Edit modal, one-time copyable SIP credential modal, credential rotation, dependency-guarded delete, revisions/jobs history, and explicit rollback confirmations (no raw CLI UI).

### Phase 4 Acceptance Gate Evidence
- `npm run db:migrate:deploy` & `npm run seed:extensions` — Applied migration cleanly and seeded encrypted extensions `101` & `102`.
- `npm run verify` — Passed (`eslint` 0 errors/warnings, `tsc --noEmit` 0 errors, `14/14` unit tests including [provisioning.test.mts](../tests/unit/provisioning.test.mts), `next build` Turbopack).
- `npm run test:phase4` ([phase4-extension-provisioning.test.mts](../tests/integration/phase4-extension-provisioning.test.mts)):
  - Invalid configs & dialplan injection (`${SHELL(id)}`, `_10X`) rejected (`400`).
  - `GET /api/v1/extensions` verified zero secret/PIN exposure.
  - Created extension `103`, validated (`hasPendingChanges=true`), applied to Asterisk, registered real SIP UA `103`, and placed live call `103 -> 101` (`200 OK`).
  - Reloaded Asterisk while call `103 -> 101` was actively bridged (`activeCallsDuringReload=1`) — call survived reload and hung up cleanly (`BYE`/`200 OK`).
  - Rotated `103` SIP secret and applied — old secret rejected (`401`), new rotated secret registered (`200 OK`).
  - Injected apply failure (`simulateFailure=true`) triggered automatic rollback (`422`, `ConfigApplyJob.status=ROLLED_BACK`) and verified Asterisk PJSIP restored known-good `[101, 102, 103]`.
  - Assigning `103` to a user membership blocked deletion (`409 CONFLICT`); removing dependency allowed clean delete & restore of `[101, 102]`.
- `npm run test:viewports` — Passed live headless Chrome audit across **all 9 viewports (`320`–`2560` px) × 2 themes (Light & Dark) × 9 routes (including `/extensions`) = 162 checks** with zero overflow and zero uncaught JS errors.
- `npm run test:phase2` — Full Phase 2 regression passed (`7/7`).

### Known Limitations & Risks (Phase 4)
- In-process apply lock in `services/pbx-agent` assumes a single `pbx-agent` process per Asterisk instance (multi-replica agents in later HA deployments would use a PostgreSQL advisory lock).
- Note for local dev: if `npm run dev` was already running prior to Phase 4 migrations, restart `npm run dev` so Next.js picks up the updated Prisma client models (`Extension`, `ConfigRevision`, `ConfigApplyJob`).

### Rollback Instructions (Phase 4)
- Runtime Asterisk config rollback: click **Rollback** on any prior `APPLIED` revision in `/extensions` (or `POST /api/v1/config/rollback`).
- Code/schema rollback: `git checkout` prior commit and rebuild (`npm run build`); take a `pg_dump` backup before reverting any database migrations.

### Next Actions (Awaiting User Approval)
Phase 4 approved by user on 2026-12-28; Phase 5 completed below.

---

## Phase 5 — Routing and Trunk Management (Completed 2026-12-28)

### Delivered Components
- **Schema & Migration** ([prisma/schema.prisma](../prisma/schema.prisma), [20261228200000_phase5_routing_and_trunks/migration.sql](../prisma/migrations/20261228200000_phase5_routing_and_trunks/migration.sql)): Added `Trunk` (`TrunkProviderType`: `SIMULATED_LOCAL`, `SIP_REGISTER`, `IP_AUTH`; `CallerIdPolicy`: `TRUNK_DEFAULT`, `EXTENSION_OR_TRUNK`, `FORCE_TRUNK`), `InboundRoute` (`RouteDestinationType`: `EXTENSION`, `VOICEMAIL`, `HANGUP`), and `OutboundRoute` with unique constraints, ordered priorities, concurrency caps, failover trunk support, and optimistic concurrency `version`.
- **Deterministic Routing Engine** ([lib/routing-engine.ts](../lib/routing-engine.ts)): Pure, unit-tested pattern matcher, E.164/numeric normalizer (strip/prepend), strict extension permission enforcement (`INTERNAL_ONLY < LOCAL < NATIONAL < INTERNATIONAL`), default-deny blocking for unmatched or unauthorized destinations, and DID exact-match -> catch-all (`ANY`) fallback evaluator.
- **6-File Deterministic Asterisk Generator & Provisioner** ([lib/pbx-config-generator.ts](../lib/pbx-config-generator.ts), [services/pbx-agent/provisioner.ts](../services/pbx-agent/provisioner.ts), [infra/asterisk/config/pjsip.conf](../infra/asterisk/config/pjsip.conf), [infra/asterisk/config/extensions.conf](../infra/asterisk/config/extensions.conf), [docker-compose.yml](../docker-compose.yml)):
  - Generates `pjsip_endpoints.conf`, `pjsip_trunks.conf`, `extensions_internal.conf`, `extensions_inbound.conf`, `extensions_outbound.conf`, and `voicemail_boxes.conf`.
  - Routes internal extensions into per-permission dialplan contexts (`from-internal-{INTERNAL_ONLY,LOCAL,NATIONAL,INTERNATIONAL}`) enforcing permission boundaries inside Asterisk itself.
  - Configures `endpoint_identifier_order = username,ip` so authenticated local extensions match before IP-matched trunk peers behind Docker NAT, `send_pai=yes` + `send_rpid=yes` for Caller ID propagation, `GROUP_COUNT` per-trunk concurrency caps, and failover trunk dialing.
  - Added `extra_hosts: host.docker.internal:host-gateway` so Asterisk safely reaches local simulated SIP trunk peers without exposing public networks.
- **Authorized `/api/v1/*` Routes:** `/api/v1/trunks`, `/api/v1/trunks/[id]` (AES-256-GCM encrypted auth secrets masked as `••••••••••••`, dependency-guarded deletion returning `409 CONFLICT`), `/api/v1/routes/inbound`, `/api/v1/routes/inbound/[id]`, `/api/v1/routes/outbound`, `/api/v1/routes/outbound/[id]`, and `/api/v1/routes/simulate` (deterministic inbound & outbound dry-run simulator).
- **Enterprise UI Screens:** Reusable [ConfigSyncBar](../components/pbx/config-sync-bar.tsx) + [Trunks](../app/(dashboard)/trunks/page.tsx) ([trunks-view.tsx](../components/pbx/trunks-view.tsx)), [Inbound Routes](../app/(dashboard)/routes/inbound/page.tsx) ([inbound-routes-view.tsx](../components/pbx/inbound-routes-view.tsx)), and [Outbound Routes](../app/(dashboard)/routes/outbound/page.tsx) ([outbound-routes-view.tsx](../components/pbx/outbound-routes-view.tsx)) with live dry-run route simulators, masked secret badges, and Apply-to-Asterisk bar.

### Phase 5 Acceptance Gate Evidence
- `npm run db:migrate:deploy` — Applied `20261228200000_phase5_routing_and_trunks` cleanly.
- `npm run verify` — Passed (`eslint` 0 errors/warnings, `tsc --noEmit` 0 errors, `18/18` unit tests including [routing.test.mts](../tests/unit/routing.test.mts), `next build` compiled all 35 routes cleanly with Next.js `16.5.3` Turbopack).
- `npm run test:phase5` ([phase5-routing-and-trunks.test.mts](../tests/integration/phase5-routing-and-trunks.test.mts) with live local simulated SIP trunk peer on `0.0.0.0:5080`, zero external calls):
  - Created simulated local trunk with encrypted secret; verified API responses mask secret (`••••••••••••`, zero plaintext/ciphertext leakage).
  - Verified trunk deletion blocked (`409 CONFLICT`) while referenced by inbound/outbound routes.
  - Verified deterministic simulator (`POST /api/v1/routes/simulate`) for outbound permission allow/deny, strip+prepend normalization, inbound exact DID match, and `ANY` fallback.
  - Applied trunk + inbound + outbound configuration to live Asterisk (`ConfigApplyJob.status=SUCCEEDED`).
  - Live outbound call from `LOCAL` extension `101` dialing `95551234` normalized to `14165551234` with enforced trunk Caller ID `14165550100` arriving on the simulated SIP trunk peer (`200 OK`, clean `BYE`).
  - Unauthorized outbound call from `INTERNAL_ONLY` extension `102` blocked inside Asterisk dialplan before trunk (`0` INVITEs reached the simulated trunk).
  - Live inbound call from simulated trunk to mapped DID `14165550101` deterministically rang and answered on extension `101`.
  - Live inbound call from simulated trunk to unmapped DID `14165559999` deterministically routed to the `ANY` catch-all fallback (Voicemail `102`).
  - Cleanly restored lab baseline (`101` back to `INTERNAL_ONLY`, temporary simulated routes/trunk removed, clean `[101, 102]` config re-applied).
- `npm run test:viewports` — Passed live headless Chrome audit across **all 9 mandatory viewports (`320`–`2560` px) × 2 themes (Light & Dark) × 12 routes** (`/login`, `/`, `/calls/live`, `/calls`, `/extensions`, `/trunks`, `/routes/inbound`, `/routes/outbound`, `/health`, `/settings`, `/users`, `/audit`) = **216 checks** with zero horizontal overflow and zero uncaught JS errors.

### Known Limitations & Risks (Phase 5)
- All trunk testing uses local simulated SIP trunk fixtures (`SIMULATED_LOCAL`); real carrier trunks and external PSTN calls remain disabled/unconfigured until explicitly approved for staging/production.
- Inbound route destinations currently support `EXTENSION`, `VOICEMAIL`, and `HANGUP`; `IVR`, `RING_GROUP`, and `QUEUE` destinations will be unlocked in Phase 6.
- Note for local dev: if `npm run dev` was already running prior to Phase 5 migrations, restart `npm run dev` (and ensure `npm run agent:start` is running) so Next.js loads the regenerated Prisma client models (`Trunk`, `InboundRoute`, `OutboundRoute`).

### Rollback Instructions (Phase 5)
- Runtime Asterisk config rollback: click **Rollback** on any prior `APPLIED` revision in `/extensions` (or `POST /api/v1/config/rollback`).
- Code/schema rollback: `git checkout` prior commit and rebuild (`npm run build`); take a `pg_dump` backup before reverting any database migrations.

### Next Actions (Awaiting User Approval)
Phase 5 approved by user on 2026-12-28; Phase 6 completed below.

---

## Phase 6 — IVR, Ring Groups, Queues and Schedules (Completed 2026-12-28)

### Delivered Components
- **Schema & Migration** ([prisma/schema.prisma](../prisma/schema.prisma), [20261228220000_phase6_ivr_ringgroups_queues_schedules/migration.sql](../prisma/migrations/20261228220000_phase6_ivr_ringgroups_queues_schedules/migration.sql)): Extended `RouteDestinationType` (`IVR`, `RING_GROUP`, `QUEUE`, `SCHEDULE`), added `RingStrategy` (`RINGALL`, `HUNT`, `MEMORYHUNT`), `QueueStrategy` (`RINGALL`, `LEASTRECENT`, `FEWESTCALLS`, `RRMEMORY`, `LINEAR`), and company-scoped models `AudioAsset`, `IvrMenu`, `IvrOption`, `RingGroup`, `RingGroupMember`, `Queue`, `QueueMember`, `BusinessSchedule`, `ScheduleWindow`, and `ScheduleHoliday`.
- **Safe Audio Conversion, Schedule/DST Engine & Route Graph Validator:**
  - [lib/audio-converter.ts](../lib/audio-converter.ts): Zero-shell pure-TypeScript WAV validator (5 MB max, 300s max, strict `RIFF`/`WAVE` magic header + MIME check, path-traversal filename sanitization) & resampler outputting Asterisk-native 8 kHz mono 16-bit PCM `.wav` and ITU-T G.711 μ-law `.ulaw` stored under opaque `prompt_<hex24>` keys mounted read-only into Asterisk (`/var/lib/asterisk/sounds/en/custom`).
  - [lib/schedule-engine.ts](../lib/schedule-engine.ts): Pure IANA timezone-aware schedule & holiday evaluator handling `America/Toronto` DST spring-forward and fall-back transitions, plus deterministic Asterisk `GotoIfTime(...)` formatter.
  - [lib/route-graph.ts](../lib/route-graph.ts) & [server/route-graph.ts](../server/route-graph.ts): Full call-flow graph validator verifying all destination/member/audio references, 3-color DFS cycle detection with exact cycle paths, and `409 CONFLICT` dependency delete guards across Extensions, IVRs, Ring Groups, Queues, Schedules, and Audio Prompts.
- **11-File Deterministic Asterisk Generator & Provisioner** ([lib/pbx-config-generator.ts](../lib/pbx-config-generator.ts), [services/pbx-agent/provisioner.ts](../services/pbx-agent/provisioner.ts), [infra/asterisk/config/extensions.conf](../infra/asterisk/config/extensions.conf), [infra/asterisk/config/queues.conf](../infra/asterisk/config/queues.conf), [docker-compose.yml](../docker-compose.yml)):
  - Added `extensions_ivr.conf`, `extensions_ringgroups.conf`, `queues_generated.conf`, `extensions_queues.conf`, and `extensions_schedules.conf`, plus `app_queue.so` live reload in `services/pbx-agent`.
  - Mounted `./storage/asterisk-sounds:/var/lib/asterisk/sounds/en/custom:ro` in Docker Compose.
- **Authorized `/api/v1/*` Routes:** `/api/v1/audio` + `/api/v1/audio/[id]`, `/api/v1/ivrs` + `/api/v1/ivrs/[id]`, `/api/v1/ring-groups` + `/api/v1/ring-groups/[id]`, `/api/v1/queues` + `/api/v1/queues/[id]`, `/api/v1/schedules` + `/api/v1/schedules/[id]` + `/api/v1/schedules/simulate`, plus updated `/api/v1/routes/inbound*` and `/api/v1/extensions/[id]` guards.
- **Enterprise UI Screens:**
  - Reusable [destination-picker.tsx](../components/pbx/destination-picker.tsx) & [server/flow-options.ts](../server/flow-options.ts)
  - **Visual IVR Flow Builder** ([/ivrs](../app/(dashboard)/ivrs/page.tsx), [ivrs-view.tsx](../components/pbx/ivrs-view.tsx))
  - **Audio Prompts Library** ([/audio](../app/(dashboard)/audio/page.tsx), [audio-view.tsx](../components/pbx/audio-view.tsx))
  - **Ring Groups** ([/ring-groups](../app/(dashboard)/ring-groups/page.tsx), [ring-groups-view.tsx](../components/pbx/ring-groups-view.tsx))
  - **Call Queues** ([/queues](../app/(dashboard)/queues/page.tsx), [queues-view.tsx](../components/pbx/queues-view.tsx))
  - **Schedules & Holidays + DST Simulator** ([/schedules](../app/(dashboard)/schedules/page.tsx), [schedules-view.tsx](../components/pbx/schedules-view.tsx))
  - Updated [Inbound Routes](../components/pbx/inbound-routes-view.tsx) & [AppShell](../components/shell/app-shell.tsx) navigation.

### Phase 6 Acceptance Gate Evidence
- `npm run db:migrate:deploy` & `npm run db:generate` — Applied `20261228220000_phase6_ivr_ringgroups_queues_schedules` cleanly.
- `npm run verify` — Passed (`eslint` 0 errors/warnings, `tsc --noEmit` 0 errors, **22/22 unit tests** including [phase6-engines.test.mts](../tests/unit/phase6-engines.test.mts), `next build` compiled all 49 routes cleanly).
- `npm run test:phase6` ([phase6-ivr-queues-schedules.test.mts](../tests/integration/phase6-ivr-queues-schedules.test.mts)) — **11/11 live checks passed** against live Asterisk 22:
  - Spoofed non-WAV audio rejected (`400`); valid 16 kHz stereo WAV converted to 8 kHz mono WAV + G.711 μ-law (`201`) and streamed via authorized `GET /api/v1/audio/[id]`.
  - Routing loop (`p6-ivr -> p6-hunt -> p6-ivr`) blocked (`400 Routing loop detected`); deleting audio attached to IVR blocked (`409 CONFLICT`).
  - Schedule simulator verified `America/Toronto` DST Spring Forward (`2026-03-08T13:30:00Z` -> `09:30 EDT` OPEN) and Fall Back (`2026-11-01T13:30:00Z` -> `08:30 EST` CLOSED).
  - Live Asterisk apply (`res_pjsip.so`, `pbx_config.so`, `app_voicemail.so`, `app_queue.so`) succeeded.
  - Live IVR call with custom uploaded greeting + RFC 4733 DTMF `'1'` routed to Ext `101`.
  - Live IVR invalid DTMF `'9'` routed to invalid fallback Ext `102`.
  - Live IVR input timeout routed to timeout fallback Ext `101`.
  - Live Ring Group (`HUNT`) received `486 Busy` on Ext `102` and fell back to Ext `101`.
  - Live Queue (`joinEmpty=false`, unavailable agent) triggered overflow cleanly to Ext `101`.
  - Live Open Schedule routed to Ext `101`; live Holiday-Closed Schedule (`America/Toronto` holiday override) routed to Ext `102`.
  - Lab baseline cleanly restored (`[101, 102]` with zero leftover test flows/prompts).
- `npm run test:viewports` — Passed live headless Chrome audit across **all 9 viewports (`320`–`2560` px) × 2 themes (Light & Dark) × 17 routes = 306 checks** with zero horizontal overflow and zero uncaught JS errors.

### Known Limitations & Risks (Phase 6)
- Audio prompt upload intentionally accepts uncompressed PCM/IEEE-float WAV (`.wav`) up to 5 MB so zero untrusted external media binaries/shell commands are executed; MP3/M4A files must be exported as WAV prior to upload (or transcoded in an isolated worker in a future enhancement).
- Queue agent pause/unpause is currently provisioned via desired config + reload (`queues_generated.conf`); real-time live queue agent pause/unpause via AMI can be layered in alongside live call controls later.

### Rollback Instructions (Phase 6)
- Runtime Asterisk config rollback: click **Rollback** on any prior `APPLIED` revision in `/extensions` (or `POST /api/v1/config/rollback`).
- Code/schema rollback: `git checkout` prior commit and rebuild (`npm run build`); take a `pg_dump` backup before reverting any database migrations.

### Next Actions (Awaiting User Approval)
Phase 6 approved by user on 2026-12-28; Phase 7 completed below.

---

## Phase 7 — Voicemail, Recordings and Reporting (Completed 2026-12-28)

### Delivered Components
- **Schema & Migration** ([prisma/schema.prisma](../prisma/schema.prisma), [20261228233000_phase7_voicemail_recordings_reporting/migration.sql](../prisma/migrations/20261228233000_phase7_voicemail_recordings_reporting/migration.sql)): Added `Company.recordingAnnouncementPrompt`, `VoicemailMessage`, `Recording`, and `RetentionJobRun` with opaque `storageId` identifiers (`vm_<hex24>`, `rec_<hex24>`) so raw filesystem paths are never exposed to clients.
- **Persistent Spool Mounts & MixMonitor Policy** ([docker-compose.yml](../docker-compose.yml), [lib/pbx-config-generator.ts](../lib/pbx-config-generator.ts), [services/pbx-agent/provisioner.ts](../services/pbx-agent/provisioner.ts)):
  - Preserved existing Phase 1 voicemail files into `./storage/asterisk-voicemail` and mounted `./storage/asterisk-monitor` for `app_mixmonitor` (zero Docker socket mounts).
  - Recording remains **disabled by default** (`recordingEnabled=false`); when explicitly enabled, Asterisk generates injection-safe `MixMonitor` filenames using `${FILTER(0-9,...)}` + optional consent announcement (`Dial(...,A(<prompt>))`).
- **Media Streaming, Retention & Reporting Engines** ([lib/media-utils.ts](../lib/media-utils.ts), [lib/reporting-engine.ts](../lib/reporting-engine.ts), [server/media-sync.ts](../server/media-sync.ts)):
  - Idempotent Asterisk voicemail (`msg*.txt` + `.wav`) and MixMonitor WAV metadata sync.
  - Strict RFC 9110 HTTP Range streaming (`206 Partial Content`, `Accept-Ranges: bytes`, `416 Range Not Satisfiable`) with canonical path-traversal checks and mandatory audit logging (`voicemail.play`, `recording.play` — both `SUCCESS` and `DENIED`).
  - Controlled retention policy runner (`DRY_RUN` and `EXECUTE`) with reclaimed-byte accounting and `RetentionJobRun` history.
  - Reconciled linked-call reporting engine (KPIs, timezone-aware daily trend, per-extension breakdown, and CSV export with formula-injection neutralization).
- **Protected `/api/v1/*` Endpoints & RBAC** ([lib/rbac.ts](../lib/rbac.ts)):
  - `/api/v1/voicemails`, `/api/v1/voicemails/[id]`, `/api/v1/voicemails/[id]/stream`
  - `/api/v1/recordings`, `/api/v1/recordings/[id]`, `/api/v1/recordings/[id]/stream`
  - `/api/v1/retention`, `/api/v1/reports/calls` (`format=json|csv`)
- **Enterprise UI Screens:**
  - **Voicemail Inbox** ([/voicemail](../app/(dashboard)/voicemail/page.tsx), [voicemail-view.tsx](../components/pbx/voicemail-view.tsx))
  - **Call Recordings & Retention Governance** ([/recordings](../app/(dashboard)/recordings/page.tsx), [recordings-view.tsx](../components/pbx/recordings-view.tsx))
  - **Call Reports & Analytics** ([/reports](../app/(dashboard)/reports/page.tsx), [reports-view.tsx](../components/pbx/reports-view.tsx))
  - Updated [AppShell](../components/shell/app-shell.tsx) sidebar with **Media & Reports** section.

### Phase 7 Acceptance Gate Evidence
- `npm run db:migrate:deploy` — Applied `20261228233000_phase7_voicemail_recordings_reporting` cleanly.
- `npm run verify` — Passed (`eslint` 0 errors/warnings, `tsc --noEmit` 0 errors, **26/26 unit tests** including [phase7-media-reporting.test.mts](../tests/unit/phase7-media-reporting.test.mts), `next build` compiled all 60 routes with zero warnings).
- `npm run test:phase7` ([phase7-voicemail-recordings-reporting.test.mts](../tests/integration/phase7-voicemail-recordings-reporting.test.mts)) — **5/5 live gates passed**:
  - Confirmed recording disabled by default (`recordingEnabled=false`); synced real Asterisk voicemail (`102/INBOX/msg0000.wav`) with opaque `storageId` (`vm_...`, zero path leakage); verified HTTP `206 Partial Content` (`1024` bytes `RIFF` WAV) and `416 Range Not Satisfiable`.
  - Verified unauthorized access denied: unauthenticated (`401`), cross-mailbox `AGENT 101 -> mailbox 102` (`403`), `AGENT` retention attempt (`403`), and `AUDITOR` voicemail access (`403`), with `voicemail.play` audit log entries verified in PostgreSQL.
  - Enabled recording + consent policy (`beep`), applied to live Asterisk, placed live SIP call `101 -> 102` producing a real MixMonitor WAV recording, verified `206 Partial Content` playback for Admin and participant `AGENT 101`, and verified `403 FORBIDDEN` for non-participant `AGENT 109`; restored default `recordingEnabled=false`.
  - Verified Retention `DRY_RUN` matched expired recording (`recordingsDeleted=0`, file untouched on disk) and Retention `EXECUTE` purged the expired file while preserving fresh recordings.
  - Verified `/api/v1/reports/calls` JSON summary and CSV export matched **24/24 reconciled PostgreSQL `CallSession` CDR/CEL records 1:1**.
- `npm run test:viewports` — Passed live headless Chrome audit across **all 9 viewports (`320`–`2560` px) × 2 themes (Light & Dark) × 20 routes = 360 checks** with zero horizontal overflow and zero uncaught JS errors.

### Known Limitations & Risks (Phase 7)
- Call recording consent announcements depend on applicable provincial/federal laws (e.g., Canadian PIPEDA / Criminal Code one-party vs. commercial privacy notice requirements); review with qualified legal advisers before enabling live recording in production.
- Retention jobs are currently triggered on-demand by `ADMIN` (via UI or `/api/v1/retention`); scheduled automatic retention execution and encrypted off-host media backups will be added in Phase 9/10.

### Rollback Instructions (Phase 7)
- Disable recording in `/settings` (already disabled by default) and apply config; or roll back Asterisk config via `/extensions` (`POST /api/v1/config/rollback`).
- Code/schema rollback: `git checkout` prior commit and rebuild (`npm run build`); take a `pg_dump` backup before reverting any database migrations.

### Next Actions (Awaiting User Approval)
Phase 7 approved by user on 2026-12-28; Phase 8 completed below.

---

## Phase 8 — Browser Softphone (Completed 2026-12-28)

### Delivered Components
- **Asterisk WebRTC Signaling, WSS TLS & ICE NAT** ([infra/asterisk/config/http.conf](../infra/asterisk/config/http.conf), [infra/asterisk/config/rtp.conf](../infra/asterisk/config/rtp.conf), [infra/asterisk/docker-entrypoint.sh](../infra/asterisk/docker-entrypoint.sh), [docker-compose.yml](../docker-compose.yml)):
  - Enabled Asterisk SIP-over-WebSocket (`ws` on `127.0.0.1:8088`, TLS `wss` on `127.0.0.1:8089` with local dev RSA-2048 cert; production uses trusted HTTPS/WSS cert via reverse proxy).
  - Kept Asterisk ARI permanently disabled (`noload => res_ari.so`) and AMI strictly loopback-private (`127.0.0.1:5038`).
  - Added dynamic `[ice_host_candidates]` NAT mapping (`<container_ip> => ${ASTERISK_EXTERNAL_IP},include_local_address`) for reliable bidirectional WebRTC ICE + DTLS-SRTP media behind Docker NAT.
- **Paired DTLS-SRTP WebRTC Extension Provisioning** ([prisma/schema.prisma](../prisma/schema.prisma), [20261228235500_phase8_webrtc_softphone/migration.sql](../prisma/migrations/20261228235500_phase8_webrtc_softphone/migration.sql), [lib/pbx-config-generator.ts](../lib/pbx-config-generator.ts), [services/pbx-agent/provisioner.ts](../services/pbx-agent/provisioner.ts)):
  - Generates paired `[<ext>-webrtc]` PJSIP endpoints (`webrtc=yes`, `dtls_auto_generate_cert=yes`, `media_encryption=dtls`, `ice_support=yes`, `rtcp_mux=yes`, `use_avpf=yes`) alongside standard desktop UDP endpoints, and dual-rings both in `extensions_internal.conf`.
- **RBAC-Protected Softphone Session API** ([lib/webrtc-config.ts](../lib/webrtc-config.ts), [app/api/v1/softphone/session/route.ts](../app/api/v1/softphone/session/route.ts), [lib/rbac.ts](../lib/rbac.ts)):
  - Issues authorized single-extension WebRTC registration credentials with `Cache-Control: no-store` and `softphone.session.issue` audit logging (`AGENT` strictly restricted to own assigned extension; `AUDITOR` denied `403`). Supports optional STUN/TURN via `.env`.
- **Dedicated Mobile-Friendly SIP.js Browser Softphone UI** ([app/(dashboard)/softphone/page.tsx](../app/(dashboard)/softphone/page.tsx), [components/pbx/softphone-view.tsx](../components/pbx/softphone-view.tsx), [components/shell/app-shell.tsx](../components/shell/app-shell.tsx)):
  - Full `sip.js` WebRTC client supporting registration, bounded automatic reconnect, mic permission check & explicit denied-mic recovery banner, microphone/speaker device selection, incoming call answer/decline, outgoing dialpad (`44px+` mobile touch targets), mute, hold/resume, in-call DTMF, blind transfer (`REFER`), live `RTCPeerConnection.getStats()` DTLS-SRTP diagnostics, clean unmount/tab-close teardown, and explicit browser limitations disclosure.

### Phase 8 Acceptance Gate Evidence
- `npm run db:migrate:deploy` — Applied `20261228235500_phase8_webrtc_softphone` cleanly.
- `npm run verify` — Passed (`eslint` 0 errors/warnings, `tsc --noEmit` 0 errors, **29/29 unit tests** including [phase8-webrtc.test.mts](../tests/unit/phase8-webrtc.test.mts), `next build` compiled all 62 routes with zero warnings).
- `npm run test:phase8` ([phase8-browser-softphone.test.mts](../tests/integration/phase8-browser-softphone.test.mts)) — **6/6 live real-Chrome gates passed**:
  - Verified ARI disabled (`404`), WSS TLS active on `127.0.0.1:8089`, and RBAC enforced (`401` unauth, `403` `AUDITOR`, `403` `AGENT` cross-extension).
  - Provisioned and verified `101-webrtc` & `102-webrtc` in live Asterisk PJSIP.
  - Real headless Chrome + `sip.js` registered to Asterisk via WebSocket (`Registered as Ext 101 (101-webrtc)`).
  - Live WebRTC call to Asterisk `*43` `Echo()` reached `Connected`, negotiated `ICE=connected`, and verified **bidirectional DTLS-SRTP RTP audio** (`tx=50 pkts`, `rx=34 pkts`) across Windows Docker Desktop NAT.
  - Clean hangup returned UI & WebRTC session to `Ready` with zero orphaned channels.
  - Simulated denied microphone (`NotAllowedError`) rendered recovery guidance cleanly with zero uncaught JS exceptions.
- `npm run test:viewports` — Passed live headless Chrome audit across **all 9 viewports (`320`–`2560` px) × 2 themes (Light & Dark) × 21 routes = 378 checks** with zero horizontal overflow and zero uncaught JS errors.

### Known Limitations & Risks (Phase 8 — Explicitly Documented)
- **Browser closed / background limitation:** Incoming calls require the `/softphone` browser tab to remain open and active. Browsers do not provide native VoIP push wake-up (Apple CallKit / Android ConnectionService); closed tabs or OS-suspended mobile browsers will not ring.
- **Local vs. Production TLS:** Local development connects over loopback `ws://127.0.0.1:8088/ws` while also exposing local self-signed `wss://127.0.0.1:8089/ws`; staging and production MUST serve the app over HTTPS and terminate trusted WSS TLS certificates (Phase 10).
- **Cross-NAT / Symmetric Firewall Networks:** Configure `WEBRTC_STUN_URLS` and a dedicated TURN relay (`WEBRTC_TURN_URL`) in `.env` for remote cellular or restrictive corporate NAT networks.

### Rollback Instructions (Phase 8)
- Set `webrtcEnabled=false` on extensions or roll back Asterisk config via `/extensions` (`POST /api/v1/config/rollback`); remove port `8088`/`8089` bindings in `docker-compose.yml` if disabling WebRTC transport.
- Code/schema rollback: `git checkout` prior commit and rebuild (`npm run build`); take a `pg_dump` backup before reverting migrations.

### Next Actions (Awaiting User Approval)
Phase 8 approved by user on 2026-12-28; Phase 9 completed below.

---

## Phase 9 — Operations and Hardening (Completed 2026-12-28)

### Delivered Components
- **Schema & Migration** ([prisma/schema.prisma](../prisma/schema.prisma), [20261228235900_phase9_operations_hardening/migration.sql](../prisma/migrations/20261228235900_phase9_operations_hardening/migration.sql)): Added `Company` quota/fraud policy fields (`storageQuotaMb`, `maxConcurrentOutbound`, `maxOutboundPerHour`, `blockInternationalDefault`), `BackupRecord`, and `SystemAlert`.
- **Encrypted Backup, Clean-Restore, Alerting, Quota & Prometheus Engines** ([lib/ops-engine.ts](../lib/ops-engine.ts), [server/operations.ts](../server/operations.ts), [scripts/restore-verify.mts](../scripts/restore-verify.mts), [scripts/load-test.mts](../scripts/load-test.mts)):
  - AES-256-GCM authenticated backup archive (`GTABKP01`) bundling PostgreSQL `pg_dump` + all Asterisk config/audio/voicemail/recording files with per-file SHA-256 integrity verification.
  - Automated clean-environment restore script restoring into isolated `gta_pbx_restore_verify` database + temp media folder without modifying live data.
  - Live alert evaluation (DB, AMI/agent outage, storage quota >=80%/95%, outbound fraud velocity, call failure spike, denied auth spike) with auto-resolution & operator acknowledgement.
  - Prometheus text exposition (`/api/v1/metrics`), storage quota enforcement on audio uploads, global `GROUP_COUNT(company_outbound)` + `blockInternationalDefault` Asterisk outbound fraud controls, strict `Content-Security-Policy` in [next.config.ts](../next.config.ts), and Linux log rotation policy ([infra/logrotate/gta-pbx-asterisk](../infra/logrotate/gta-pbx-asterisk)).
- **Protected Operations APIs & Enterprise UI:** `/api/v1/operations`, `/api/v1/backups`, `/api/v1/alerts/[id]/ack`, `/api/v1/metrics`, plus [Operations & Hardening Dashboard](/operations) ([operations/page.tsx](../app/(dashboard)/operations/page.tsx), [operations-view.tsx](../components/pbx/operations-view.tsx)).
- **Hardening & Capacity Documentation:** [docs/OPERATIONS_HARDENING.md](../docs/OPERATIONS_HARDENING.md).

### Phase 9 Acceptance Gate Evidence
- `npm run db:migrate:deploy` — Applied `20261228235900_phase9_operations_hardening` cleanly.
- `npm run verify` — Passed (`eslint` 0 errors/warnings, `tsc --noEmit` 0 errors, **32/32 unit tests** including [phase9-ops-hardening.test.mts](../tests/unit/phase9-ops-hardening.test.mts), `next build` compiled all 67 routes cleanly with zero warnings).
- `npm run test:phase9` ([phase9-hardening-and-security.test.mts](../tests/integration/phase9-hardening-and-security.test.mts)) — **7/7 security & operations gates passed**:
  - Auth (`401`) & RBAC/IDOR (`403`) verified across operations, backups, and metrics.
  - CSRF blocked forged cross-origin mutation (`403`).
  - XSS (`<script>`), SSRF (`http://169.254.169.254/...`), and Asterisk dialplan/command injection (`${SHELL(id)}`) rejected (`400`) + `CSP`/`X-Frame-Options`/`nosniff` headers confirmed.
  - Media path traversal (`..%2f..%2f.env`) blocked (`400`/`404`).
  - Zero secret leakage across `/api/v1/operations` & `/api/v1/metrics`.
  - Created live AES-256-GCM encrypted backup `bkp_20261227T204616Z_76ebe0d7` (`81,564` bytes).
  - Login brute-force throttling triggered `429 RATE_LIMITED`.
- `npm run ops:restore-verify` — **Clean-environment restore PASSED**: decrypted & verified `bkp_20261227T204616Z_76ebe0d7`, restored into clean `gta_pbx_restore_verify` DB (`companies=1, users=3, extensions=2, calls=25, voicemails=1` exact match) and verified `281/281` media/config files by SHA-256.
- `npm run ops:load-test` — **Isolated local load test measured:** `200` requests @ `20` concurrency, **`0` errors**, **`124.8 req/s`**, latencies `p50=131.4ms` / `p95=297.7ms` / `p99=333.9ms` (`gta-pbx-asterisk`: `0.51% CPU, 48.29 MiB RAM`; `gta-pbx-postgres`: `0.01% CPU, 114.7 MiB RAM`).
- `npm audit --omit=dev` — **0 critical vulnerabilities** and **0 runtime production dependency vulnerabilities** (4 build-time `prisma` CLI transitive `high` advisories documented in `docs/OPERATIONS_HARDENING.md`).
- `npm run test:viewports` — Passed live headless Chrome audit across **all 9 viewports (`320`–`2560` px) × 2 themes (Light & Dark) × 22 routes = 396 checks** with zero horizontal overflow and zero uncaught JS errors.

### Known Limitations & Risks (Phase 9)
- In-process sliding-window login rate limiter protects single-instance deployments; multi-replica SaaS deployments (Phase 11) should back rate limits with Redis/PostgreSQL.
- MFA for production admin accounts should be enabled before exposing production admin login publicly (Phase 10 staging/production checklist).
- Local backups are stored in `./storage/backups/`; production VPS (Phase 10) must replicate encrypted backups off-host to separate object storage with tested RPO/RTO.

### Rollback Instructions (Phase 9)
- Operational guardrails can be adjusted immediately via `/operations`; runtime Asterisk config can be rolled back via `/extensions` (`POST /api/v1/config/rollback`).
- Code/schema rollback: `git checkout` prior commit and rebuild (`npm run build`); restore from verified encrypted backup before reverting database migrations.

### Next Actions (Awaiting User Approval)
Upon your approval, begin **Phase 10 — VPS staging and production**:
1. Create Linux production/staging Docker Compose deployment (`docker-compose.prod.yml`), production Next.js + `pbx-agent` container Dockerfiles, Caddy reverse proxy with automatic HTTPS/WSS TLS, private management network, firewall (`ufw`) runbook, automated backup cron/systemd timer, and deployment/rollback runbooks (`docs/VPS_DEPLOYMENT_RUNBOOK.md`).
2. Keep the existing live FreePBX VPS completely untouched; prepare isolated staging deployment artifacts ready for a separate staging hostname/instance and explicit user-approved cutover window.

---

## Post-Phase 9 Bug Fix — SIP Secret Rotation & Asterisk Config Synchronization (2026-12-28)

### Root Causes Identified
1. **Unapplied draft state masked by credential modal:** `POST /api/v1/extensions/[id]/rotate-secret` previously updated only PostgreSQL (`sipSecretEncrypted`, `secretVersion`) without deploying to Asterisk, while the dashboard immediately opened the one-time credential modal without indicating that the credential was still pending Asterisk apply.
2. **Missing runtime PJSIP auth verification:** `ExtensionProvisioner.reloadAndVerify()` previously checked only `PJSIPShowEndpoints` (endpoint existence) and never verified loaded PJSIP auth objects or runtime credential hashes (`PJSIPShowAuths`) after module reload. Explicit rollback also omitted `-webrtc` and trunk endpoints from post-rollback verification.
3. **Coupled SIP & WebRTC credentials:** `[<ext>-webrtc-auth]` previously reused `sipSecretEncrypted`, preventing independent rotation of desktop SIP vs. browser WebRTC credentials.

### Implemented Fixes
- **Schema & Migration** ([prisma/schema.prisma](../prisma/schema.prisma), [20261228235950_separate_sip_webrtc_secrets/migration.sql](../prisma/migrations/20261228235950_separate_sip_webrtc_secrets/migration.sql)): Added `Extension.webrtcSecretEncrypted` and `Extension.webrtcSecretVersion` so regular SIP and browser WebRTC credentials are independently generated, encrypted (AES-256-GCM), stored, and rotated.
- **Generator & Runtime Auth Verification** ([lib/pbx-config-generator.ts](../lib/pbx-config-generator.ts), [services/pbx-agent/provisioner.ts](../services/pbx-agent/provisioner.ts)): Emits distinct `[<ext>-auth]` and `[<ext>-webrtc-auth]` credentials with SHA-256 `expectedAuths` descriptors; reloads `res_pjsip.so`, `pbx_config.so`, `app_voicemail.so`, and `app_queue.so` without restarting Asterisk; verifies both `PJSIPShowEndpoints` AND `PJSIPShowAuths` (via in-memory `timingSafeEqual` SHA-256 comparison — never logging plaintext passwords) on every apply and explicit rollback, rolling back automatically on any mismatch.
- **Rotation API & Activation Status UX** ([app/api/v1/extensions/[id]/rotate-secret/route.ts](../app/api/v1/extensions/%5Bid%5D/rotate-secret/route.ts), [app/api/v1/softphone/session/route.ts](../app/api/v1/softphone/session/route.ts), [components/pbx/extensions-view.tsx](../components/pbx/extensions-view.tsx)): Supports independent `scope: "sip" | "webrtc"` rotation and atomic rotate-apply-verify (`applyNow: true` default), reports `appliedToAsterisk: true` only after Asterisk reload + runtime auth verification succeeds, displays explicit `Active & Verified` / `Pending Apply` / `Apply Rolled Back` / `Extension Disabled` states directly inside the one-time credential modal with an inline **Apply Changes to Asterisk** button when pending, and keeps active calls preserved during reloads.

### Automated Regression Evidence
- `npm run verify` — Passed (`eslint` 0 errors/warnings, `tsc --noEmit` 0 errors, **33/33 unit tests**, `next build` clean).
- `npm run test:provisioning-sync` ([provisioning-sync-regression.test.mts](../tests/integration/provisioning-sync-regression.test.mts)) — Passed all live regression checks against PostgreSQL + `pbx-agent` + Asterisk 22:
  - Extension `101` SIP rotation applied & verified live (`200 OK` new secret, `401` old secret), explicit rollback & re-apply verified, WebRTC credential unaffected.
  - Extension `101` WebRTC rotation isolated and verified in Asterisk while regular SIP registration remained unaffected.
  - Extension lifecycle (`create`, `edit`, `disable`, `enable`, draft-only rotation + manual apply, `delete`) verified end-to-end.
  - Full provisioning pipeline verified in Asterisk runtime for SIP trunks, inbound/outbound routes, IVR, ring groups, queues, and business hours schedules.
  - Asterisk container restart (`docker compose restart asterisk`) preserved rotated SIP & WebRTC credentials (`200 OK` new secret, `401` old secret).
  - Zero plaintext SIP/WebRTC password exposure verified across list APIs, audit logs, revisions, and service logs.
- **Manual MicroSIP Registration Verification:** **Pending user confirmation** (do not mark passed until confirmed manually with MicroSIP).
