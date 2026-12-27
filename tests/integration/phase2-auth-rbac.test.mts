import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { hashSessionToken } from "../../lib/password.ts";

function loadEnv() {
  const envPath = path.join(process.cwd(), ".env");
  assert.ok(fs.existsSync(envPath), ".env must exist");
  for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const idx = trimmed.indexOf("=");
    if (idx === -1) continue;
    const key = trimmed.slice(0, idx).trim();
    const val = trimmed.slice(idx + 1).trim();
    if (!(key in process.env)) {
      process.env[key] = val;
    }
  }
}

loadEnv();

const BASE_URL = process.env.TEST_BASE_URL ?? "http://127.0.0.1:3000";
const ADMIN_EMAIL = process.env.BOOTSTRAP_ADMIN_EMAIL ?? "";
const ADMIN_PASSWORD = process.env.BOOTSTRAP_ADMIN_PASSWORD ?? "";

const prisma = new PrismaClient();

function extractSessionCookie(res: Response): string {
  const setCookie = res.headers.get("set-cookie") ?? "";
  const match = setCookie.match(/gta_pbx_session=([^;]+)/);
  assert.ok(match, `Expected gta_pbx_session cookie in Set-Cookie header, got: ${setCookie}`);
  assert.match(setCookie, /HttpOnly/i, "Session cookie must be HttpOnly");
  return match[1];
}

