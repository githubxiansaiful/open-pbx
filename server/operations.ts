import "server-only";
import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/server/db";
import {
  encryptBackupPayload,
  evaluateOperationalAlerts,
  evaluateStorageQuota,
  type StorageQuotaEvaluation,
} from "@/lib/ops-engine";
import { collectSystemHealth } from "@/server/health";
import { writeAuditLog } from "@/server/audit";

const execFileAsync = promisify(execFile);

export interface StorageBreakdown {
  generatedConfigBytes: number;
  audioPromptsBytes: number;
  voicemailBytes: number;
  recordingsBytes: number;
  backupsBytes: number;
  totalBytes: number;
  quota: StorageQuotaEvaluation;
}

function getStorageRoot(sub: string): string {
  const dir = path.resolve(/*turbopackIgnore: true*/ process.cwd(), "storage", sub);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function dirSizeRecursive(dir: string): number {
  if (!fs.existsSync(dir)) return 0;
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      total += dirSizeRecursive(full);
    } else if (entry.isFile()) {
      total += fs.statSync(full).size;
    }
  }
  return total;
}

export function computeStorageBreakdown(quotaMb: number): StorageBreakdown {
  const generatedConfigBytes = dirSizeRecursive(getStorageRoot("asterisk-generated"));
  const audioPromptsBytes = dirSizeRecursive(getStorageRoot("asterisk-sounds"));
  const voicemailBytes = dirSizeRecursive(getStorageRoot("asterisk-voicemail"));
  const recordingsBytes = dirSizeRecursive(getStorageRoot("asterisk-monitor"));
  const backupsBytes = dirSizeRecursive(getStorageRoot("backups"));
  const totalBytes =
    generatedConfigBytes +
    audioPromptsBytes +
    voicemailBytes +
    recordingsBytes +
    backupsBytes;

  return {
    generatedConfigBytes,
    audioPromptsBytes,
    voicemailBytes,
    recordingsBytes,
    backupsBytes,
    totalBytes,
    quota: evaluateStorageQuota(totalBytes, quotaMb),
  };
}

/**
 * Evaluates live health, storage quota, outbound fraud velocity, and auth spikes,
 * syncing unresolved SystemAlert rows cleanly into PostgreSQL.
 */
