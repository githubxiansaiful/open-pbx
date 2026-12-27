import assert from "node:assert/strict";
import test from "node:test";
import { validateAndGenerateExtensionConfig } from "../../lib/pbx-config-generator.ts";
import { hasPermission } from "../../lib/rbac.ts";
import {
  buildIceServersFromEnv,
  resolveSoftphoneWebSocketUrls,
} from "../../lib/webrtc-config.ts";

test("Asterisk config generator emits DTLS-SRTP WebRTC endpoints and dual-ring internal dialplan", () => {
  const res = validateAndGenerateExtensionConfig(
    [
      {
        number: "101",
        displayName: "Lab User 101",
        callerIdName: "Lab User 101",
        callerIdNumber: "101",
        sipUsername: "101",
        sipSecret: "SuperSecret101!",
        voicemailEnabled: true,
        voicemailPin: "1234",
        maxContacts: 2,
        webrtcEnabled: true,
        enabled: true,
      },
    ],
    { externalIp: "127.0.0.1" },
  );

  assert.equal(res.valid, true);
  assert.ok(res.bundle);
  assert.deepEqual(res.bundle.enabledWebrtcEndpoints, ["101-webrtc"]);

  const pjsip = res.bundle.files["pjsip_endpoints.conf"];
  assert.ok(pjsip.includes("[101-webrtc](webrtc-endpoint)"));
  assert.ok(pjsip.includes("webrtc=yes"));
  assert.ok(pjsip.includes("dtls_auto_generate_cert=yes"));
  assert.ok(pjsip.includes("media_encryption=dtls"));
  assert.ok(pjsip.includes("ice_support=yes"));
  assert.ok(pjsip.includes("rtcp_mux=yes"));

  const internal = res.bundle.files["extensions_internal.conf"];
  assert.ok(internal.includes("PJSIP_DIAL_CONTACTS(101)"));
  assert.ok(internal.includes("PJSIP_DIAL_CONTACTS(101-webrtc)"));
});

test("webrtc-config parses STUN/TURN servers and chooses WSS on HTTPS pages", () => {
  const ice = buildIceServersFromEnv({
    WEBRTC_STUN_URLS: "stun:stun1.example.com:3478, stun:stun2.example.com:3478",
    WEBRTC_TURN_URL: "turns:turn.example.com:5349",
    WEBRTC_TURN_USERNAME: "turnuser",
    WEBRTC_TURN_CREDENTIAL: "turnpass",
  });
  assert.equal(ice.length, 2);
  assert.deepEqual(ice[0].urls, ["stun:stun1.example.com:3478", "stun:stun2.example.com:3478"]);
  assert.equal(ice[1].urls, "turns:turn.example.com:5349");
  assert.equal(ice[1].username, "turnuser");

  const httpsUrls = resolveSoftphoneWebSocketUrls({}, true);
  assert.equal(httpsUrls.preferredTransportUrl, "wss://127.0.0.1:8089/ws");
  const httpUrls = resolveSoftphoneWebSocketUrls({}, false);
  assert.equal(httpUrls.preferredTransportUrl, "ws://127.0.0.1:8088/ws");
});

test("RBAC restricts browser softphone to ADMIN, MANAGER, and AGENT (denies AUDITOR)", () => {
  assert.equal(hasPermission("ADMIN", "softphone:use"), true);
  assert.equal(hasPermission("MANAGER", "softphone:use"), true);
  assert.equal(hasPermission("AGENT", "softphone:use"), true);
  assert.equal(hasPermission("AUDITOR", "softphone:use"), false);
});
