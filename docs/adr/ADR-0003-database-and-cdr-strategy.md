# ADR-0003: PostgreSQL and Durable CDR/CEL Storage Strategy

- **Status:** Accepted (Phase 0 — Schema/Compose implemented in Phases 1–3)
- **Date:** 2026-12-28
- **Scope:** Local database topology, role separation, Prisma, and Asterisk CDR/CEL durability

## Context

The local Windows development machine already runs:
- Host PostgreSQL `18.6` (`postgresql-x64-18`) listening on `0.0.0.0:5432` and `::5432`
- Existing local Docker PostgreSQL containers on ports `5433` and `5435`

Connecting a Dockerized Asterisk container to host PostgreSQL `18.6` via `host.docker.internal:5432` would require editing host `pg_hba.conf`, managing Windows Firewall inbound rules, and risking interference with existing host databases. `project.md` Section 4 explicitly advises: *"do not expose PostgreSQL publicly or use trust authentication. Prefer a dedicated Compose DB if safe host access is impractical."*

## Decision

1. **Dedicated Compose PostgreSQL 17 Container (Default Local Strategy).**
   - Run a dedicated `postgres:17-alpine` container (image already cached locally; pin exact version/digest in Phase 1 `docker-compose.yml`) with a dedicated named volume `gta_pbx_pgdata`.
   - Bind host access strictly to loopback **`127.0.0.1:5434:5432`** (verified free; does not collide with `5432`, `5433`, or `5435`).
   - Do **not** touch host PostgreSQL `18.6` or any unrelated local Docker containers.
   - Host PostgreSQL `18.6` remains supported as an optional developer override via `DATABASE_URL` in `.env` if desired, documented in `docs/LOCAL_SETUP.md`.

2. **Least-Privilege Database Roles and Schemas.**
   - `gta_pbx_admin` — bootstrap/migration owner (used only for Prisma migrations and init SQL).
   - `gta_pbx_app` — runtime role for Next.js and `services/pbx-agent`, scoped to application tables (`public` schema) plus read access to telephony ingestion tables.
   - `gta_pbx_cdr` — narrowly scoped role for Asterisk ODBC, permitted only to `INSERT` into `telephony.asterisk_cdr` and `telephony.asterisk_cel` (no read/write access to application users, sessions, secrets, or config tables).

3. **Data Modeling Conventions (Phase 2+).**
   - Prisma ORM for application schema and versioned SQL migrations in `prisma/migrations/`.
   - UUID primary keys, UTC timestamps (`timestamptz`), explicit foreign keys, tenant/company scope (`companyId`) from day one, and composite tenant + timestamp indexes for call history queries.
   - Passwords hashed with Argon2id (or scrypt); retrievable secrets (e.g., SIP credentials) encrypted with AES-256-GCM using `ENCRYPTION_KEY`.

4. **Durable CDR/CEL Ingestion (Phase 3+).**
   - Primary path: Asterisk `cdr_adaptive_odbc` and `cel_odbc` writing directly over the private Docker bridge network to `telephony.asterisk_cdr` / `telephony.asterisk_cel`.
   - Secondary durable safeguard: Asterisk `cdr_csv` local spool on a persistent volume so call records survive temporary database outages and can be reconciled via `ImportCheckpoint`.
   - Transient AMI events drive realtime UI state only and are never the sole source of truth for historical call records or billing.

## Consequences

- Zero risk to existing host PostgreSQL 18.6 or other local project containers.
- Asterisk-to-PostgreSQL ODBC traffic stays inside an isolated Docker network with no Windows Firewall or `pg_hba.conf` modifications required.
- Clean migration path to Linux VPS production with identical role separation and connection pooling.