async function apiFetch(
  pathname: string,
  opts: { method?: string; cookie?: string; body?: unknown } = {},
) {
  const headers: Record<string, string> = {
    Origin: BASE_URL,
  };
  if (opts.body !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  if (opts.cookie) {
    headers["Cookie"] = `gta_pbx_session=${opts.cookie}`;
  }
  const res = await fetch(`${BASE_URL}${pathname}`, {
    method: opts.method ?? "GET",
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    redirect: "manual",
  });
  let json: unknown = null;
  const ct = res.headers.get("content-type") ?? "";
  if (ct.includes("application/json")) {
    json = await res.json();
  }
  return { res, json: json as Record<string, unknown> | null };
}

async function login(email: string, password: string): Promise<string> {
  const { res, json } = await apiFetch("/api/v1/auth/login", {
    method: "POST",
    body: { email, password },
  });
  assert.equal(res.status, 200, `Login failed for ${email}: ${JSON.stringify(json)}`);
  return extractSessionCookie(res);
}

async function main() {
  console.log(`=== GTA PBX Phase 2 Integration Verification (${BASE_URL}) ===`);
  assert.ok(ADMIN_EMAIL && ADMIN_PASSWORD, "BOOTSTRAP_ADMIN_EMAIL and BOOTSTRAP_ADMIN_PASSWORD required");

  const testEmails: string[] = [];

  try {
    // 1. Unauthenticated requests fail server-side
    for (const ep of [
      "/api/v1/auth/me",
      "/api/v1/health",
      "/api/v1/settings",
      "/api/v1/users",
      "/api/v1/audit",
    ]) {
      const { res } = await apiFetch(ep);
      assert.equal(res.status, 401, `Expected 401 for unauthenticated GET ${ep}, got ${res.status}`);
    }
    // Unauthenticated protected HTML page redirects to /login (Next.js App Router streams or 307 redirects)
    const unauthPage = await fetch(`${BASE_URL}/settings`, { redirect: "manual" });
    const loc = unauthPage.headers.get("location") ?? "";
    const html = unauthPage.status === 200 ? await unauthPage.text() : "";
    assert.ok(
      (unauthPage.status >= 300 && unauthPage.status < 400 && loc.includes("/login")) ||
        html.includes("NEXT_REDIRECT") ||
        html.includes("/login"),
      `Protected /settings page must redirect unauthenticated users to /login (status=${unauthPage.status})`,
    );
    console.log("[PASS] Unauthenticated API routes return 401 and protected pages redirect to /login");

    // 2. Invalid credentials rejected
    const badLogin = await apiFetch("/api/v1/auth/login", {
      method: "POST",
      body: { email: ADMIN_EMAIL, password: "wrong-password-attempt" },
    });
    assert.equal(badLogin.res.status, 401, "Invalid password must return 401");
    console.log("[PASS] Invalid credentials rejected with 401");

    // 3. Admin login + core API endpoints
    const adminCookie = await login(ADMIN_EMAIL, ADMIN_PASSWORD);
    const meRes = await apiFetch("/api/v1/auth/me", { cookie: adminCookie });
    assert.equal(meRes.res.status, 200);
    assert.equal((meRes.json?.data as Record<string, unknown>)?.role, "ADMIN");

    const healthRes = await apiFetch("/api/v1/health?record=true", { cookie: adminCookie });
    assert.equal(healthRes.res.status, 200);
    const healthData = healthRes.json?.data as {
      overallStatus: string;
      checks: Array<{ component: string; status: string }>;
    };
    assert.equal(healthData.overallStatus, "healthy", `Expected healthy stack, got ${healthData.overallStatus}`);
    assert.equal(
      healthData.checks.find((c) => c.component === "postgresql")?.status,
      "healthy",
    );
    assert.equal(
      healthData.checks.find((c) => c.component === "asterisk_ami")?.status,
      "healthy",
    );
    console.log("[PASS] Admin login + /api/v1/auth/me + live PostgreSQL & Asterisk AMI health verified");

    // 4. Settings optimistic concurrency & update
    const settingsGet = await apiFetch("/api/v1/settings", { cookie: adminCookie });
    assert.equal(settingsGet.res.status, 200);
    const currentSettings = settingsGet.json?.data as {
      name: string;
      timezone: string;
      recordingEnabled: boolean;
      recordingConsentRequired: boolean;
      retentionDays: number;
      sessionTtlHours: number;
      version: number;
    };

    const settingsPatch = await apiFetch("/api/v1/settings", {
      method: "PATCH",
      cookie: adminCookie,
      body: {
        name: currentSettings.name,
        timezone: currentSettings.timezone,
        recordingEnabled: currentSettings.recordingEnabled,
        recordingConsentRequired: currentSettings.recordingConsentRequired,
        retentionDays: currentSettings.retentionDays,
        sessionTtlHours: currentSettings.sessionTtlHours,
        version: currentSettings.version,
      },
    });
    assert.equal(settingsPatch.res.status, 200);

    // Stale version must return 409 CONFLICT
    const stalePatch = await apiFetch("/api/v1/settings", {
      method: "PATCH",
      cookie: adminCookie,
      body: {
        name: currentSettings.name,
        timezone: currentSettings.timezone,
        recordingEnabled: currentSettings.recordingEnabled,
        recordingConsentRequired: currentSettings.recordingConsentRequired,
        retentionDays: currentSettings.retentionDays,
        sessionTtlHours: currentSettings.sessionTtlHours,
        version: currentSettings.version,
      },
    });
    assert.equal(stalePatch.res.status, 409, "Stale settings version must return 409 CONFLICT");
    console.log("[PASS] Settings update and optimistic concurrency (409 on stale version) verified");

    // 5. Create temporary Manager, Agent, Auditor users and verify server-side RBAC
    const suffix = Date.now();
    const roleSpecs = [
      { role: "MANAGER", email: `mgr-${suffix}@gtapbx.local`, ext: undefined },
      { role: "AGENT", email: `agt-${suffix}@gtapbx.local`, ext: "101" },
      { role: "AUDITOR", email: `aud-${suffix}@gtapbx.local`, ext: undefined },
    ] as const;

    const testPass = "Phase2RbacTestPass#2026";
    for (const spec of roleSpecs) {
      testEmails.push(spec.email);
      const created = await apiFetch("/api/v1/users", {
        method: "POST",
        cookie: adminCookie,
        body: {
          email: spec.email,
          displayName: `Test ${spec.role}`,
          password: testPass,
          role: spec.role,
          extensionNumber: spec.ext,
        },
      });
      assert.equal(created.res.status, 201, `Failed to create ${spec.role}: ${JSON.stringify(created.json)}`);
    }

    // MANAGER checks
    const mgrCookie = await login(roleSpecs[0].email, testPass);
    assert.equal((await apiFetch("/api/v1/settings", { cookie: mgrCookie })).res.status, 200);
    assert.equal((await apiFetch("/api/v1/audit", { cookie: mgrCookie })).res.status, 200);
    assert.equal((await apiFetch("/api/v1/users", { cookie: mgrCookie })).res.status, 403);
    assert.equal(
      (
        await apiFetch("/api/v1/settings", {
          method: "PATCH",
          cookie: mgrCookie,
          body: { ...currentSettings, version: currentSettings.version + 1 },
        })
      ).res.status,
      403,
    );

    // AGENT checks
    const agtCookie = await login(roleSpecs[1].email, testPass);
    const agtHealth = await apiFetch("/api/v1/health", { cookie: agtCookie });
    assert.equal(agtHealth.res.status, 200);
    assert.equal((agtHealth.json?.data as Record<string, unknown>)?.telephonyRecords, undefined);
    assert.equal((await apiFetch("/api/v1/settings", { cookie: agtCookie })).res.status, 403);
    assert.equal((await apiFetch("/api/v1/users", { cookie: agtCookie })).res.status, 403);
    assert.equal((await apiFetch("/api/v1/audit", { cookie: agtCookie })).res.status, 403);

    // AUDITOR checks
    const audCookie = await login(roleSpecs[2].email, testPass);
    assert.equal((await apiFetch("/api/v1/settings", { cookie: audCookie })).res.status, 200);
    assert.equal((await apiFetch("/api/v1/users", { cookie: audCookie })).res.status, 200);
    assert.equal((await apiFetch("/api/v1/audit", { cookie: audCookie })).res.status, 200);
    assert.equal(
      (
        await apiFetch("/api/v1/settings", {
          method: "PATCH",
          cookie: audCookie,
          body: { ...currentSettings, version: currentSettings.version + 1 },
        })
      ).res.status,
      403,
    );
    assert.equal(
      (
        await apiFetch("/api/v1/users", {
          method: "POST",
          cookie: audCookie,
          body: {
            email: `blocked-${suffix}@gtapbx.local`,
            displayName: "Blocked",
            password: testPass,
            role: "AGENT",
          },
        })
      ).res.status,
      403,
    );
    console.log("[PASS] Server-side RBAC verified across ADMIN, MANAGER, AGENT, and AUDITOR");

    // 6. Session expiry enforcement proof
    const mgrHash = hashSessionToken(mgrCookie);
    await prisma.session.update({
      where: { tokenHash: mgrHash },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });
    const expiredCheck = await apiFetch("/api/v1/auth/me", { cookie: mgrCookie });
    assert.equal(expiredCheck.res.status, 401, "Expired session must return 401");
    console.log("[PASS] Server-side session expiry enforced (401 on expired session)");

    // 7. Logout session revocation proof
    const logoutRes = await apiFetch("/api/v1/auth/logout", {
      method: "POST",
      cookie: adminCookie,
    });
    assert.equal(logoutRes.res.status, 200);
    const afterLogout = await apiFetch("/api/v1/auth/me", { cookie: adminCookie });
    assert.equal(afterLogout.res.status, 401, "Revoked session cookie must return 401 after logout");
    console.log("[PASS] Logout revokes session server-side (401 on cookie replay)");

    console.log("=== ALL PHASE 2 AUTH, RBAC & SESSION TESTS PASSED ===");
  } finally {
    if (testEmails.length > 0) {
      await prisma.user.deleteMany({
        where: { email: { in: testEmails } },
      });
    }
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error("[FAIL]", err);
  process.exit(1);
});