export async function syncAndLoadOperationsSnapshot(companyId: string) {
  const company = await prisma.company.findUniqueOrThrow({
    where: { id: companyId },
    select: {
      id: true,
      name: true,
      timezone: true,
      storageQuotaMb: true,
      maxConcurrentOutbound: true,
      maxOutboundPerHour: true,
      blockInternationalDefault: true,
      retentionDays: true,
      version: true,
    },
  });

  const oneHourAgo = new Date(Date.now() - 3_600_000);
  const [health, totalSessions, outboundLastHour, failedLastHour, totalLastHour, deniedAuthLastHour] =
    await Promise.all([
      collectSystemHealth({
        companyId,
        timezone: company.timezone,
        includeDetails: true,
        persistSnapshot: false,
      }),
      prisma.callSession.count({ where: { companyId } }),
      prisma.callSession.count({
        where: { companyId, direction: "OUTBOUND", startedAt: { gte: oneHourAgo } },
      }),
      prisma.callSession.count({
        where: { companyId, disposition: "FAILED", startedAt: { gte: oneHourAgo } },
      }),
      prisma.callSession.count({
        where: { companyId, startedAt: { gte: oneHourAgo } },
      }),
      prisma.auditLog.count({
        where: { companyId, result: "DENIED", createdAt: { gte: oneHourAgo } },
      }),
    ]);

  const dbCheck = health.checks.find((c) => c.component === "postgresql");
  const amiCheck = health.checks.find((c) => c.component === "asterisk_ami");
  const agentCheck = health.checks.find((c) => c.component === "pbx_agent");
  const storage = computeStorageBreakdown(company.storageQuotaMb);

  const evaluated = evaluateOperationalAlerts({
    dbHealthy: dbCheck?.status === "healthy",
    amiConnected: amiCheck?.status === "healthy",
    agentReachable: agentCheck?.status === "healthy",
    storage: storage.quota,
    outboundCallsLastHour: outboundLastHour,
    maxOutboundPerHour: company.maxOutboundPerHour,
    failedCallsLastHour: failedLastHour,
    totalCallsLastHour: totalLastHour,
    deniedAuthLastHour,
  });

  const activeCodes = new Set(evaluated.map((a) => a.code));
  const openExisting = await prisma.systemAlert.findMany({
    where: { companyId, resolvedAt: null },
  });
  const openByCode = new Map(openExisting.map((a) => [a.code, a]));

  // Auto-resolve alerts whose condition cleared
  for (const existing of openExisting) {
    if (!activeCodes.has(existing.code)) {
      await prisma.systemAlert.update({
        where: { id: existing.id },
        data: { resolvedAt: new Date() },
      });
    }
  }

  // Create new alerts for active conditions not already open
  for (const alert of evaluated) {
    if (!openByCode.has(alert.code)) {
      await prisma.systemAlert.create({
        data: {
          companyId,
          code: alert.code,
          severity: alert.severity,
          category: alert.category,
          title: alert.title,
          message: alert.message,
          metadata: (alert.metadata ?? {}) as Prisma.InputJsonValue,
        },
      });
    }
  }

  const [alerts, backups] = await Promise.all([
    prisma.systemAlert.findMany({
      where: { companyId },
      orderBy: [{ resolvedAt: "asc" }, { createdAt: "desc" }],
      take: 30,
    }),
    prisma.backupRecord.findMany({
      where: { companyId },
      orderBy: { createdAt: "desc" },
      take: 20,
    }),
  ]);

  const mem = process.memoryUsage();
  const agentDetails = (agentCheck?.details ?? {}) as {
    activeCallCount?: number;
    endpointCount?: number;
  };

  return {
    policy: {
      storageQuotaMb: company.storageQuotaMb,
      maxConcurrentOutbound: company.maxConcurrentOutbound,
      maxOutboundPerHour: company.maxOutboundPerHour,
      blockInternationalDefault: company.blockInternationalDefault,
      retentionDays: company.retentionDays,
      version: company.version,
    },
    storage,
    metrics: {
      uptimeSeconds: Math.floor(process.uptime()),
      memoryRssBytes: mem.rss,
      memoryHeapUsedBytes: mem.heapUsed,
      dbUp: dbCheck?.status === "healthy" ? 1 : 0,
      amiUp: amiCheck?.status === "healthy" ? 1 : 0,
      activeCalls: Number(agentDetails?.activeCallCount ?? 0),
      registeredEndpoints: Number(agentDetails?.endpointCount ?? 0),
      totalCallSessions: totalSessions,
      outboundCallsLastHour: outboundLastHour,
      storageUsedBytes: storage.totalBytes,
      storageQuotaBytes: storage.quota.quotaBytes,
      openAlertsCount: alerts.filter((a) => a.resolvedAt === null).length,
    },
    alerts: alerts.map((a) => ({
      id: a.id,
      code: a.code,
      severity: a.severity,
      category: a.category,
      title: a.title,
      message: a.message,
      acknowledgedAt: a.acknowledgedAt?.toISOString() ?? null,
      acknowledgedBy: a.acknowledgedBy,
      resolvedAt: a.resolvedAt?.toISOString() ?? null,
      createdAt: a.createdAt.toISOString(),
    })),
    backups: backups.map((b) => ({
      id: b.id,
      backupKey: b.backupKey,
      status: b.status,
      encrypted: b.encrypted,
      sizeBytes: Number(b.sizeBytes),
      sha256: b.sha256,
      includedScopes: b.includedScopes,
      restoreVerified: b.restoreVerified,
      actorEmail: b.actorEmail,
      notes: b.notes,
      createdAt: b.createdAt.toISOString(),
    })),
  };
}

interface ArchivedFileEntry {
  scope: string;
  relPath: string;
  sha256: string;
  base64: string;
}

function collectScopeFiles(scope: string, rootDir: string): ArchivedFileEntry[] {
  const results: ArchivedFileEntry[] = [];
  if (!fs.existsSync(rootDir)) return results;

  const walk = (dir: string, prefix: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      // Skip temporary staging folders & snapshots
      if (entry.name.startsWith(".staging-")) continue;
      const full = path.join(dir, entry.name);
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(full, rel);
      } else if (entry.isFile()) {
        const bytes = fs.readFileSync(full);
        results.push({
          scope,
          relPath: rel,
          sha256: crypto.createHash("sha256").update(bytes).digest("hex"),
          base64: bytes.toString("base64"),
        });
      }
    }
  };
  walk(rootDir, "");
  return results;
}

