# GTA PBX — Master Project Specification

**Status:** Development blueprint | **Target:** Windows local development, then Linux VPS production

## 1. Mission and engineering principles
Build a professional, independent PBX management platform powered by Asterisk. Next.js is the management UI, not the telephony engine. Deliver working vertical slices, not a static dashboard or simulated production features. Start with a local single-company PBX, then introduce tenant isolation and commercial capabilities only after the core is reliable.

Existing repository root: `<repo-root>`. Next.js is already installed; Docker Desktop and PostgreSQL are available. Inspect the repository, package manager, Next.js version, Docker engine, available ports and PostgreSQL version before changing anything. Do not recreate the app, overwrite user files, reset databases, install global dependencies unnecessarily, or touch any existing live PBX VPS. Do not assume Docker or database credentials. Use a dedicated development database and least-privilege roles. Keep existing lockfiles. Prefer stable compatible releases and pin tested image versions; verify Asterisk module availability and official API documentation against the selected release.

Implement one phase at a time. At the end of each phase, run its acceptance tests, update `docs/PROJECT_STATUS.md`, list changed files, commands, known limitations and rollback instructions, and stop for approval before the next phase. Never claim an integration works without testing it. Do not use real phone numbers, trunks or paid calls without explicit approval. Do not deploy remotely until requested.

## 2. Architecture and boundaries

```mermaid
flowchart TD
  U[Browser] --> N[Next.js UI and authenticated API]
  N --> P[PostgreSQL application database]
  N --> B[Persistent Node.js PBX service]
  B --> A[Asterisk PJSIP engine]
  B --> P
  A --> C[Local SIP endpoints]
  A --> T[Optional approved SIP trunk]
  A --> R[Private recording and voicemail storage]
  B --> R
  B --> E[Authenticated realtime event stream]
  E --> U
  U -. WebRTC media and signaling in later phase .-> A
```

- Next.js App Router, TypeScript, Tailwind CSS, shadcn/ui where compatible with existing setup. Use accessible components, Zod validation, server-side authorization and consistent error responses.
- Persistent Node.js TypeScript service (Fastify or equivalent) owns AMI connections, event processing, configuration reconciliation and background jobs. Do not run persistent AMI sessions in Next.js request handlers. Use authenticated private service calls and SSE initially; WebSocket if bidirectional features require it.
- PostgreSQL with Prisma for application records, migrations and audit logs. Asterisk CDR/CEL ingestion must be independently durable. Prefer a tested ODBC integration with separate database permissions; alternatively a durable local spool and checkpointed importer. Never rely on transient AMI events alone for billing or historical calls.
- Asterisk supported LTS release with PJSIP, AMI, voicemail, queue and recording modules. ARI is optional for advanced call applications, not required for ordinary dialplan routing. AMI does not replace a configuration provisioning system.
- Docker Compose for Asterisk and supporting services. Use existing PostgreSQL locally if practical; optionally provide a dedicated container profile. Production should have reproducible images and persistent volumes. Redis is optional, not a Phase 1 dependency.
- Keep media traffic separate from management traffic. Browser telephony later uses SIP.js, secure WebSocket signaling and WebRTC media; do not proxy RTP through Next.js.

## 3. Repository layout
Adapt to existing `src/` or root App Router conventions; do not migrate to a monorepo just for aesthetics.

```text
gta-pbx/
  src/app/                 # existing Next.js routes
  src/components/          # shell, UI, PBX feature components
  src/lib/                 # auth, validation, API clients, formatting
  src/server/              # authorized application services
  services/pbx-agent/      # persistent Node.js service
  packages/contracts/      # shared event/API schemas if needed
  prisma/                  # application schema and migrations
  infra/asterisk/          # Dockerfile, templates, baseline config
  infra/compose/           # optional deployment overlays
  tests/                   # unit, integration, e2e, SIP fixtures
  docs/                    # architecture, setup, runbooks, status
  docker-compose.yml
  .env.example
  project.md
```

## 4. Local development and configuration
Suggested ports, subject to conflict checks: Next.js 3000, PBX service 4000 (loopback/private), PostgreSQL 5432 (existing), SIP UDP 5060, RTP UDP 10000–10100 for a small local lab, AMI TCP 5038 (private), ARI HTTP 8088 (private, only if needed), WSS 8089 (later, only if configured). Size RTP range for expected concurrent media sessions; these are lab defaults, not production capacity guarantees.

