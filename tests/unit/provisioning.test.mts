import assert from "node:assert/strict";
import crypto from "node:crypto";
import test from "node:test";
import { decryptSecret, encryptSecret, generateSipSecret } from "../../lib/crypto.ts";
import {
  validateAndGenerateExtensionConfig,
  type ProvisionableExtension,
} from "../../lib/pbx-config-generator.ts";

test("AES-256-GCM secret encryption round-trips cleanly and detects tampering", () => {
  process.env.ENCRYPTION_KEY = crypto.randomBytes(32).toString("hex");
  const secret = generateSipSecret(20);
  const enc1 = encryptSecret(secret);
  const enc2 = encryptSecret(secret);

  assert.notEqual(enc1, enc2, "Unique IV must yield distinct ciphertexts");
  assert.equal(decryptSecret(enc1), secret);
  assert.equal(decryptSecret(enc2), secret);

  // Tamper with ciphertext byte
  const tampered = enc1.slice(0, -2) + (enc1.endsWith("00") ? "ff" : "00");
  assert.throws(() => decryptSecret(tampered));
});

function sampleExt(num: string, overrides: Partial<ProvisionableExtension> = {}): ProvisionableExtension {
  return {
    number: num,
    displayName: `User ${num}`,
    callerIdName: `User ${num}`,
    callerIdNumber: num,
    sipUsername: num,
    sipSecret: "ValidSipSecret123456",
    voicemailEnabled: true,
    voicemailPin: "1234",
    maxContacts: 2,
    enabled: true,
    ...overrides,
  };
}

test("deterministic Asterisk generator produces identical hashes regardless of input order", () => {
  const resA = validateAndGenerateExtensionConfig([sampleExt("102"), sampleExt("101")], {
    externalIp: "127.0.0.1",
  });
  const resB = validateAndGenerateExtensionConfig([sampleExt("101"), sampleExt("102")], {
    externalIp: "127.0.0.1",
  });

  assert.equal(resA.valid, true);
  assert.equal(resB.valid, true);
  assert.equal(resA.bundle!.configHash, resB.bundle!.configHash);
  assert.deepEqual(resA.bundle!.enabledNumbers, ["101", "102"]);
  assert.match(resA.bundle!.files["pjsip_endpoints.conf"], /\[101\]\(lab-endpoint\)/);
  assert.match(resA.bundle!.files["extensions_internal.conf"], /exten => 102,1,NoOp/);
  assert.match(resA.bundle!.files["voicemail_boxes.conf"], /^101 => 1234,User 101/m);
});

test("Asterisk generator rejects dialplan injection, newlines, wildcards, duplicates, and empty enabled sets", () => {
  const injection = validateAndGenerateExtensionConfig(
    [sampleExt("103", { displayName: "Evil ${SHELL(id)}" })],
    { externalIp: "127.0.0.1" },
  );
  assert.equal(injection.valid, false);

  const newlineInjection = validateAndGenerateExtensionConfig(
    [sampleExt("103", { sipSecret: "ValidSecret12\n[evil]\ntype=endpoint" })],
    { externalIp: "127.0.0.1" },
  );
  assert.equal(newlineInjection.valid, false);

  const wildcardNum = validateAndGenerateExtensionConfig([sampleExt("_10X")], {
    externalIp: "127.0.0.1",
  });
  assert.equal(wildcardNum.valid, false);

  const dup = validateAndGenerateExtensionConfig([sampleExt("101"), sampleExt("101")], {
    externalIp: "127.0.0.1",
  });
  assert.equal(dup.valid, false);

  const allDisabled = validateAndGenerateExtensionConfig([sampleExt("101", { enabled: false })], {
    externalIp: "127.0.0.1",
  });
  assert.equal(allDisabled.valid, false);
});
