import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

// =============================================================================
// GTA PBX — Isolated Local Load Test (Explicit Bounded Limits)
// Runs strictly against local lab (default http://127.0.0.1:3005):
//  - 20 concurrent workers × 10 requests each = 200 authenticated API requests
//    across /api/v1/overview, /api/v1/calls, /api/v1/operations, /api/v1/reports/calls
//  - Records real p50 / p95 / p99 latencies, throughput (req/s), error count,
//    and live Docker container CPU/RAM usage via `docker stats --no-stream`.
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

const WEB_URL = process.env.TEST_BASE_URL ?? "http://127.0.0.1:3005";
const ADMIN_EMAIL = process.env.BOOTSTRAP_ADMIN_EMAIL ?? "";
const ADMIN_PASSWORD = process.env.BOOTSTRAP_ADMIN_PASSWORD ?? "";

const CONCURRENCY = 20;
const REQUESTS_PER_WORKER = 10;
const ENDPOINTS = [
  "/api/v1/overview",
  "/api/v1/calls?limit=25",
  "/api/v1/operations",
  "/api/v1/reports/calls?days=30",
];

function percentile(sorted: number[], p: number): number {
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx] ?? 0;
}

async function run() {
  const loginRes = await fetch(`${WEB_URL}/api/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: WEB_URL },
    body: JSON.stringify({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }),
  });
  assert.equal(loginRes.status, 200, "Admin login failed for load test");
  const cookie = (loginRes.headers.get("set-cookie") ?? "").split(";")[0];

  const latenciesMs: number[] = [];
  let errors = 0;
  const startedAt = performance.now();

  const workers = Array.from({ length: CONCURRENCY }, async (_, wIdx) => {
    for (let i = 0; i < REQUESTS_PER_WORKER; i++) {
      const ep = ENDPOINTS[(wIdx + i) % ENDPOINTS.length];
      const t0 = performance.now();
      try {
        const res = await fetch(`${WEB_URL}${ep}`, {
          headers: { Cookie: cookie },
        });
        await res.arrayBuffer();
        if (!res.ok) errors++;
      } catch {
        errors++;
      }
      latenciesMs.push(performance.now() - t0);
    }
  });

  await Promise.all(workers);
  const totalMs = performance.now() - startedAt;
  const sorted = [...latenciesMs].sort((a, b) => a - b);
  const totalRequests = CONCURRENCY * REQUESTS_PER_WORKER;
  const rps = Math.round((totalRequests / (totalMs / 1000)) * 10) / 10;

  let containerStats = "unavailable";
  try {
    const { stdout } = await execFileAsync("docker", [
      "stats",
      "--no-stream",
      "--format",
      "{{.Name}}: CPU={{.CPUPerc}} MEM={{.MemUsage}}",
      "gta-pbx-asterisk",
      "gta-pbx-postgres",
    ]);
    containerStats = stdout.trim().replace(/\r?\n/g, " | ");
  } catch {
    // ignore
  }

  console.log("=== GTA PBX Isolated Local Load Test Results ===");
  console.log(
    `Requests=${totalRequests} Concurrency=${CONCURRENCY} Errors=${errors} Throughput=${rps} req/s`,
  );
  console.log(
    `Latency ms: p50=${percentile(sorted, 50).toFixed(1)} p95=${percentile(sorted, 95).toFixed(1)} p99=${percentile(sorted, 99).toFixed(1)} max=${sorted[sorted.length - 1].toFixed(1)}`,
  );
  console.log(`Containers: ${containerStats}`);
  assert.equal(errors, 0, `Load test encountered ${errors} HTTP errors`);
}

run().catch((err) => {
  console.error("[FAIL] Load test failed:", err);
  process.exit(1);
});
