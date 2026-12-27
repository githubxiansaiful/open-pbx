import assert from "node:assert/strict";
import test from "node:test";
import {
  evaluateInboundRoute,
  evaluateOutboundRoute,
  matchDialPattern,
  type EvaluableInboundRoute,
  type EvaluableOutboundRoute,
} from "../../lib/routing-engine.ts";
import { validateAndGenerateExtensionConfig } from "../../lib/pbx-config-generator.ts";

test("matchDialPattern evaluates digits, X, Z, N, and trailing dot safely", () => {
  assert.equal(matchDialPattern("9555XXXX", "95551234"), true);
  assert.equal(matchDialPattern("9555XXXX", "9555123"), false);
  assert.equal(matchDialPattern("1NXXNXXXXXX", "14165551212"), true);
  assert.equal(matchDialPattern("1NXXNXXXXXX", "10165551212"), false);
  assert.equal(matchDialPattern("011.", "011442079460000"), true);
  assert.equal(matchDialPattern("9555XXXX", "95551234;evil"), false);
});

test("evaluateOutboundRoute enforces priority, normalization, permission hierarchy, and default deny", () => {
  const routes: EvaluableOutboundRoute[] = [
    {
      id: "r-nat",
      name: "National 11-digit",
      priority: 200,
      pattern: "1NXXNXXXXXX",
      stripDigits: 0,
      prependDigits: "",
      requiredPermission: "NATIONAL",
      callerIdOverride: null,
      primaryTrunkSlug: "carrier-b",
      primaryTrunkEnabled: true,
      secondaryTrunkSlug: null,
      secondaryTrunkEnabled: false,
      enabled: true,
    },
    {
      id: "r-local",
      name: "Local Lab 555",
      priority: 50,
      pattern: "9555XXXX",
      stripDigits: 1,
      prependDigits: "1416",
      requiredPermission: "LOCAL",
      callerIdOverride: null,
      primaryTrunkSlug: "sim-a",
      primaryTrunkEnabled: true,
      secondaryTrunkSlug: "sim-b",
      secondaryTrunkEnabled: true,
      enabled: true,
    },
  ];

  // INTERNAL_ONLY denied even on LOCAL route
  const deniedInternal = evaluateOutboundRoute("INTERNAL_ONLY", "95551234", routes);
  assert.equal(deniedInternal.allowed, false);

  // LOCAL allowed on LOCAL route with normalization + failover trunk sequence
  const okLocal = evaluateOutboundRoute("LOCAL", "95551234", routes);
  assert.equal(okLocal.allowed, true);
  assert.equal(okLocal.normalizedNumber, "14165551234");
  assert.deepEqual(okLocal.trunkSequence, ["sim-a", "sim-b"]);

  // LOCAL denied on NATIONAL route
  const deniedNat = evaluateOutboundRoute("LOCAL", "14165551212", routes);
  assert.equal(deniedNat.allowed, false);

  // Unmatched international number denied by default
  const deniedIntl = evaluateOutboundRoute("INTERNATIONAL", "011442079460000", routes);
  assert.equal(deniedIntl.allowed, false);
});

test("evaluateInboundRoute prefers exact DID over ANY fallback", () => {
  const routes: EvaluableInboundRoute[] = [
    {
      id: "any",
      name: "Catch All",
      didPattern: "ANY",
      trunkId: null,
      priority: 10,
      destinationType: "VOICEMAIL",
      destinationValue: "102",
      fallbackType: "HANGUP",
      fallbackValue: null,
      enabled: true,
    },
    {
      id: "exact",
      name: "Main Line",
      didPattern: "14165550101",
      trunkId: "t1",
      priority: 100,
      destinationType: "EXTENSION",
      destinationValue: "101",
      fallbackType: "VOICEMAIL",
      fallbackValue: "101",
      enabled: true,
    },
  ];

  assert.equal(evaluateInboundRoute("14165550101", "t1", routes)?.id, "exact");
  assert.equal(evaluateInboundRoute("14165559999", "t1", routes)?.id, "any");
});

test("Asterisk config generator isolates INTERNAL_ONLY context from outbound trunk routes", () => {
  const res = validateAndGenerateExtensionConfig(
    [
      {
        number: "101",
        displayName: "User 101",
        callerIdName: "User 101",
        callerIdNumber: "101",
        sipUsername: "101",
        sipSecret: "ValidSipSecret123456",
        voicemailEnabled: true,
        voicemailPin: "1234",
        outboundPermission: "LOCAL",
        maxContacts: 2,
        enabled: true,
      },
      {
        number: "102",
        displayName: "User 102",
        callerIdName: "User 102",
        callerIdNumber: "102",
        sipUsername: "102",
        sipSecret: "ValidSipSecret654321",
        voicemailEnabled: true,
        voicemailPin: "5678",
        outboundPermission: "INTERNAL_ONLY",
        maxContacts: 2,
        enabled: true,
      },
    ],
    {
      externalIp: "127.0.0.1",
      trunks: [
        {
          id: "t1",
          name: "Sim Carrier",
          slug: "sim-1",
          providerType: "SIMULATED_LOCAL",
          host: "host.docker.internal",
          port: 5080,
          transport: "udp",
          username: null,
          secret: null,
          fromDomain: null,
          outboundCallerId: "14165550100",
          callerIdPolicy: "FORCE_TRUNK",
          matchIp: "172.29.40.1",
          maxChannels: 5,
          enabled: true,
        },
      ],
      outboundRoutes: [
        {
          id: "11111111-1111-1111-1111-111111111111",
          name: "Sim Local",
          priority: 100,
          pattern: "9555XXXX",
          stripDigits: 1,
          prependDigits: "1416",
          requiredPermission: "LOCAL",
          callerIdOverride: null,
          primaryTrunkId: "t1",
          secondaryTrunkId: null,
          enabled: true,
        },
      ],
    },
  );

  assert.equal(res.valid, true);
  const outConf = res.bundle!.files["extensions_outbound.conf"];
  const internalOnlySection = outConf.slice(
    outConf.indexOf("[from-internal-INTERNAL_ONLY]"),
    outConf.indexOf("[from-internal-LOCAL]"),
  );
  const localSection = outConf.slice(
    outConf.indexOf("[from-internal-LOCAL]"),
    outConf.indexOf("[from-internal-NATIONAL]"),
  );
  assert.equal(internalOnlySection.includes("out-route-"), false);
  assert.equal(localSection.includes("out-route-100-11111111"), true);
});
