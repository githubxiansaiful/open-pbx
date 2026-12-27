import crypto from "node:crypto";
import zlib from "node:zlib";

const BACKUP_MAGIC = Buffer.from("GTABKP01", "ascii"); // 8 bytes

function deriveBackupKey(keyHex: string): Buffer {
  const clean = keyHex.trim();
  if (/^[0-9a-fA-F]{64}$/.test(clean)) {
    return Buffer.from(clean, "hex");
  }
  return crypto.createHash("sha256").update(clean, "utf8").digest();
}

/**
 * Compresses (gzip) and encrypts a backup payload with AES-256-GCM.
 * Binary format: [8B MAGIC "GTABKP01"][12B IV][16B AUTH_TAG][CIPHERTEXT]
 */
export function encryptBackupPayload(
  plaintext: Buffer,
  keyMaterial: string,
): { encryptedBuffer: Buffer; sha256: string } {
  const key = deriveBackupKey(keyMaterial);
  const compressed = zlib.gzipSync(plaintext, { level: 6 });
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(compressed), cipher.final()]);
  const tag = cipher.getAuthTag();
  const encryptedBuffer = Buffer.concat([BACKUP_MAGIC, iv, tag, ciphertext]);
  const sha256 = crypto.createHash("sha256").update(encryptedBuffer).digest("hex");
  return { encryptedBuffer, sha256 };
}

/**
 * Verifies magic header and AES-256-GCM auth tag, then decompresses the backup payload.
 * Throws immediately on any single-bit tampering or wrong key.
 */
export function decryptBackupPayload(encryptedBuffer: Buffer, keyMaterial: string): Buffer {
  if (encryptedBuffer.length < 8 + 12 + 16 + 1) {
    throw new Error("Backup archive is truncated or corrupt.");
  }
  const magic = encryptedBuffer.subarray(0, 8);
  if (!magic.equals(BACKUP_MAGIC)) {
    throw new Error("Invalid backup archive header (not a GTA PBX encrypted backup).");
  }
  const key = deriveBackupKey(keyMaterial);
  const iv = encryptedBuffer.subarray(8, 20);
  const tag = encryptedBuffer.subarray(20, 36);
  const ciphertext = encryptedBuffer.subarray(36);

  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  const compressed = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return zlib.gunzipSync(compressed);
}

export interface StorageQuotaEvaluation {
  usedBytes: number;
  quotaBytes: number;
  usedPct: number;
  status: "ok" | "warn" | "exceeded";
}

export function evaluateStorageQuota(
  usedBytes: number,
  quotaMb: number,
): StorageQuotaEvaluation {
  const quotaBytes = Math.max(1, quotaMb) * 1024 * 1024;
  const usedPct = Math.round((usedBytes / quotaBytes) * 1000) / 10;
  const status = usedPct >= 95 ? "exceeded" : usedPct >= 80 ? "warn" : "ok";
  return { usedBytes, quotaBytes, usedPct, status };
}

export interface EvaluatedAlert {
  code: string;
  severity: "critical" | "warning" | "info";
  category: "health" | "storage" | "fraud" | "security";
  title: string;
  message: string;
  metadata?: Record<string, unknown>;
}

export interface AlertEvaluationInput {
  dbHealthy: boolean;
  amiConnected: boolean;
  agentReachable: boolean;
  storage: StorageQuotaEvaluation;
  outboundCallsLastHour: number;
  maxOutboundPerHour: number;
  failedCallsLastHour: number;
  totalCallsLastHour: number;
  deniedAuthLastHour: number;
}

