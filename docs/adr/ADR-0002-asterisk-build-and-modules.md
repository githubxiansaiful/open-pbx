# ADR-0002: Asterisk 22.12.0 LTS Build and Module Strategy

- **Status:** Accepted (Phase 0 — Build implemented in Phase 1)
- **Date:** 2026-12-28
- **Scope:** Asterisk release selection, Docker image strategy, and module verification

## Context

GTA PBX requires a supported Asterisk LTS release with PJSIP, AMI, voicemail, queues, recording, and durable CDR/CEL support, plus a clean upgrade path to WebRTC (DTLS-SRTP / WSS) in Phase 8. Third-party prebuilt Asterisk Docker images are frequently unmaintained, unpinned, or missing ODBC/SRTP modules.

Official Asterisk LTS release status audited on 2026-12-28 via `github.com/asterisk/asterisk/releases` and `docs.asterisk.org`:

| Release Series | Type | Full Support Until | EOL | Assessment |
| --- | --- | --- | --- | --- |
| Asterisk 20 (`20.22.0`) | LTS | Oct 19, 2026 (ended) | Oct 19, 2027 | Security-only — avoid for greenfield build |
| **Asterisk 22 (`22.12.0`)** | **LTS** | **Oct 16, 2028** | **Oct 16, 2029** | **Mature, actively supported LTS — Recommended** |
| Asterisk 24 (`24.0.0`) | LTS | Oct 15, 2030 | Oct 15, 2031 | Just released Nov 5, 2026 (`.0` release) — defer until stabilized |

## Decision

1. **Pin Asterisk `22.12.0` LTS** built from the official upstream release tarball (`asterisk-22.12.0.tar.gz`) verified against its official SHA-256 checksum:
   - **Tarball URL:** `https://downloads.asterisk.org/pub/telephony/asterisk/releases/asterisk-22.12.0.tar.gz` (mirror: GitHub Releases tag `22.12.0`)
   - **SHA-256:** `f8b2ba98aac6c4ff3376bc0a2868bea6ed577ca684efb7ec739ae6e8ce6e35e2`

2. **Reproducible Multi-Stage Debian Dockerfile (`infra/asterisk/Dockerfile`).**
   - Base image: pinned `debian:bookworm-slim` (Debian 12) for both builder and runtime stages.
   - Configure with `--with-pjproject-bundled` to guarantee tested PJSIP compatibility without host library drift.
   - Run as a dedicated non-root `asterisk` user in the runtime stage; avoid privileged containers.
   - Include `unixodbc` and `odbc-postgresql` in the runtime image so Phase 3 ODBC CDR/CEL integration works without rebuilding the base architecture.

3. **Required Module Matrix (explicitly enabled via `menuselect` and verified at Phase 1 startup):**
   - **SIP / PJSIP:** `res_pjsip`, `chan_pjsip`, `res_pjsip_registrar`, `res_pjsip_authenticator_digest`, `res_pjsip_endpoint_identifier_user`, `res_pjsip_endpoint_identifier_ip`, `res_pjsip_session`, `res_pjsip_sdp_rtp`, `res_pjsip_nat`, `res_pjsip_outbound_registration`
   - **Media / Codecs / Recording:** `res_rtp_asterisk`, `codec_ulaw`, `codec_alaw`, `codec_gsm`, `format_wav`, `format_wav_gsm`, `app_mixmonitor`, `app_playback`, `app_record`
   - **Core PBX Features:** `app_dial`, `app_voicemail`, `app_queue`, `app_confbridge`, `func_callerid`, `func_channel`, `func_strings`
   - **Management & CDR/CEL:** `manager` (AMI built-in), `cdr_csv`, `cdr_adaptive_odbc`, `cel_odbc`, `res_odbc`, `res_config_odbc`
   - **Future WebRTC Readiness (Phase 8, disabled in baseline config until needed):** `res_srtp`, `res_http_websocket`, `res_pjsip_transport_websocket`
   - **Explicitly Disabled / Avoided:** legacy `chan_sip` (removed in Asterisk 21+), unauthenticated guest SIP contexts, and ARI until explicitly required.

4. **Configuration Ownership.** Baseline static files live under version control in `infra/asterisk/config/`. Managed dynamic snippets (extensions, trunks, routes, queues, voicemail) will be included via deterministic generated `#include` files introduced in Phase 4+. Never write or touch FreePBX-managed files.

## Consequences

- First Docker image build takes several minutes to compile Asterisk from source, after which Docker layer caching makes container restarts nearly instant.
- Complete transparency, checksum verification, and parity between Windows local lab and Linux VPS production.
- Upgrading patch releases (e.g., `22.12.0` -> `22.13.0`) is a single pinned version + SHA-256 update with repeatable testing.