Windows Docker Desktop runs Linux containers via WSL2. Test host-to-container SIP and bidirectional RTP early; Docker NAT can cause one-way audio. Publish only required SIP/RTP ports for the intended test network, bind management interfaces privately, and restrict Windows firewall scope. If Docker Desktop networking is unsuitable, use a local Linux VM or WSL2 with a verified networking configuration; document the tradeoff. Container-to-host PostgreSQL may use `host.docker.internal` with a narrowly scoped database access rule; do not expose PostgreSQL publicly or use trust authentication. Prefer a dedicated Compose DB if safe host access is impractical.

Provide `.env.example` with placeholders for `DATABASE_URL`, `AUTH_SECRET`, `APP_URL`, `PBX_AGENT_URL`, `PBX_AGENT_TOKEN`, `AMI_HOST`, `AMI_PORT`, `AMI_USERNAME`, `AMI_SECRET`, `PBX_TIMEZONE`, recording storage path, and optional ARI settings. Keep real values out of Git and client bundles. Use `America/Toronto` as the suggested initial business timezone for GTA, configurable per company; store timestamps in UTC and handle DST. Default lab extensions 101 and 102 with generated unique credentials; no external dialing initially. Seed a development admin through an explicit bootstrap command with a hashed password; never ship default credentials.

Document exact tested commands for install, migration, seed, Compose startup, dev server, agent startup, logs, tests and shutdown. Typical workflow: inspect `docker version`, `docker compose version`, `node -v`, existing package scripts; start dependencies with Compose; run the existing package manager's install and migration commands; start agent and UI. Never run destructive database reset or `docker compose down -v` automatically.

## 5. Product UI and navigation
Brand: GTA PBX. Professional responsive business UI, restrained neutral palette, accessible light/dark modes, desktop sidebar and mobile drawer. No decorative charts with fake metrics in live mode. Show loading, empty, disconnected, stale and permission-denied states. Every action has validation and feedback. Destructive changes require confirmation. Display timezone and data freshness.

| Screen | Required capabilities |
|---|---|
| Overview | Active calls, registered endpoints, inbound/outbound counts, missed calls, queue status, health, recent calls; explicit metric definitions |
| Live calls | Channel/linked call grouping, state, duration, direction, endpoint; later authorized hangup/transfer with audit |
| Extensions | Number, display name, registration/contact state, voicemail, caller ID, permissions; credential rotation |
| Trunks | Provider configuration, registration/reachability, inbound DID mapping, allowed outbound routes, masked secrets |
| Inbound routes | DID matching, priority, fallback destination, business hours |
| Outbound routes | Explicit patterns, normalization, trunk priority, authorization, cost controls |
| IVR | Audio prompt, DTMF options, timeout/invalid fallback, preview and validation |
| Ring groups | Members, strategy, timeout, fallback |
| Queues | Agents, pause/login state, strategy, wait limits, announcements, overflow |
| Business hours | Weekly schedule, holidays, timezone, open/closed destinations, overrides |
| Voicemail | Mailbox, unread status, authorized playback/download, retention |
| Recordings | Search, protected streaming/download, policy, retention, audit |
| Call history | Filter, pagination, disposition, duration, linked legs, CSV export |
| Web phone | Register, dial, answer, reject, hold, mute, DTMF, transfer where supported |
| Users and roles | Admin, manager, agent, auditor; scoped permissions |
| Settings | Company, timezone, audio, retention, security, system health |
| Audit log | Actor, operation, target, result, time, correlation ID; redact secrets |

## 6. Data model
Use UUIDs for application entities, UTC timestamps, explicit foreign keys, indexes and unique constraints. Keep company scope from the beginning even in single-company mode. Suggested models:

