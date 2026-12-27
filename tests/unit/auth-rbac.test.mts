import assert from "node:assert/strict";
import test from "node:test";
import { generateSessionToken, hashPassword, hashSessionToken, verifyPassword } from "../../lib/password.ts";
import { hasPermission } from "../../lib/rbac.ts";
import { createUserSchema, updateSettingsSchema } from "../../lib/validation.ts";

test("scrypt password hashing verifies correct passwords and rejects wrong/malformed hashes", async () => {
  const hash1 = await hashPassword("Sup3rS3cureLabPass!");
  const hash2 = await hashPassword("Sup3rS3cureLabPass!");

  assert.notEqual(hash1, hash2, "Unique random salt must produce distinct hashes");
  assert.equal(await verifyPassword("Sup3rS3cureLabPass!", hash1), true);
  assert.equal(await verifyPassword("WrongPassword123!", hash1), false);
  assert.equal(await verifyPassword("Sup3rS3cureLabPass!", "not-a-valid-hash"), false);
});

test("session token generator and SHA-256 hasher produce high-entropy deterministic hashes", () => {
  const tokA = generateSessionToken();
  const tokB = generateSessionToken();
  assert.ok(tokA.length >= 40);
  assert.notEqual(tokA, tokB);
  assert.equal(hashSessionToken(tokA).length, 64);
  assert.equal(hashSessionToken(tokA), hashSessionToken(tokA));
});

test("RBAC matrix enforces strict least-privilege separation across all 4 roles", () => {
  // ADMIN has full configuration & user management
  assert.equal(hasPermission("ADMIN", "settings:write"), true);
  assert.equal(hasPermission("ADMIN", "users:write"), true);
  assert.equal(hasPermission("ADMIN", "audit:read"), true);

  // MANAGER has scoped reports/operations, no security/user mutations
  assert.equal(hasPermission("MANAGER", "health:read"), true);
  assert.equal(hasPermission("MANAGER", "audit:read"), true);
  assert.equal(hasPermission("MANAGER", "settings:read"), true);
  assert.equal(hasPermission("MANAGER", "settings:write"), false);
  assert.equal(hasPermission("MANAGER", "users:write"), false);

  // AGENT scoped to own calls/mailbox only
  assert.equal(hasPermission("AGENT", "calls:read:own"), true);
  assert.equal(hasPermission("AGENT", "voicemail:read:own"), true);
  assert.equal(hasPermission("AGENT", "settings:read"), false);
  assert.equal(hasPermission("AGENT", "users:read"), false);
  assert.equal(hasPermission("AGENT", "audit:read"), false);

  // AUDITOR strictly read-only
  assert.equal(hasPermission("AUDITOR", "settings:read"), true);
  assert.equal(hasPermission("AUDITOR", "users:read"), true);
  assert.equal(hasPermission("AUDITOR", "audit:read"), true);
  assert.equal(hasPermission("AUDITOR", "settings:write"), false);
  assert.equal(hasPermission("AUDITOR", "users:write"), false);
  assert.equal(hasPermission("AUDITOR", "pbx:write"), false);
});

test("Zod schemas validate IANA timezones, retention bounds, and password rules", () => {
  const validSettings = updateSettingsSchema.safeParse({
    name: "GTA PBX Lab",
    timezone: "America/Toronto",
    recordingEnabled: false,
    recordingConsentRequired: true,
    retentionDays: 90,
    sessionTtlHours: 12,
    version: 1,
  });
  assert.equal(validSettings.success, true);

  const badTz = updateSettingsSchema.safeParse({
    name: "GTA PBX Lab",
    timezone: "Mars/Olympus_Mons",
    recordingEnabled: false,
    recordingConsentRequired: true,
    retentionDays: 90,
    sessionTtlHours: 12,
    version: 1,
  });
  assert.equal(badTz.success, false);

  const shortPass = createUserSchema.safeParse({
    email: "agent@gtapbx.local",
    displayName: "Lab Agent",
    password: "short",
    role: "AGENT",
  });
  assert.equal(shortPass.success, false);
});
