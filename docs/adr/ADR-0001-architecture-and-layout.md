# ADR-0001: System Architecture and Repository Layout

- **Status:** Accepted (Phase 0)
- **Date:** 2026-12-28
- **Scope:** Core boundaries, Next.js 16 conventions, and directory layout

## Context

GTA PBX is an independent Asterisk-powered PBX management platform starting in a Windows local development lab and targeting Linux VPS production. The existing repository was scaffolded with Next.js `16.5.3`, React `19.3.1`, Tailwind CSS `4.3.3` (`@tailwindcss/turbopack`), TypeScript `^5`, and ESLint `^10`, using the **root `app/` directory** (rather than `src/app/`) with `@/*` mapped to `./*`.

`next.config.ts` also enables Next.js 16 `cacheComponents: true` and `partialPrefetching: true`.

## Decision

1. **Preserve root App Router layout.** We will keep `app/` at the repository root and place supporting application folders alongside it rather than migrating to `src/` or introducing a monorepo workspace tool prematurely:
   - `app/` — Next.js App Router pages, layouts, and `/api/v1/*` route handlers
   - `components/` — design system primitives, shell, and PBX feature components
   - `lib/` — validation schemas (Zod), formatting, auth/session helpers, private API clients
   - `server/` — server-only Data Access Layer (DAL) and authorized domain services
   - `services/pbx-agent/` — persistent Node.js TypeScript service (Fastify) owning AMI connections, event normalization, SSE stream, config reconciliation, and background jobs
   - `packages/contracts/` — shared Zod/TypeScript schemas for REST and realtime event envelopes (added when Phase 3 introduces cross-service contracts)
   - `prisma/` — PostgreSQL schema, migrations, and explicit bootstrap seed
   - `infra/asterisk/` — pinned Asterisk Dockerfile, templates, and baseline configuration
   - `infra/compose/` — optional deployment overlays (e.g., Linux VPS production)
   - `tests/` — unit, integration, e2e, and SIP lab test fixtures
   - `docs/` — architecture, ADRs, local setup, runbooks, and `PROJECT_STATUS.md`

2. **Strict Telephony Engine Boundary.** Next.js is strictly the management UI and authenticated BFF/API layer. Next.js route handlers must never maintain persistent AMI sockets, execute raw Asterisk CLI commands, or proxy RTP media.

3. **Next.js 16 Cache Components Compatibility.** Because `cacheComponents: true` is active in `next.config.ts`, every authenticated Server Component reading `cookies()` or `headers()` must sit inside a `<Suspense>` boundary and follow the Data Access Layer pattern (`use cache: private` or uncached dynamic request reads behind `<Suspense>`), per `node_modules/next/dist/docs/app/guides/authentication-with-cache-components.md`.

4. **Package Manager Discipline.** Keep `npm` and preserve `package-lock.json`. Avoid installing global dependencies or unvetted runtime libraries.

## Consequences

- Zero disruption to the existing Next.js 16.5.3 baseline (`lint`, `typecheck`, `build` work immediately).
- Clear separation between short-lived Next.js HTTP requests and long-lived AMI/reconciliation processes in `services/pbx-agent`.
- Contributors must account for `cacheComponents: true` when building Phase 2 authentication and Phase 3+ live dashboards.