- Company, User, Membership, Role/Permission, Session; unique membership per user/company.
- Extension, Endpoint, Trunk, DID, InboundRoute, OutboundRoute, RoutePattern, Destination; unique extension number within company. SIP identifiers must also be unique within the actual Asterisk instance.
- IVR, IVROption, AudioAsset, RingGroup, RingGroupMember, Queue, QueueMember, BusinessSchedule, Holiday, Mailbox.
- CallSession (linkedid plus PBX instance identity), CallLeg (uniqueid plus instance), CallEvent, Recording, VoicemailMessage, ImportCheckpoint. Track start/answer/end, disposition, direction, normalized numbers, billable seconds, and source metadata. Do not treat every CDR leg as a distinct customer call.
- ConfigRevision, ConfigApplyJob, AuditLog, SystemHealth, Notification; include desired/applied version and failure reason.
- Later: PBXInstance, TenantQuota, UsageLedger, Plan, Subscription, Invoice. Use decimal money and currency codes, not floating-point prices.

Secrets are encrypted with a separately managed key where retrieval is required; passwords are hashed. Never expose SIP secrets in list APIs or logs. Recording metadata stores opaque storage identifiers, not user-controlled filesystem paths. Use tenant-scoped indexes for time-based call queries and pagination.

## 7. API and realtime contracts
Version management API under `/api/v1`. Example endpoints: `GET /overview`, `/health`, `/calls`, `/calls/live`, `/extensions`, `/trunks`, `/recordings`, `/voicemails`; `POST /extensions`, `/config/validate`, `/config/apply`, `/config/rollback`; PATCH/DELETE resources with permission checks and dependency validation. Add endpoints only as corresponding features become functional. Use cursor pagination for large call/event lists, allowlisted filters, structured error codes, request IDs and idempotency keys for mutations that can be retried. Apply optimistic concurrency via revision/version checks.

Realtime envelope: `{version, eventId, instanceId, companyId, type, occurredAt, correlationId, payload}`. Events include endpoint status, call started/answered/ended, queue state, voicemail update, config apply status and health. Normalize AMI events, deduplicate, reconnect with bounded backoff, resnapshot live channels/endpoints after reconnect, and mark stale state visibly. Authorize every stream and filter events server-side. Never expose raw AMI to browsers. Use heartbeat and reconnect behavior; durable historical data comes from CDR/CEL reconciliation.

## 8. Configuration provisioning and call routing
Own a dedicated Asterisk lab instance; never write FreePBX-managed configuration. Maintain version-controlled baseline config plus generated include files for PJSIP, dialplan, queues and voicemail. Validate typed desired state, reject arbitrary dialplan expressions, newlines and unsafe identifiers, enforce references, detect routing loops, and generate deterministic configuration from templates. Do not concatenate untrusted input into shell commands or Asterisk CLI commands.

Apply workflow: save draft -> validate -> acquire instance lock -> snapshot previous known-good config -> stage generated files -> atomically publish files -> reload only necessary modules -> inspect errors and verify expected resources -> mark applied or restore prior config. Asterisk has no universal offline validator for every configuration; use a staging instance and post-reload verification rather than claiming syntax checks guarantee success. Record revision hash, actor and outcome. Keep desired state distinct from applied state. Handle partial reload failure and document recovery. Avoid disruptive restarts; test whether each reload affects active calls. Never provide arbitrary command execution through the UI.

Call flow: inbound DID -> schedule -> IVR/ring group/queue/extension/voicemail -> explicit fallback. Outbound: authenticated endpoint -> permission class -> allowlisted number normalization/pattern -> approved trunk -> disposition. Local calls must work without internet or a trunk. Default deny external, premium and international routes until explicitly configured. Prevent unauthenticated SIP calls and arbitrary forwarding. Emergency calling is not supported by the lab; production requires provider-supported emergency routing and location verification before offering that service. Do not market the lab as a replacement for emergency phone service.

## 9. Implementation roadmap and acceptance gates

### Phase 0 — Audit and foundation
Inspect repository and environment; create architecture decision records, `.env.example`, local setup docs, status tracker, and a non-destructive plan. Verify supported Asterisk image/build and modules. Establish lint, typecheck, test and build scripts. **Gate:** existing Next.js still runs, versions/ports documented, no live server changes.