/**
 * Creates a real AES-256-GCM encrypted backup containing PostgreSQL SQL dump +
 * Asterisk generated configs + audio prompts + voicemail + recordings.
 */
export async function createEncryptedBackup(params: {
  companyId: string;
  actorUserId: string | null;
  actorEmail: string | null;
  correlationId: string;
  ipAddress: string | null;
  notes?: string;
}) {
  const encryptionKey = (process.env.ENCRYPTION_KEY ?? "").trim();
  if (!encryptionKey || encryptionKey.startsWith("replace-")) {
    throw new Error("ENCRYPTION_KEY must be configured before creating encrypted backups.");
  }

  const pgContainer = (process.env.POSTGRES_CONTAINER_NAME ?? "gta-pbx-postgres").trim();
  const pgUser = (process.env.POSTGRES_SUPERUSER ?? "gta_pbx_admin").trim();
  const pgDb = (process.env.POSTGRES_DB ?? "gta_pbx_dev").trim();

  // Safe fixed-argument execFile (zero shell interpolation!)
  const { stdout: sqlDump } = await execFileAsync(
    "docker",
    [
      "exec",
      pgContainer,
      "pg_dump",
      "--clean",
      "--if-exists",
      "--no-owner",
      "--no-privileges",
      "-U",
      pgUser,
      "-d",
      pgDb,
    ],
    { maxBuffer: 64 * 1024 * 1024 },
  );

  const scopes = [
    { scope: "asterisk-generated", dir: getStorageRoot("asterisk-generated") },
    { scope: "asterisk-sounds", dir: getStorageRoot("asterisk-sounds") },
    { scope: "asterisk-voicemail", dir: getStorageRoot("asterisk-voicemail") },
    { scope: "asterisk-monitor", dir: getStorageRoot("asterisk-monitor") },
  ];

  const files: ArchivedFileEntry[] = [];
  for (const s of scopes) {
    files.push(...collectScopeFiles(s.scope, s.dir));
  }

  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..+/, "Z");
  const backupKey = `bkp_${stamp}_${crypto.randomBytes(4).toString("hex")}`;

  const bundlePayload = JSON.stringify({
    formatVersion: 1,
    backupKey,
    createdAt: new Date().toISOString(),
    database: pgDb,
    sqlDump,
    fileCount: files.length,
    files,
  });

  const { encryptedBuffer, sha256 } = encryptBackupPayload(
    Buffer.from(bundlePayload, "utf8"),
    encryptionKey,
  );

  const backupsDir = getStorageRoot("backups");
  const outPath = path.resolve(/*turbopackIgnore: true*/ backupsDir, `${backupKey}.gtabkp.enc`);
  if (!outPath.startsWith(backupsDir + path.sep)) {
    throw new Error("Backup path traversal blocked.");
  }

  fs.writeFileSync(outPath, encryptedBuffer, { mode: 0o600 });

  const includedScopes = ["postgresql", ...scopes.map((s) => s.scope)];
  const record = await prisma.backupRecord.create({
    data: {
      companyId: params.companyId,
      actorUserId: params.actorUserId,
      actorEmail: params.actorEmail,
      backupKey,
      status: "COMPLETED",
      encrypted: true,
      sizeBytes: BigInt(encryptedBuffer.length),
      sha256,
      includedScopes: includedScopes as Prisma.InputJsonValue,
      restoreVerified: false,
      notes: params.notes ?? null,
    },
  });

  await writeAuditLog({
    companyId: params.companyId,
    actorUserId: params.actorUserId,
    actorEmail: params.actorEmail,
    action: "ops.backup.create",
    targetType: "BackupRecord",
    targetId: record.backupKey,
    result: "SUCCESS",
    correlationId: params.correlationId,
    ipAddress: params.ipAddress,
    metadata: {
      backupKey: record.backupKey,
      sizeBytes: encryptedBuffer.length,
      sha256: record.sha256,
      fileCount: files.length,
    },
  });

  return {
    id: record.id,
    backupKey: record.backupKey,
    status: record.status,
    encrypted: record.encrypted,
    sizeBytes: Number(record.sizeBytes),
    sha256: record.sha256,
    includedScopes,
    restoreVerified: record.restoreVerified,
    createdAt: record.createdAt.toISOString(),
  };
}
