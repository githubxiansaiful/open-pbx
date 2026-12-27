# GTA PBX — Architecture & Phased Plan

> Master scope lives in [project.md](../project.md). Detailed technical choices are recorded in [docs/adr/](./adr/).

## 1. System Boundaries

GTA PBX separates management UI concerns from stateful telephony control and media transport:

```mermaid
flowchart TD
  U["Browser (Desktop & Mobile)"] --> N["Next.js 16 App Router UI & /api/v1"]
  N --> P["PostgreSQL 17 (App Schema & Audit)"]
  N --> B["Persistent Node.js Service (services/pbx-agent)"]
  B --> A["Asterisk 22.12.0 LTS (PJSIP / AMI / Media)"]
  B --> P
  A --> P
  A --> C["Local SIP Endpoints (Lab: 101, 102)"]
  A --> T["Approved SIP Trunks (Phase 5+)"]
  A --> R["Private Recording & Voicemail Storage"]
  B --> R
  B --> E["Authenticated SSE Realtime Stream"]
  E --> U
  U -. "Phase 8: SIP.js WSS + WebRTC DTLS-SRTP" .-> A
```

### Non-Negotiable Boundaries
- **Next.js (`app/`)** is the authenticated management UI and API layer (`/api/v1/*`). It never opens persistent AMI connections, invokes raw Asterisk CLI commands, or proxies RTP audio.
- **Persistent Node.js Service (`services/pbx-agent/`)** owns AMI connectivity, snapshot/reconnection recovery, event normalization, authenticated SSE fanout, deterministic configuration generation/reconciliation, and background jobs.
- **Asterisk (`infra/asterisk/`)** is a dedicated, self-managed Asterisk `22.12.0` LTS instance. GTA PBX never reads or modifies FreePBX-managed files or any existing live VPS.
- **PostgreSQL (`prisma/` + ODBC)** stores UUID-keyed, UTC-timestamped, company-scoped application records and durable CDR/CEL tables under separate least-privilege database roles (`gta_pbx_app` and `gta_pbx_cdr`).
- **Private Media Storage (`storage/`)** keeps recordings, voicemails, and audio assets strictly outside `public/` and serves authorized requests via opaque IDs with HTTP range support and audit logging.

## 2. Repository Structure (Adapted to Root `app/`)

The repository preserves Create Next App's root `app/` layout (`@/*` -> `./*`) without unnecessary monorepo restructuring:

```text
gta-pbx/
  app/                     # Next.js 16.5.3 App Router pages, layouts, /api/v1/*
  components/              # Design system primitives, shell, PBX modules (Phase 2+)
  lib/                     # Validation (Zod), auth/session helpers, API clients (Phase 2+)
  server/                  # Server-only DAL & authorized services (Phase 2+)
  services/pbx-agent/      # Persistent Node.js Fastify AMI/config service (Phase 3+)
  packages/contracts/      # Shared REST/realtime Zod schemas (Phase 3+)
  prisma/                  # Prisma schema, SQL migrations, explicit bootstrap seed (Phase 2+)
  infra/asterisk/          # Pinned Asterisk 22.12.0 Dockerfile, templates, baseline config (Phase 1+)
  infra/compose/           # Production/staging Compose overlays (Phase 10)
  tests/                   # Unit, integration, E2E, and SIP lab fixtures
  docs/                    # Architecture, ADRs, local setup, runbooks, PROJECT_STATUS.md
  docker-compose.yml       # Local lab stack (Phase 1+)
  .env.example             # Environment variable template (tracked in Git)
  project.md               # Master project specification
```

## 3. Architecture Decision Records

- [ADR-0001: System Architecture and Repository Layout](./adr/ADR-0001-architecture-and-layout.md)
- [ADR-0002: Asterisk 22.12.0 LTS Build and Module Strategy](./adr/ADR-0002-asterisk-build-and-modules.md)
- [ADR-0003: PostgreSQL and Durable CDR/CEL Storage Strategy](./adr/ADR-0003-database-and-cdr-strategy.md)
- [ADR-0004: Local Lab Networking, Port Allocation, and Windows WSL2 NAT Strategy](./adr/ADR-0004-local-networking-and-ports.md)
- [ADR-0005: Enterprise UI/UX Design System and Responsive Quality Governance](./adr/ADR-0005-ui-ux-design-system.md)

