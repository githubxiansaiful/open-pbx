# ADR-0004: Local Lab Networking, Port Allocation, and Windows WSL2 NAT Strategy

- **Status:** Accepted (Phase 0 — Verified live in Phase 1)
- **Date:** 2026-12-28
- **Scope:** Host port conflict resolution and Windows Docker Desktop SIP/RTP networking

## Context

Read-only port auditing on this Windows 11 host (`10.0.26300`, WSL2 `docker-desktop`) revealed active conflicts with the initial suggested ports in `project.md`:

| Port / Range | Protocol | Conflict Detected on Host | Owning Process |
| --- | --- | --- | --- |
| `5060`, `5061` | TCP & UDP | Occupied on `0.0.0.0` | Local SIP softphone (`MicroSIP`) |
| `10010–10012` | UDP | Occupied on `127.0.0.1` | Host graphics/overlay services |
| `5432` | TCP | Occupied on `0.0.0.0` / `::` | Host PostgreSQL |
| `5433` | TCP | Occupied on `0.0.0.0` / `::` | Existing local Docker Postgres container |
| `5435` | TCP | Occupied on `127.0.0.1` | Existing local Docker Postgres container |

## Decision

1. **Conflict-Free Local Lab Port Map** (all verified free on 2026-12-28, configurable via `.env`):

| Service | Protocol | Local Lab Bind | Production Linux VPS Target | Exposure |
| --- | --- | --- | --- | --- |
| Next.js Web UI / API | TCP | `127.0.0.1:3000` (or `localhost:3000`) | Behind reverse proxy (`443`) | Local / Reverse Proxy |
| `services/pbx-agent` | TCP | `127.0.0.1:4000` | Private Docker network only | Private |
| Dedicated Postgres 17 | TCP | `127.0.0.1:5434` | Private Docker network only | Private |
| Asterisk AMI | TCP | `127.0.0.1:5038` | Private Docker network only | Private |
| Asterisk SIP (PJSIP) | UDP | `5062` (`ASTERISK_SIP_PORT`) | `5060/udp` (and TLS `5061/tcp`) | Lab / Approved SIP ACL |
| Asterisk RTP Media | UDP | `10200–10300` (`ASTERISK_RTP_START`–`END`) | Sized for capacity (e.g., `10000–20000`) | Lab / Media |
| Asterisk ARI (optional) | TCP | `127.0.0.1:8088` (disabled) | Private Docker network only | Private |
| Asterisk WSS (Phase 8) | TCP | `127.0.0.1:8089` (disabled) | Reverse proxy TLS (`443`/`8089`) | Phase 8+ only |

2. **Windows Docker Desktop / WSL2 SIP & RTP NAT Handling.**
   - Docker Desktop on Windows runs containers inside a WSL2 Linux VM with NAT between Windows host and containers. Naive SIP/SDP advertisements often embed the container's internal bridge IP (`172.x.x.x`), causing one-way or zero audio.
   - In Phase 1, PJSIP transport configuration will explicitly set `local_net`, `external_media_address`, and `external_signaling_address` (targeting `127.0.0.1` for host-local SIP clients or the Windows LAN IP for LAN softphones), plus `rtp_symmetric=yes`, `force_rport=yes`, and `rewrite_contact=yes` on lab endpoints.
   - Softphones running on the same Windows host (e.g., two MicroSIP instances for extensions `101` and `102`) will use distinct random/ephemeral local SIP ports so they do not conflict with each other or with Asterisk on `5062`.
   - Phase 1 Gate requires verified two-way RTP audio between extensions `101` and `102`. If Docker Desktop port-publishing introduces unacceptable UDP latency or NAT instability, we will document and fall back to running Asterisk directly inside a dedicated WSL2 Linux distribution or local Linux VM before advancing to Phase 2.

3. **Firewall & Security Scope.**
   - Management ports (`4000`, `5038`, `5434`, `8088`) bind strictly to `127.0.0.1`.
   - Never publish Asterisk AMI or PostgreSQL on `0.0.0.0`.
   - Windows lab networking assumptions will not be copied blindly into Phase 10 Linux VPS production.

## Consequences

- Zero conflicts with existing running applications (local SIP softphones, host PostgreSQL, or other Docker projects).
- Early visibility into WSL2 NAT behavior before any upper-layer application code is coupled to Asterisk.