### Phase 1 — Local telephony lab
Build pinned Asterisk container, persistent configuration/storage, private AMI user, dedicated DB connection if needed. Configure PJSIP extensions 101/102, internal-only dialplan, test voicemail. Use two SIP clients such as MicroSIP/Zoiper with unique credentials. **Gate:** both register, call each other, two-way audio, answer/reject/hangup, voicemail retrieval; restart preserves config. Capture sanitized evidence. Resolve NAT before moving on.

### Phase 2 — Application shell and authentication
Implement database migrations, bootstrap admin, login/logout, session protection, RBAC, sidebar, responsive UI, settings and health page. Roles: admin full configuration; manager scoped reports/operations; agent own calls/mailbox; auditor read-only authorized records. **Gate:** unauthorized requests fail server-side, session expiry works, protected pages and database migrations tested.

### Phase 3 — Read-only PBX integration
Persistent AMI adapter, initial status snapshot, event normalization, reconnect, CDR/CEL ingestion and reconciliation, live calls and overview. Define answered/missed/abandoned metrics; count linked calls rather than blindly counting legs. **Gate:** real local calls update dashboard, restart/reconnect recovers, duplicate events do not duplicate call history, disconnected status is visible.

### Phase 4 — Extension provisioning
Implement typed extension CRUD, credential rotation, generated config revisions, validation, apply jobs, rollback and audit. Restrict deletion if referenced; no raw CLI UI. **Gate:** create extension 103 through UI, register and call; invalid configuration rejected; injected apply failure restores known-good state; existing calls checked during reload.

### Phase 5 — Routing and trunk management
Implement inbound/outbound routes, trunk profiles, DID mappings, caller ID policy, route permissions and simulated trunk fixtures. Use local SIP peer or test context for inbound/outbound validation; external provider testing only after explicit approval. **Gate:** deterministic route selection, denied unauthorized destinations, fallback tested, secrets masked, no unexpected paid calls.

### Phase 6 — IVR, ring groups, queues and schedules
Implement audio uploads with size/type validation, safe conversion, IVR options, queue agents, ring strategies, holidays and timezone-aware business hours. Add route graph validation. **Gate:** local test calls exercise DTMF, timeout, invalid selection, busy/no-answer, queue overflow and open/closed schedule including DST edge cases.

### Phase 7 — Voicemail, recordings and reporting
Integrate actual voicemail and recording metadata; protected media streaming with range support, access auditing, retention jobs and export. Recording disabled by default until policy is set. Use configurable announcements/consent workflows; verify applicable laws before live recording. **Gate:** authorized playback, unauthorized access denied, retention dry-run and deletion verified, call reports match test CDR/CEL records.

### Phase 8 — Browser softphone
Use SIP.js with PJSIP WebRTC endpoint configuration, trusted HTTPS/WSS, DTLS-SRTP, ICE and appropriate STUN/TURN when needed. Handle microphone permission, device selection, registration, incoming call, hold, mute, DTMF and transfer as supported. Browser closed/background limitations must be documented; do not promise native push behavior. **Gate:** two-way audio across supported browsers and networks, denied mic handled, reconnect and call cleanup verified. No public AMI/ARI exposure.

### Phase 9 — Operations and hardening
Add backup/restore, audit review, health alerts, metrics, rate limits, dependency checks, log rotation, storage quotas, fraud controls and load testing. Validate authentication, CSRF, XSS, SSRF, injection, IDOR and media path traversal defenses. **Gate:** restore into a clean environment, test unauthorized access, document measured capacity and resource use; no unresolved critical security findings before production.

### Phase 10 — VPS staging and production
Create Linux Compose deployment, reverse proxy, HTTPS, private management network, restricted firewall, persistent volumes, backup schedule and runbooks. Validate public IP/NAT and RTP, provider-specific trunk settings, DNS and TLS. Keep existing live PBX separate; use a new staging hostname/instance and approved cutover window. **Gate:** staging smoke tests, rollback rehearsal, approved real trunk test, monitoring and recovery verified; production deployment only with user approval.

### Phase 11 — Commercial multi-company SaaS (future)
Choose isolation architecture explicitly: dedicated Asterisk instance per tenant is preferred initially for stronger separation; shared instance requires strict context, endpoint, media and routing isolation. Implement tenant-scoped authorization, per-instance credentials, quotas, usage ledger, billing and onboarding. Do not rely on UI filtering for isolation. **Gate:** cross-tenant negative tests for every API/event/media route, tenant routing isolation, accurate usage reconciliation, billing sandbox and fraud tests. No commercial launch until legal/provider requirements are reviewed.