## 4. Permanent UI/UX Governance Summary

Full details are preserved in [ADR-0005](./adr/ADR-0005-ui-ux-design-system.md) and [project.md](../project.md):
- Commercial enterprise SaaS direction inspired by Linear, Stripe Dashboard, and Vercel (never FreePBX-style clutter or fake metrics).
- Geist / Geist Mono typography, persistent light and dark modes, Tailwind CSS v4 semantic tokens, shadcn/ui, Lucide icons, and Recharts (real data only).
- Full WCAG 2.2 AA accessibility and responsive support from `320px` mobile to `2560px` ultrawide.
- Every frontend module (Phase 2+) must pass verification across `320`, `375`, `390`, `768`, `1024`, `1280`, `1440`, `1920`, and `2560` px viewports in both light and dark modes across loading, empty, error/disconnected, and populated states.

## 5. Non-Destructive Phased Delivery Plan

Each phase ends at an explicit acceptance gate with updated `docs/PROJECT_STATUS.md` and requires user approval before starting the next phase:

| Phase | Scope | Primary Gate |
| --- | --- | --- |
| **Phase 0** | Audit, ADRs, `.env.example`, docs, baseline scripts | Existing Next.js runs; versions/ports documented; zero destructive changes |
| **Phase 1** | Pinned Asterisk `22.12.0` Docker lab + dedicated Compose Postgres + extensions `101`/`102` + voicemail | Two real SIP clients register, call with two-way audio, answer/reject/hangup, retrieve voicemail; restart preserves config |
| **Phase 2** | Prisma migrations, explicit bootstrap admin, auth/RBAC, enterprise design system, responsive shell, settings & health | Server-side authz enforced; session expiry verified; responsive & theme gates pass |
| **Phase 3** | Persistent `pbx-agent`, AMI read-only monitor, SSE stream, ODBC CDR/CEL + reconciliation, live calls & overview | Real calls update live dashboard; reconnect recovers; no duplicate call history; disconnected state visible |
| **Phase 4** | Typed extension CRUD, credential rotation, deterministic config revisions, staged apply/rollback, audit | Create extension `103` in UI, register & call; invalid config rejected; injected failure rolls back cleanly |
| **Phase 5** | Trunks, DIDs, inbound/outbound routes, caller ID policy, simulated trunk fixtures | Deterministic routing; unauthorized destinations denied; secrets masked; no unintended paid calls |
| **Phase 6** | Audio uploads/conversion, IVR flow builder, ring groups, queues, schedules/holidays/DST | Local test calls verify DTMF, timeouts, overflow, and DST schedule transitions |
| **Phase 7** | Voicemail & recordings metadata, protected range streaming, retention jobs, CDR reports & CSV export | Authorized playback; unauthorized denied; retention dry-run & deletion verified |
| **Phase 8** | SIP.js browser softphone over HTTPS/WSS + DTLS-SRTP + ICE (desktop + mobile) | Two-way WebRTC audio, mic denial handling, reconnect cleanup; no public AMI/ARI |
| **Phase 9** | Backup/restore, security hardening, fraud controls, rate limiting, load testing | Clean restore verified; negative security tests pass; measured resource metrics recorded |
| **Phase 10** | Linux VPS staging & production Compose, reverse proxy TLS, firewall, cutover runbook | Staging smoke test, rollback rehearsal, approved trunk test; zero impact on existing VPS |
| **Phase 11** | Multi-company SaaS isolation, quotas, usage ledger, billing sandbox | Cross-tenant negative tests pass across API, SSE, media, and dialplan |

## 6. Safety Guardrails

- Never access, scan, or modify the existing live FreePBX VPS.
- Never modify or reset existing host PostgreSQL (`5432`) or unrelated local Docker containers.
- Never run `docker compose down -v` or destructive database resets automatically.
- Never place real phone numbers, SIP credentials, or customer recordings in Git or test fixtures.
- Never make external/paid calls or configure production trunks without explicit user approval.
