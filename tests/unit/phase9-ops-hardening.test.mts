import assert from "node:assert/strict";
import test from "node:test";
import {
  decryptBackupPayload,
  encryptBackupPayload,
  evaluateOperationalAlerts,
  evaluateStorageQuota,
  formatPrometheusMetrics,
} from "../../lib/ops-engine.ts";

test("backup AES-256-GCM encryption round-trips cleanly and rejects single-bit tampering or wrong key", () => {
  const key = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
  const plain = Buffer.from(JSON.stringify({ hello: "gta-pbx", rows: [1, 2, 3] }), "utf8");

  const { encryptedBuffer, sha256 } = encryptBackupPayload(plain, key);
  assert.equal(sha256.length, 64);
  assert.equal(encryptedBuffer.subarray(0, 8).toString("ascii"), "GTABKP01");

  const restored = decryptBackupPayload(encryptedBuffer, key);
  assert.deepEqual(restored, plain);

  // Tamper 1 bit in ciphertext -> GCM auth tag must fail immediately
  const tampered = Buffer.from(encryptedBuffer);
  tampered[tampered.length - 1] ^= 0x01;
  assert.throws(() => decryptBackupPayload(tampered, key));

  // Wrong key -> must fail immediately
  const wrongKey = "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210";
  assert.throws(() => decryptBackupPayload(encryptedBuffer, wrongKey));
});

test("storage quota and operational alert engine detect quota, AMI outage, fraud velocity, and auth spikes", () => {
  const okStorage = evaluateStorageQuota(100 * 1024 * 1024, 1024);
  assert.equal(okStorage.status, "ok");

  const exceededStorage = evaluateStorageQuota(1000 * 1024 * 1024, 1024);
  assert.equal(exceededStorage.status, "exceeded");

  const alerts = evaluateOperationalAlerts({
    dbHealthy: true,
    amiConnected: false,
    agentReachable: true,
    storage: exceededStorage,
    outboundCallsLastHour: 65,
    maxOutboundPerHour: 60,
    failedCallsLastHour: 8,
    totalCallsLastHour: 12,
    deniedAuthLastHour: 15,
  });

  const codes = new Set(alerts.map((a) => a.code));
  assert.ok(codes.has("PBX_AGENT_AMI_DISCONNECTED"));
  assert.ok(codes.has("STORAGE_QUOTA_EXCEEDED"));
  assert.ok(codes.has("FRAUD_OUTBOUND_VELOCITY"));
  assert.ok(codes.has("HIGH_CALL_FAILURE_RATE"));
  assert.ok(codes.has("AUTH_BRUTE_FORCE_SPIKE"));
});

test("Prometheus metrics formatter emits valid gauge/counter exposition without secrets", () => {
  const prom = formatPrometheusMetrics({
    uptimeSeconds: 120,
    memoryRssBytes: 90_000_000,
    memoryHeapUsedBytes: 40_000_000,
    dbUp: 1,
    amiUp: 1,
    activeCalls: 2,
    registeredEndpoints: 4,
    totalCallSessions: 25,
    outboundCallsLastHour: 3,
    storageUsedBytes: 1_048_576,
    storageQuotaBytes: 1_073_741_824,
    openAlertsCount: 0,
  });
  assert.ok(prom.includes("gta_pbx_database_up 1"));
  assert.ok(prom.includes("gta_pbx_asterisk_ami_up 1"));
  assert.ok(prom.includes("gta_pbx_active_calls 2"));
  assert.ok(prom.includes("# TYPE gta_pbx_call_sessions_total counter"));
});
