import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

const ROOT = process.cwd();

function parseEnvFile(filePath: string): Record<string, string> {
  const raw = fs.readFileSync(filePath, "utf8");
  const result: Record<string, string> = {};

  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }
    const eqIndex = trimmed.indexOf("=");
    if (eqIndex === -1) {
      continue;
    }
    const key = trimmed.slice(0, eqIndex).trim();
    const value = trimmed.slice(eqIndex + 1).trim();
    result[key] = value;
  }

  return result;
}

test(".env.example defines required GTA PBX environment placeholders", () => {
  const envPath = path.join(ROOT, ".env.example");
  assert.equal(fs.existsSync(envPath), true, ".env.example must exist");

  const env = parseEnvFile(envPath);
  const requiredKeys = [
    "DATABASE_URL",
    "CDR_DATABASE_URL",
    "AUTH_SECRET",
    "ENCRYPTION_KEY",
    "APP_URL",
    "PBX_AGENT_URL",
    "PBX_AGENT_TOKEN",
    "AMI_HOST",
    "AMI_PORT",
    "AMI_USERNAME",
    "AMI_SECRET",
    "PBX_TIMEZONE",
    "RECORDING_STORAGE_PATH",
    "VOICEMAIL_STORAGE_PATH",
    "ASTERISK_VERSION",
    "ASTERISK_SIP_PORT",
    "ASTERISK_RTP_START",
    "ASTERISK_RTP_END",
    "POSTGRES_PORT",
  ];

  for (const key of requiredKeys) {
    assert.ok(key in env && env[key].length > 0, `Missing required key: ${key}`);
  }

  assert.equal(env.PBX_TIMEZONE, "America/Toronto");
  assert.equal(env.ASTERISK_VERSION, "22.12.0");
  assert.equal(env.AMI_HOST, "127.0.0.1");
});

test(".env.example local lab ports avoid audited host conflicts", () => {
  const env = parseEnvFile(path.join(ROOT, ".env.example"));
  const sipPort = Number(env.ASTERISK_SIP_PORT);
  const rtpStart = Number(env.ASTERISK_RTP_START);
  const rtpEnd = Number(env.ASTERISK_RTP_END);
  const pgPort = Number(env.POSTGRES_PORT);

  assert.notEqual(sipPort, 5060, "SIP lab port must avoid host MicroSIP on 5060");
  assert.notEqual(sipPort, 5061, "SIP lab port must avoid host MicroSIP on 5061");
  assert.ok(rtpStart > 10012, "RTP start must avoid NVIDIA UDP 10010-10012");
  assert.ok(rtpEnd > rtpStart && rtpEnd - rtpStart >= 50, "RTP range must hold lab sessions");
  assert.ok(![5432, 5433, 5435].includes(pgPort), "Postgres port must avoid occupied 5432/5433/5435");
});

test(".gitignore keeps real .env files ignored while tracking .env.example", () => {
  const gitignore = fs.readFileSync(path.join(ROOT, ".gitignore"), "utf8");
  assert.match(gitignore, /^\.env\*$/m);
  assert.match(gitignore, /^!\.env\.example$/m);
});

test("Phase 0 documentation, status tracker, and ADRs are present", () => {
  const expectedFiles = [
    "docs/ARCHITECTURE.md",
    "docs/LOCAL_SETUP.md",
    "docs/PROJECT_STATUS.md",
    "docs/adr/ADR-0001-architecture-and-layout.md",
    "docs/adr/ADR-0002-asterisk-build-and-modules.md",
    "docs/adr/ADR-0003-database-and-cdr-strategy.md",
    "docs/adr/ADR-0004-local-networking-and-ports.md",
    "docs/adr/ADR-0005-ui-ux-design-system.md",
  ];

  for (const rel of expectedFiles) {
    assert.equal(
      fs.existsSync(path.join(ROOT, rel)),
      true,
      `Expected Phase 0 document missing: ${rel}`,
    );
  }
});