## 10. Security and operational requirements
- Private AMI/ARI/DB/agent endpoints; minimal AMI read/write permissions per phase. Separate read-only monitoring from provisioning privileges. Secure service identity, rotate secrets and avoid Docker socket mounts in web containers.
- Strong session cookies, CSRF protection where applicable, password hashing, login throttling, MFA before production admin access, server-side RBAC, safe validation, restrictive CORS and security headers.
- SIP authentication, strong unique credentials, provider IP restrictions where feasible, rate limiting and abuse monitoring. Outbound destination allowlists, concurrency/spend limits and alerting. Treat toll fraud as a production-critical risk.
- TLS for web and supported signaling, SRTP where supported. Do not claim end-to-end encryption across PSTN trunks. Restrict recording and voicemail access, encrypt backups, redact sensitive numbers where appropriate, and document retention/deletion.
- Avoid privileged containers; use minimal Linux capabilities, non-root processes where compatible, pinned dependencies and image scans. Never put real secrets or customer recordings in Git or test fixtures.
- Canadian deployment: review privacy, recording consent, data residency/transfer, emergency calling and provider obligations with qualified advisers. This specification is not legal compliance certification.

## 11. Testing strategy
Unit: dial pattern normalization, routing graph, schedules/DST, role checks, metric aggregation, config generation. Integration: PostgreSQL migrations, AMI adapter reconnect, CDR/CEL ingestion, revision apply/rollback, protected media. E2E: Playwright login, extension creation, dashboard and reporting. Telephony: two real SIP clients and optional SIPp lab fixtures; test registration, audio both ways, busy, no answer, DTMF, voicemail, queue, transfer, restart. Security: tenant/role bypass, injection, unsafe upload, path traversal, brute-force throttling and secret leakage. Resilience: disconnect AMI, stop DB, fill test storage safely, restart agent, failed reload and backup restore. Load test only isolated lab/staging with explicit limits; record actual results, not invented capacity claims.

## 12. Deployment and maintenance checklist
Production Linux VPS with Docker Compose, reverse proxy (Caddy/Nginx), HTTPS certificates, DNS, firewall, persistent DB/config/media volumes and separate backup storage. Start sizing from measured local/staging load; concurrent calls, transcoding and recording dominate telephony resource use. Publish only necessary SIP/RTP and HTTPS/WSS ports; management ports remain private. Verify external signaling/media addresses and provider ACLs. Avoid assuming Windows lab networking maps directly to Linux production.

Back up PostgreSQL, applied config revisions, audio assets, recordings/voicemail per policy and encryption keys securely. Test restores and define RPO/RTO with owner. Monitor registration, call failure rates, queue waits, disk, DB, agent connection and certificate expiry. Document upgrade order, migration compatibility and rollback; do not blindly roll back database schemas. Maintain a staging environment and change log. Do not overwrite the existing VPS FreePBX installation.

## 13. Definition of done and handoff
Each phase requires passing lint/typecheck/build and relevant tests, updated setup and architecture docs, verified real behavior, sanitized logs, migration/rollback notes, and a list of remaining risks. `docs/PROJECT_STATUS.md` must record phase, date, completion evidence, commands, decisions, blockers and next actions. Keep `project.md` as the master scope; update it only for approved scope changes. No placeholders presented as completed functionality. If a tool, credential, Docker permission or network access is missing, stop the affected operation and report the exact blocker; continue only safe independent tasks.

## 14. First instruction to the coding agent
Read this entire file. Inspect the existing repository and local environment read-only. Produce a concise Phase 0 plan, identify conflicts and propose the Asterisk version/build and database strategy. Then implement Phase 0 only, run verification, update documentation and stop for approval. Do not start Phase 1 automatically. Do not access or modify the live VPS.

## Additional Requirement — Premium UI/UX & Responsive Design

Alongside all requirements defined in `project.md`, follow these mandatory design and user experience guidelines throughout the development of GTA PBX.

### 1. Design Direction