export function evaluateOperationalAlerts(input: AlertEvaluationInput): EvaluatedAlert[] {
  const alerts: EvaluatedAlert[] = [];

  if (!input.dbHealthy) {
    alerts.push({
      code: "DB_UNHEALTHY",
      severity: "critical",
      category: "health",
      title: "PostgreSQL Database Unreachable",
      message: "Application database health probe failed. Check PostgreSQL container and connectivity.",
    });
  }

  if (!input.agentReachable || !input.amiConnected) {
    alerts.push({
      code: "PBX_AGENT_AMI_DISCONNECTED",
      severity: "critical",
      category: "health",
      title: "PBX Agent / Asterisk AMI Disconnected",
      message: !input.agentReachable
        ? "services/pbx-agent is unreachable on loopback. Live call streams and config apply are unavailable."
        : "Asterisk AMI monitor session is disconnected or stale.",
      metadata: { agentReachable: input.agentReachable, amiConnected: input.amiConnected },
    });
  }

  if (input.storage.status === "exceeded") {
    alerts.push({
      code: "STORAGE_QUOTA_EXCEEDED",
      severity: "critical",
      category: "storage",
      title: "Media Storage Quota Exceeded",
      message: `Storage usage is ${input.storage.usedPct}% of configured quota. New uploads are blocked until retention purge or quota increase.`,
      metadata: { usedPct: input.storage.usedPct },
    });
  } else if (input.storage.status === "warn") {
    alerts.push({
      code: "STORAGE_QUOTA_WARNING",
      severity: "warning",
      category: "storage",
      title: "Media Storage Approaching Quota",
      message: `Storage usage reached ${input.storage.usedPct}% of quota. Review retention policy.`,
      metadata: { usedPct: input.storage.usedPct },
    });
  }

  if (input.outboundCallsLastHour >= input.maxOutboundPerHour) {
    alerts.push({
      code: "FRAUD_OUTBOUND_VELOCITY",
      severity: "critical",
      category: "fraud",
      title: "Outbound Call Velocity Threshold Reached",
      message: `${input.outboundCallsLastHour} outbound calls placed in the last hour (limit: ${input.maxOutboundPerHour}/hr). Inspect outbound traffic for potential toll fraud.`,
      metadata: {
        outboundCallsLastHour: input.outboundCallsLastHour,
        maxOutboundPerHour: input.maxOutboundPerHour,
      },
    });
  }

  if (
    input.totalCallsLastHour >= 10 &&
    input.failedCallsLastHour / input.totalCallsLastHour >= 0.4
  ) {
    alerts.push({
      code: "HIGH_CALL_FAILURE_RATE",
      severity: "warning",
      category: "health",
      title: "Elevated Call Failure Rate",
      message: `${input.failedCallsLastHour} of ${input.totalCallsLastHour} calls failed in the last hour.`,
      metadata: {
        failedCallsLastHour: input.failedCallsLastHour,
        totalCallsLastHour: input.totalCallsLastHour,
      },
    });
  }

  if (input.deniedAuthLastHour >= 10) {
    alerts.push({
      code: "AUTH_BRUTE_FORCE_SPIKE",
      severity: "warning",
      category: "security",
      title: "Elevated Failed Login / Access Attempts",
      message: `${input.deniedAuthLastHour} denied authentication or authorization events recorded in the last hour.`,
      metadata: { deniedAuthLastHour: input.deniedAuthLastHour },
    });
  }

  return alerts;
}

export interface PrometheusMetricsInput {
  uptimeSeconds: number;
  memoryRssBytes: number;
  memoryHeapUsedBytes: number;
  dbUp: number;
  amiUp: number;
  activeCalls: number;
  registeredEndpoints: number;
  totalCallSessions: number;
  outboundCallsLastHour: number;
  storageUsedBytes: number;
  storageQuotaBytes: number;
  openAlertsCount: number;
}

export function formatPrometheusMetrics(m: PrometheusMetricsInput): string {
  const lines = [
    "# HELP gta_pbx_process_uptime_seconds Web application process uptime in seconds.",
    "# TYPE gta_pbx_process_uptime_seconds gauge",
    `gta_pbx_process_uptime_seconds ${m.uptimeSeconds}`,
    "# HELP gta_pbx_process_memory_rss_bytes Resident set size in bytes.",
    "# TYPE gta_pbx_process_memory_rss_bytes gauge",
    `gta_pbx_process_memory_rss_bytes ${m.memoryRssBytes}`,
    "# HELP gta_pbx_process_memory_heap_used_bytes V8 heap used in bytes.",
    "# TYPE gta_pbx_process_memory_heap_used_bytes gauge",
    `gta_pbx_process_memory_heap_used_bytes ${m.memoryHeapUsedBytes}`,
    "# HELP gta_pbx_database_up PostgreSQL database reachability (1=up, 0=down).",
    "# TYPE gta_pbx_database_up gauge",
    `gta_pbx_database_up ${m.dbUp}`,
    "# HELP gta_pbx_asterisk_ami_up Asterisk AMI monitor connection status (1=up, 0=down).",
    "# TYPE gta_pbx_asterisk_ami_up gauge",
    `gta_pbx_asterisk_ami_up ${m.amiUp}`,
    "# HELP gta_pbx_active_calls Current active calls on Asterisk.",
    "# TYPE gta_pbx_active_calls gauge",
    `gta_pbx_active_calls ${m.activeCalls}`,
    "# HELP gta_pbx_registered_endpoints Registered PJSIP endpoints.",
    "# TYPE gta_pbx_registered_endpoints gauge",
    `gta_pbx_registered_endpoints ${m.registeredEndpoints}`,
    "# HELP gta_pbx_call_sessions_total Total reconciled linked CallSession rows.",
    "# TYPE gta_pbx_call_sessions_total counter",
    `gta_pbx_call_sessions_total ${m.totalCallSessions}`,
    "# HELP gta_pbx_outbound_calls_last_hour Outbound calls placed in trailing 60 minutes.",
    "# TYPE gta_pbx_outbound_calls_last_hour gauge",
    `gta_pbx_outbound_calls_last_hour ${m.outboundCallsLastHour}`,
    "# HELP gta_pbx_storage_used_bytes Total local media, config, and backup storage bytes.",
    "# TYPE gta_pbx_storage_used_bytes gauge",
    `gta_pbx_storage_used_bytes ${m.storageUsedBytes}`,
    "# HELP gta_pbx_storage_quota_bytes Configured company storage quota in bytes.",
    "# TYPE gta_pbx_storage_quota_bytes gauge",
    `gta_pbx_storage_quota_bytes ${m.storageQuotaBytes}`,
    "# HELP gta_pbx_open_alerts Active unresolved operational/security alerts.",
    "# TYPE gta_pbx_open_alerts gauge",
    `gta_pbx_open_alerts ${m.openAlertsCount}`,
    "",
  ];
  return lines.join("\n");
}
