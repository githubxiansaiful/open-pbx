import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { PrismaClient } from "@prisma/client";
import { decryptBackupPayload } from "../lib/ops-engine.ts";

// =============================================================================
// GTA PBX — Clean-Environment Encrypted Backup Restore Verification
// Decrypts the latest .gtabkp.enc archive, verifies GCM auth tag + SHA-256,
// restores SQL dump into a BRAND-NEW temporary PostgreSQL database
// (`gta_pbx_restore_verify`), verifies exact table row counts and media file
// SHA-256 hashes in a clean temp directory, marks BackupRecord.restoreVerified,
// and cleanly drops ONLY the temporary verification database & directory.
// =============================================================================

const execFileAsync = promisify(execFile);

function loadEnv() {
  const envPath = path.join(process.cwd(), ".env");
  assert.ok(fs.existsSync(envPath), ".env must exist");
  for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const idx = trimmed.indexOf("=");
    if (idx === -1) continue;
    const k = trimmed.slice(0, idx).trim();
    const v = trimmed.slice(idx + 1).trim();
    if (!(k in process.env)) process.env[k] = v;
  }
}

loadEnv();

async function run() {
  const prisma = new PrismaClient();
  const encryptionKey = (process.env.ENCRYPTION_KEY ?? "").trim();
  assert.ok(encryptionKey && !encryptionKey.startsWith("replace-"), "ENCRYPTION_KEY required");

  const pgContainer = (process.env.POSTGRES_CONTAINER_NAME ?? "gta-pbx-postgres").trim();
  const pgUser = (process.env.POSTGRES_SUPERUSER ?? "gta_pbx_admin").trim();
  const verifyDb = "gta_pbx_restore_verify";
  const tempMediaDir = fs.mkdtempSync(path.join(os.tmpdir(), "gta-pbx-restore-"));

  try {
    const latest = await prisma.backupRecord.findFirst({
      where: { status: "COMPLETED" },
      orderBy: { createdAt: "desc" },
    });
    assert.ok(latest, "No completed BackupRecord found. Create a backup first.");

    const backupsDir = path.resolve(process.cwd(), "storage", "backups");
    const encPath = path.resolve(backupsDir, `${latest.backupKey}.gtabkp.enc`);
    assert.ok(fs.existsSync(encPath), `Encrypted backup file missing: ${encPath}`);

    const encryptedBytes = fs.readFileSync(encPath);
    const actualSha = crypto.createHash("sha256").update(encryptedBytes).digest("hex");
    assert.equal(actualSha, latest.sha256, "Backup SHA-256 checksum mismatch");

    const plainBuf = decryptBackupPayload(encryptedBytes, encryptionKey);
    const parsed = JSON.parse(plainBuf.toString("utf8")) as {
      formatVersion: number;
      backupKey: string;
      sqlDump: string;
      files: Array<{ scope: string; relPath: string; sha256: string; base64: string }>;
    };
    assert.equal(parsed.formatVersion, 1);
    assert.equal(parsed.backupKey, latest.backupKey);
    assert.ok(parsed.sqlDump.length > 500, "SQL dump is unexpectedly empty");

    // 1. Create clean verification database inside gta-pbx-postgres (never touches gta_pbx_dev!)
    await execFileAsync("docker", [
      "exec",
      pgContainer,
      "psql",
      "-U",
      pgUser,
      "-d",
      "postgres",
      "-v",
      "ON_ERROR_STOP=1",
      "-c",
      `DROP DATABASE IF EXISTS ${verifyDb};`,
    ]);
    await execFileAsync("docker", [
      "exec",
      pgContainer,
      "psql",
      "-U",
      pgUser,
      "-d",
      "postgres",
      "-v",
      "ON_ERROR_STOP=1",
      "-c",
      `CREATE DATABASE ${verifyDb};`,
    ]);

    // Pipe decrypted SQL into the clean verification database
    const sqlTempFile = path.join(tempMediaDir, "restore.sql");
    fs.writeFileSync(sqlTempFile, parsed.sqlDump, "utf8");
    await execFileAsync("docker", ["cp", sqlTempFile, `${pgContainer}:/tmp/gta_restore_verify.sql`]);
    await execFileAsync("docker", [
      "exec",
      pgContainer,
      "psql",
      "-U",
      pgUser,
      "-d",
      verifyDb,
      "-v",
      "ON_ERROR_STOP=1",
      "-f",
      "/tmp/gta_restore_verify.sql",
    ]);

    // Verify restored row counts match live database
    const { stdout: countOut } = await execFileAsync("docker", [
      "exec",
      pgContainer,
      "psql",
      "-U",
      pgUser,
      "-d",
      verifyDb,
      "-t",
      "-A",
      "-c",
      `SELECT (SELECT count(*) FROM "Company"), (SELECT count(*) FROM "User"), (SELECT count(*) FROM "Extension"), (SELECT count(*) FROM "CallSession"), (SELECT count(*) FROM "VoicemailMessage");`,
    ]);
    const [rComp, rUsers, rExt, rCalls, rVm] = countOut.trim().split("|").map(Number);

    const [lComp, lUsers, lExt, lCalls, lVm] = await Promise.all([
      prisma.company.count(),
      prisma.user.count(),
      prisma.extension.count(),
      prisma.callSession.count(),
      prisma.voicemailMessage.count(),
    ]);

    assert.equal(rComp, lComp, "Restored Company count mismatch");
    assert.equal(rUsers, lUsers, "Restored User count mismatch");
    assert.equal(rExt, lExt, "Restored Extension count mismatch");
    assert.equal(rCalls, lCalls, "Restored CallSession count mismatch");
    assert.equal(rVm, lVm, "Restored VoicemailMessage count mismatch");

    // 2. Restore & verify SHA-256 of every archived config/media file in clean temp dir
    for (const f of parsed.files) {
      const target = path.resolve(tempMediaDir, "media", f.scope, f.relPath);
      assert.ok(target.startsWith(path.resolve(tempMediaDir, "media") + path.sep), "Path traversal blocked");
      fs.mkdirSync(path.dirname(target), { recursive: true });
      const data = Buffer.from(f.base64, "base64");
      const fileSha = crypto.createHash("sha256").update(data).digest("hex");
      assert.equal(fileSha, f.sha256, `File SHA-256 mismatch for ${f.scope}/${f.relPath}`);
      fs.writeFileSync(target, data);
    }

    await prisma.backupRecord.update({
      where: { id: latest.id },
      data: { restoreVerified: true },
    });

    console.log(
      `[PASS] Clean-environment restore verified (${latest.backupKey}): DB tables matched (companies=${rComp}, users=${rUsers}, extensions=${rExt}, calls=${rCalls}, voicemails=${rVm}) & ${parsed.files.length} media/config files verified by SHA-256.`,
    );
  } finally {
    await execFileAsync("docker", [
      "exec",
      pgContainer,
      "rm",
      "-f",
      "/tmp/gta_restore_verify.sql",
    ]).catch(() => {});
    await execFileAsync("docker", [
      "exec",
      pgContainer,
      "psql",
      "-U",
      pgUser,
      "-d",
      "postgres",
      "-c",
      `DROP DATABASE IF EXISTS ${verifyDb};`,
    ]).catch(() => {});
    fs.rmSync(tempMediaDir, { recursive: true, force: true });
    await prisma.$disconnect();
  }
}

run().catch((err) => {
  console.error("[FAIL] Restore verification failed:", err);
  process.exit(1);
});