- Build a premium, modern, professional enterprise SaaS dashboard.
- Take design inspiration from Linear, Stripe Dashboard, Vercel, and modern cloud management platforms.
- Avoid outdated FreePBX-style interfaces, generic admin templates, and typical AI-generated dashboard designs.
- Use clean typography, balanced spacing, subtle borders, consistent icons, and a well-defined visual hierarchy.
- Avoid excessive gradients, shadows, rounded corners, oversized headings, and unnecessary decorative elements.
- Use Geist or Inter as the primary font.
- Create a consistent visual identity for GTA PBX.
- Support both light and dark themes, with persistent user preferences.

### 2. Dashboard Layout

- Collapsible sidebar with logically grouped navigation.
- Clean top navigation with breadcrumbs, notifications, user profile, and system status.
- Real-time call statistics and interactive analytics charts.
- Active call monitoring with live status indicators.
- Quick access to extensions, recordings, voicemail, and PBX settings.
- Well-designed tables with search, filtering, sorting, pagination, and bulk actions where appropriate.
- Consistent page layouts across all modules.
- Professional login and authentication pages.

### 3. Fully Responsive Design

The entire application must be responsive and optimized for:

- Desktop monitors, including 1080p, 1440p, and ultrawide displays.
- Laptops and smaller desktop screens.
- Tablets in portrait and landscape orientation.
- Mobile devices, starting from 320px screen width.

On mobile devices:

- Convert the sidebar into a collapsible navigation drawer.
- Reorganize dashboard cards and charts naturally.
- Ensure tables remain usable through responsive layouts or contained horizontal scrolling.
- Make forms, dialogs, dropdowns, and settings fully mobile-friendly.
- Provide appropriate touch targets.
- Prevent overlapping elements, clipped content, and page-level horizontal overflow.
- Ensure the browser-based softphone has a dedicated, mobile-friendly interface.

### 4. UI Components and Design System

Use Tailwind CSS, shadcn/ui, Lucide icons, and Recharts where appropriate.

Create a reusable design system covering:

- Buttons and input fields
- Cards and statistics widgets
- Data tables
- Dialogs and confirmation modals
- Dropdowns and tooltips
- Tabs and navigation
- Status indicators
- Toast notifications
- Loading skeletons
- Empty states
- Error states
- Charts and analytics

Use shared design tokens for colors, spacing, typography, borders, and component sizing. Do not create inconsistent page-specific styling.

### 5. PBX-Specific User Experience

- Make complex telephony configurations understandable to non-technical users.
- Provide helpful descriptions and tooltips for SIP, extensions, trunks, routes, IVR, and other technical settings.
- Use guided forms for complex configurations.
- Provide a visual IVR flow builder when implementing the IVR module.
- Clearly distinguish available, ringing, busy, offline, and unregistered extensions.
- Show real-time connection and PBX service status.
- Make configuration validation, deployment progress, errors, and rollback actions clearly visible.
- Require confirmation before destructive or service-impacting actions.

### 6. Performance and Accessibility

- Keep animations subtle, smooth, and purposeful.
- Avoid unnecessary dependencies and expensive visual effects.
- Optimize rendering for frequently updated real-time call information.
- Prevent full-page refreshes for live dashboard updates.
- Support keyboard navigation, accessible labels, visible focus states, sufficient contrast, and reduced-motion preferences.
- Target WCAG 2.2 AA accessibility standards.

### 7. Mandatory Design Quality Checks

Before completing any frontend module, test it at the following viewport widths:

320px, 375px, 390px, 768px, 1024px, 1280px, 1440px, 1920px, and 2560px.

Verify both light and dark themes, loading states, empty states, error states, and populated states.

Do not consider a feature complete simply because its backend functionality works. Its interface must also be polished, responsive, accessible, and consistent with the GTA PBX design system.

Treat these UI/UX requirements as permanent project requirements alongside `project.md`. Record them in the project documentation so they are preserved across future development phases and AI coding sessions.

Do not change the existing development phase order solely to implement the UI. Establish the design system during the appropriate frontend phase and apply it consistently throughout the project.

The final product should look and feel like a professionally developed commercial PBX SaaS platform, not a personal development project or a generic admin dashboard.