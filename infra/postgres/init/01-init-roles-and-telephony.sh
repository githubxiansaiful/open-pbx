#!/usr/bin/env bash
set -euo pipefail

if [[ -z "${GTA_PBX_APP_PASSWORD:-}" || -z "${GTA_PBX_CDR_PASSWORD:-}" ]]; then
  echo "ERROR: GTA_PBX_APP_PASSWORD and GTA_PBX_CDR_PASSWORD must be set." >&2
  exit 1
fi

psql -v ON_ERROR_STOP=1 \
  --username "${POSTGRES_USER}" \
  --dbname "${POSTGRES_DB}" \
  -v app_password="${GTA_PBX_APP_PASSWORD}" \
  -v cdr_password="${GTA_PBX_CDR_PASSWORD}" <<'EOSQL'
-- 1. Least-privilege application role (Next.js + pbx-agent)
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'gta_pbx_app') THEN
    CREATE ROLE gta_pbx_app LOGIN;
  END IF;
END
$$;
ALTER ROLE gta_pbx_app WITH PASSWORD :'app_password';

-- 2. Least-privilege Asterisk ODBC CDR/CEL writer role
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'gta_pbx_cdr') THEN
    CREATE ROLE gta_pbx_cdr LOGIN;
  END IF;
END
$$;
ALTER ROLE gta_pbx_cdr WITH PASSWORD :'cdr_password';

-- 3. Dedicated telephony schema for Asterisk CDR/CEL ingestion
CREATE SCHEMA IF NOT EXISTS telephony;

-- Restrict default PUBLIC privileges
REVOKE ALL ON SCHEMA public FROM PUBLIC;
REVOKE ALL ON SCHEMA telephony FROM PUBLIC;

-- Application role owns public schema and reads telephony schema
GRANT USAGE, CREATE ON SCHEMA public TO gta_pbx_app;
GRANT USAGE ON SCHEMA telephony TO gta_pbx_app;

-- Asterisk CDR/CEL role has zero access to public schema, insert-only on telephony tables
GRANT USAGE ON SCHEMA telephony TO gta_pbx_cdr;

CREATE TABLE IF NOT EXISTS telephony.asterisk_cdr (
  id BIGSERIAL PRIMARY KEY,
  call_start TIMESTAMPTZ,
  call_answer TIMESTAMPTZ,
  call_end TIMESTAMPTZ,
  clid VARCHAR(80),
  src VARCHAR(80),
  dst VARCHAR(80),
  dcontext VARCHAR(80),
  channel VARCHAR(128),
  dstchannel VARCHAR(128),
  lastapp VARCHAR(80),
  lastdata VARCHAR(255),
  duration INTEGER,
  billsec INTEGER,
  disposition VARCHAR(45),
  amaflags INTEGER,
  accountcode VARCHAR(80),
  uniqueid VARCHAR(150) NOT NULL,
  linkedid VARCHAR(150),
  userfield VARCHAR(255),
  peeraccount VARCHAR(80),
  sequence INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_asterisk_cdr_linkedid ON telephony.asterisk_cdr (linkedid);
CREATE INDEX IF NOT EXISTS idx_asterisk_cdr_uniqueid ON telephony.asterisk_cdr (uniqueid);
CREATE INDEX IF NOT EXISTS idx_asterisk_cdr_call_start ON telephony.asterisk_cdr (call_start DESC);

CREATE TABLE IF NOT EXISTS telephony.asterisk_cel (
  id BIGSERIAL PRIMARY KEY,
  eventtype VARCHAR(30) NOT NULL,
  eventtime TIMESTAMPTZ NOT NULL,
  cid_name VARCHAR(80),
  cid_num VARCHAR(80),
  cid_ani VARCHAR(80),
  cid_rdnis VARCHAR(80),
  cid_dnid VARCHAR(80),
  exten VARCHAR(80),
  context VARCHAR(80),
  channame VARCHAR(128),
  appname VARCHAR(80),
  appdata VARCHAR(255),
  amaflags INTEGER,
  accountcode VARCHAR(80),
  uniqueid VARCHAR(150),
  linkedid VARCHAR(150),
  peer VARCHAR(128),
  userdeftype VARCHAR(255),
  extra TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_asterisk_cel_linkedid ON telephony.asterisk_cel (linkedid);
CREATE INDEX IF NOT EXISTS idx_asterisk_cel_eventtime ON telephony.asterisk_cel (eventtime DESC);

-- Narrow permissions for Asterisk ODBC writer
GRANT INSERT ON TABLE telephony.asterisk_cdr TO gta_pbx_cdr;
GRANT INSERT ON TABLE telephony.asterisk_cel TO gta_pbx_cdr;
GRANT USAGE, SELECT ON SEQUENCE telephony.asterisk_cdr_id_seq TO gta_pbx_cdr;
GRANT USAGE, SELECT ON SEQUENCE telephony.asterisk_cel_id_seq TO gta_pbx_cdr;

-- Read access for application / pbx-agent reconciler
GRANT SELECT ON TABLE telephony.asterisk_cdr TO gta_pbx_app;
GRANT SELECT ON TABLE telephony.asterisk_cel TO gta_pbx_app;
EOSQL

echo "[gta-pbx-postgres] Initialized least-privilege roles and telephony CDR/CEL tables."
