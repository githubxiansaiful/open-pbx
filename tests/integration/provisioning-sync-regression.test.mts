/**
 * Automated Regression Test Suite:
 * SIP / WebRTC Secret Rotation, Asterisk Configuration Synchronization,
 * Full Telephony Feature Provisioning Pipeline, and Container Restart Persistence.
 */
import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import dgram from "node:dgram";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";

function loadEnv() {
  const envPath = path.join(process.cwd(), ".env");
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const idx = trimmed.indexOf("=");
    if (idx === -1) continue;
    const k = trimmed.slice(0, idx).trim();
    const v = trimmed.slice(idx + 1).trim().replace(/^"|"$/g, "");
    if (!(k in process.env)) process.env[k] = v;
  }
}

loadEnv();

const AGENT_PORT = Number(process.env.TEST_AGENT_PORT ?? "4005");
const WEB_PORT = Number(process.env.TEST_WEB_PORT ?? "3005");
const AGENT_URL = `http://127.0.0.1:${AGENT_PORT}`;
const BASE_URL = `http://127.0.0.1:${WEB_PORT}`;
const AGENT_TOKEN = (process.env.PBX_AGENT_TOKEN ?? "").trim();
const SIP_PORT = Number(process.env.ASTERISK_SIP_PORT ?? "5062");
const AMI_HOST = (process.env.AMI_HOST ?? "127.0.0.1").trim();
const AMI_PORT = Number(process.env.AMI_PORT ?? "5038");
const AMI_PROV_USER = (process.env.AMI_PROVISION_USERNAME ?? "gta_pbx_provision").trim();
const AMI_PROV_SECRET = (process.env.AMI_PROVISION_SECRET ?? "").trim();
const ADMIN_EMAIL = (process.env.BOOTSTRAP_ADMIN_EMAIL ?? "admin@gtapbx.local").trim();
const ADMIN_PASSWORD = (process.env.BOOTSTRAP_ADMIN_PASSWORD ?? "").trim();

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const sha256 = (s: string) => crypto.createHash("sha256").update(s, "utf8").digest("hex");
const md5 = (s: string) => crypto.createHash("md5").update(s, "utf8").digest("hex");

function parseSipMessage(raw: string) {
  const [head] = raw.split("\r\n\r\n");
  const lines = head.split("\r\n");
  const first = lines[0] ?? "";
  const headers: Record<string, string> = {};
  for (let i = 1; i < lines.length; i++) {
    const idx = lines[i].indexOf(":");
    if (idx === -1) continue;
    headers[lines[i].slice(0, idx).trim().toLowerCase()] = lines[i].slice(idx + 1).trim();
  }
  const m = first.match(/^SIP\/2\.0\s+(\d{3})\s*(.*)$/);
  return {
    statusCode: m ? Number(m[1]) : 0,
    headers,
  };
}

function parseDigest(header: string) {
  const out: Record<string, string> = {};
  const re = /([a-zA-Z0-9_-]+)=("([^"]*)"|([^,\s]+))/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(header)) !== null) {
    out[m[1]] = m[3] ?? m[4] ?? "";
  }
  return out;
}

/**
 * Minimal UDP SIP User Agent to verify live Asterisk Digest REGISTER authentication.
 */
async function attemptSipRegister(username: string, secret: string, expires = 30): Promise<number> {
  const sock = dgram.createSocket("udp4");
  await new Promise<void>((resolve, reject) => {
    sock.once("error", reject);
    sock.bind(0, "127.0.0.1", () => resolve());
  });
  const localPort = sock.address().port;
  const callId = `${crypto.randomUUID()}@127.0.0.1`;
  const fromTag = crypto.randomBytes(6).toString("hex");
  let cseq = 1;

  const sendAndWait = (extraHeaders: string[] = []): Promise<ReturnType<typeof parseSipMessage>> =>
    new Promise((resolve, reject) => {
      const branch = `z9hG4bK${crypto.randomBytes(8).toString("hex")}`;
      const uri = `sip:127.0.0.1:${SIP_PORT}`;
      const msg = [
        `REGISTER ${uri} SIP/2.0`,
        `Via: SIP/2.0/UDP 127.0.0.1:${localPort};branch=${branch};rport`,
        `From: <sip:${username}@127.0.0.1>;tag=${fromTag}`,
        `To: <sip:${username}@127.0.0.1>`,
        `Call-ID: ${callId}`,
        `CSeq: ${cseq} REGISTER`,
        `Contact: <sip:${username}@127.0.0.1:${localPort}>`,
        "Max-Forwards: 70",
        `Expires: ${expires}`,
        ...extraHeaders,
        "Content-Length: 0",
        "",
        "",
      ].join("\r\n");

      const timer = setTimeout(() => {
        sock.removeListener("message", onMsg);
        reject(new Error(`SIP REGISTER timeout for ${username}`));
      }, 5000);

      const onMsg = (buf: Buffer) => {
        const parsed = parseSipMessage(buf.toString("utf8"));
        if (parsed.headers["call-id"] !== callId) return;
        if (parsed.statusCode >= 100 && parsed.statusCode < 200) return;
        clearTimeout(timer);
        sock.removeListener("message", onMsg);
        resolve(parsed);
      };

      sock.on("message", onMsg);
      sock.send(Buffer.from(msg, "utf8"), SIP_PORT, "127.0.0.1");
    });

  try {
    const r1 = await sendAndWait();
    if (r1.statusCode === 200) return 200;
    if (r1.statusCode !== 401 && r1.statusCode !== 407) return r1.statusCode;

    const challenge = r1.headers["www-authenticate"] ?? r1.headers["proxy-authenticate"] ?? "";
    const d = parseDigest(challenge);
    const uri = `sip:127.0.0.1:${SIP_PORT}`;
    const ha1 = md5(`${username}:${d.realm}:${secret}`);
    const ha2 = md5(`REGISTER:${uri}`);
    const response = d.qop
      ? md5(`${ha1}:${d.nonce}:00000001:abcdef12:auth:${ha2}`)
      : md5(`${ha1}:${d.nonce}:${ha2}`);

    const authHeader = d.qop
      ? `Authorization: Digest username="${username}", realm="${d.realm}", nonce="${d.nonce}", uri="${uri}", response="${response}", algorithm=MD5, qop=auth, nc=00000001, cnonce="abcdef12"`
      : `Authorization: Digest username="${username}", realm="${d.realm}", nonce="${d.nonce}", uri="${uri}", response="${response}", algorithm=MD5`;

    cseq++;
    const r2 = await sendAndWait([authHeader]);
    return r2.statusCode;
  } finally {
    sock.close();
  }
}

/**
 * Queries Asterisk runtime PJSIP auths via AMI and returns ONLY hashed passwords.
 */
async function fetchRuntimeAuthHashes(): Promise<Map<string, { username: string; passwordSha256: string }>> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: AMI_HOST, port: AMI_PORT });
    let buf = "";
    let banner = false;
    const out = new Map<string, { username: string; passwordSha256: string }>();

    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error("AMI PJSIPShowAuths timed out"));
    }, 8000);

    socket.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });

    socket.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      if (!banner && buf.includes("\r\n")) {
        buf = buf.slice(buf.indexOf("\r\n") + 2);
        banner = true;
        socket.write(
          `Action: Login\r\nUsername: ${AMI_PROV_USER}\r\nSecret: ${AMI_PROV_SECRET}\r\nEvents: off\r\nActionID: l1\r\n\r\n`,
        );
      }
      while (buf.includes("\r\n\r\n")) {
        const raw = buf.slice(0, buf.indexOf("\r\n\r\n"));
        buf = buf.slice(buf.indexOf("\r\n\r\n") + 4);
        const obj: Record<string, string> = {};
        for (const line of raw.split("\r\n")) {
          const i = line.indexOf(":");
          if (i > -1) obj[line.slice(0, i).trim()] = line.slice(i + 1).trim();
        }
        if (obj.ActionID === "l1" && obj.Response === "Success") {
          socket.write("Action: PJSIPShowAuths\r\nActionID: a1\r\n\r\n");
        } else if (obj.ActionID === "a1") {
          if (obj.Event === "AuthList" && obj.ObjectName) {
            out.set(obj.ObjectName, {
              username: obj.Username ?? "",
              passwordSha256: sha256(obj.Password ?? ""),
            });
          } else if (obj.Event === "AuthListComplete") {
            clearTimeout(timer);
            socket.write("Action: Logoff\r\n\r\n");
            socket.end();
            resolve(out);
          }
        }
      }
    });
  });
}

function asteriskCli(cmd: string): string {
  return execFileSync("docker", ["exec", "gta-pbx-asterisk", "asterisk", "-rx", cmd], {
    encoding: "utf8",
  });
}

async function api(
  urlPath: string,
  cookie: string,
  method = "GET",
  body?: unknown,
): Promise<{ status: number; json: Record<string, unknown> }> {
  const headers: Record<string, string> = {
    Origin: BASE_URL,
    Cookie: cookie,
  };
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  const res = await fetch(`${BASE_URL}${urlPath}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const json = (await res.json()) as Record<string, unknown>;
  return { status: res.status, json };
}

async function waitForHttp(url: string, headers: Record<string, string> = {}, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { headers });
      if (res.ok) return;
    } catch {
      // retry
    }
    await sleep(400);
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function waitForAmiReady(timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const auths = await fetchRuntimeAuthHashes();
      if (auths.has("101-auth")) {
        // Give Docker Desktop UDP port-forwarder a moment after AMI binds
        await sleep(1500);
        return;
      }
    } catch {
      // retry
    }
    await sleep(600);
  }
  throw new Error("Timed out waiting for Asterisk AMI PJSIP readiness after restart");
}

async function main() {
  assert.ok(ADMIN_PASSWORD, "BOOTSTRAP_ADMIN_PASSWORD must be set in .env");
  assert.ok(AGENT_TOKEN, "PBX_AGENT_TOKEN must be set in .env");

  const agentLogs: string[] = [];
  const webLogs: string[] = [];

  const agentProc: ChildProcess = spawn(process.execPath, ["services/pbx-agent/index.mts"], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PBX_AGENT_PORT: String(AGENT_PORT),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  agentProc.stdout?.on("data", (d) => agentLogs.push(d.toString("utf8")));
  agentProc.stderr?.on("data", (d) => agentLogs.push(d.toString("utf8")));

  const nextBin = path.join(process.cwd(), "node_modules", "next", "dist", "bin", "next");
  const webProc: ChildProcess = spawn(
    process.execPath,
    [nextBin, "start", "-H", "127.0.0.1", "-p", String(WEB_PORT)],
    {
      cwd: process.cwd(),
      env: {
        ...process.env,
        NODE_ENV: "production",
        PBX_AGENT_URL: AGENT_URL,
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  webProc.stdout?.on("data", (d) => webLogs.push(d.toString("utf8")));
  webProc.stderr?.on("data", (d) => webLogs.push(d.toString("utf8")));

  const observedSecrets: string[] = [];
  let cookie = "";

  // IDs for cleanup
  let ext109Id: string | null = null;
  let trunkId: string | null = null;
  let inboundId: string | null = null;
  let outboundId: string | null = null;
  let ivrId: string | null = null;
  let rgId: string | null = null;
  let queueId: string | null = null;
  let schedId: string | null = null;

  try {
    await waitForHttp(`${AGENT_URL}/internal/health`, {
      Authorization: `Bearer ${AGENT_TOKEN}`,
    });
    await waitForHttp(`${BASE_URL}/login`);

    // Wait until agent AMI reaches connected
    for (let i = 0; i < 20; i++) {
      const h = await fetch(`${AGENT_URL}/internal/health`, {
        headers: { Authorization: `Bearer ${AGENT_TOKEN}` },
      });
      const hb = (await h.json()) as { amiStatus?: string };
      if (hb.amiStatus === "connected") break;
      await sleep(300);
    }

    // Login as Admin
    const loginRes = await fetch(`${BASE_URL}/api/v1/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: BASE_URL },
      body: JSON.stringify({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }),
    });
    assert.equal(loginRes.status, 200, "Admin login must succeed");
    const setCookie = loginRes.headers.get("set-cookie") ?? "";
    cookie = setCookie.split(";")[0];
    assert.ok(cookie.includes("="), "Session cookie required");

    // -------------------------------------------------------------------------
    // 1. Extension 101 SIP Secret Rotation (Atomic Apply + Runtime Auth Verify)
    // -------------------------------------------------------------------------
    const list1 = await api("/api/v1/extensions", cookie);
    assert.equal(list1.status, 200);
    const exts1 = (list1.json.data as { extensions: Array<{ id: string; number: string; secretVersion: number; webrtcSecretVersion: number }> }).extensions;
    const ext101 = exts1.find((e) => e.number === "101");
    assert.ok(ext101, "Extension 101 must exist");

    // First rotation gives us a known baseline secretA that is live in Asterisk
    const rot101A = await api(`/api/v1/extensions/${ext101.id}/rotate-secret`, cookie, "POST", {
      scope: "sip",
      applyNow: true,
    });
    assert.equal(rot101A.status, 200);
    const rot101AData = rot101A.json.data as {
      appliedToAsterisk: boolean;
      syncStatus: string;
      appliedRevisionNumber: number | null;
      verifiedAuths: string[];
      oneTimeCredentials: { sipSecret: string; sipUsername: string };
    };
    assert.equal(rot101AData.appliedToAsterisk, true, "SIP rotation must report active ONLY after apply+verify");
    assert.equal(rot101AData.syncStatus, "APPLIED");
    assert.ok(rot101AData.appliedRevisionNumber && rot101AData.appliedRevisionNumber > 0);
    assert.ok(rot101AData.verifiedAuths.includes("101-auth"));
    assert.ok(rot101AData.verifiedAuths.includes("101-webrtc-auth"));
    const secret101Prev = rot101AData.oneTimeCredentials.sipSecret;
    observedSecrets.push(secret101Prev);

    assert.equal(await attemptSipRegister("101", secret101Prev), 200, "101 baseline secretA must register 200 OK");

    // Capture WebRTC credential BEFORE second SIP rotation to verify isolation
    const wrSessBefore = await api("/api/v1/softphone/session?extension=101", cookie);
    assert.equal(wrSessBefore.status, 200);
    const wrSecretBefore = (wrSessBefore.json.data as { sipSecret: string }).sipSecret;
    observedSecrets.push(wrSecretBefore);
    assert.notEqual(wrSecretBefore, secret101Prev, "WebRTC secret must be strictly separated from regular SIP secret");

    // Second rotation -> secret101Current
    const rot101B = await api(`/api/v1/extensions/${ext101.id}/rotate-secret`, cookie, "POST", {
      scope: "sip",
      applyNow: true,
    });
    assert.equal(rot101B.status, 200);
    const rot101BData = rot101B.json.data as {
      appliedToAsterisk: boolean;
      syncStatus: string;
      secretVersion: number;
      webrtcSecretVersion: number;
      oneTimeCredentials: { sipSecret: string };
    };
    assert.equal(rot101BData.appliedToAsterisk, true);
    assert.equal(rot101BData.syncStatus, "APPLIED");
    const secret101Current = rot101BData.oneTimeCredentials.sipSecret;
    observedSecrets.push(secret101Current);
    assert.notEqual(secret101Current, secret101Prev);

    // Live SIP client check: new password registers 200 OK, old password rejected 401/403
    assert.equal(
      await attemptSipRegister("101", secret101Current),
      200,
      "Extension 101 newly rotated SIP password must register 200 OK",
    );
    const oldSipStatus = await attemptSipRegister("101", secret101Prev);
    assert.ok(
      oldSipStatus === 401 || oldSipStatus === 403,
      `Previous SIP password must be rejected (401/403), got ${oldSipStatus}`,
    );

    // Verify WebRTC secret was NOT affected by SIP rotation
    const wrSessAfterSipRot = await api("/api/v1/softphone/session?extension=101", cookie);
    assert.equal(
      (wrSessAfterSipRot.json.data as { sipSecret: string }).sipSecret,
      wrSecretBefore,
      "Rotating SIP secret must NOT modify WebRTC secret",
    );

    // Verify manual rollback to the previous applied revision succeeds with full endpoint + auth verification,
    // then re-apply current desired state cleanly!
    const revsBeforeRollback = await api("/api/v1/config/revisions", cookie);
    assert.equal(revsBeforeRollback.status, 200);
    const revRows = (revsBeforeRollback.json.data as { revisions: Array<{ id: string; revisionNumber: number; status: string }> }).revisions;
    const prevRev = revRows.find((r) => r.revisionNumber === rot101AData.appliedRevisionNumber);
    assert.ok(prevRev, "Previous applied revision must exist for rollback verification");

    const rollbackRes = await api("/api/v1/config/rollback", cookie, "POST", {
      targetRevisionId: prevRev.id,
    });
    assert.equal(rollbackRes.status, 200, "Explicit rollback must succeed with endpoint + auth verification");
    assert.equal(await attemptSipRegister("101", secret101Prev), 200, "Rolled-back revision must restore previous SIP secret in Asterisk");
    const postRbNew = await attemptSipRegister("101", secret101Current);
    assert.ok(postRbNew === 401 || postRbNew === 403, "Rolled-back Asterisk must reject newer unapplied secret");

    // Re-apply current desired state and confirm secret101Current is active again
    assert.equal((await api("/api/v1/config/apply", cookie, "POST", {})).status, 200);
    assert.equal(await attemptSipRegister("101", secret101Current), 200, "Re-applying desired state must restore latest SIP secret");
    console.log("[PASS] Extension 101 SIP rotation + explicit rollback + re-apply verified live (200 OK new / 401 old), WebRTC untouched");

    // -------------------------------------------------------------------------
    // 2. Extension 101 WebRTC Secret Rotation (Independent from Regular SIP)
    // -------------------------------------------------------------------------
    const rot101Wr = await api(`/api/v1/extensions/${ext101.id}/rotate-secret`, cookie, "POST", {
      scope: "webrtc",
      applyNow: true,
    });
    assert.equal(rot101Wr.status, 200);
    const rot101WrData = rot101Wr.json.data as {
      scope: string;
      appliedToAsterisk: boolean;
      syncStatus: string;
      secretVersion: number;
      webrtcSecretVersion: number;
      oneTimeCredentials: { sipUsername: string; sipSecret: string };
    };
    assert.equal(rot101WrData.scope, "webrtc");
    assert.equal(rot101WrData.appliedToAsterisk, true);
    assert.equal(rot101WrData.oneTimeCredentials.sipUsername, "101-webrtc");
    assert.equal(rot101WrData.secretVersion, rot101BData.secretVersion, "SIP secretVersion must not change on WebRTC rotation");
    assert.equal(rot101WrData.webrtcSecretVersion, rot101BData.webrtcSecretVersion + 1);
    const wrSecretCurrent = rot101WrData.oneTimeCredentials.sipSecret;
    observedSecrets.push(wrSecretCurrent);
    assert.notEqual(wrSecretCurrent, wrSecretBefore);
    assert.notEqual(wrSecretCurrent, secret101Current);

    // Verify softphone session & Asterisk runtime 101-webrtc-auth match NEW WebRTC secret
    const wrSessAfterWrRot = await api("/api/v1/softphone/session?extension=101", cookie);
    assert.equal((wrSessAfterWrRot.json.data as { sipSecret: string }).sipSecret, wrSecretCurrent);
    const runtimeAuths = await fetchRuntimeAuthHashes();
    assert.equal(runtimeAuths.get("101-webrtc-auth")?.passwordSha256, sha256(wrSecretCurrent));
    assert.equal(runtimeAuths.get("101-auth")?.passwordSha256, sha256(secret101Current));

    // Verify regular SIP client still registers with existing SIP secret
    assert.equal(
      await attemptSipRegister("101", secret101Current),
      200,
      "Regular SIP registration must remain unaffected after WebRTC rotation",
    );
    console.log("[PASS] Extension 101 WebRTC rotation isolated and verified in Asterisk while regular SIP remains active");

    // -------------------------------------------------------------------------
    // 3. Extension Lifecycle: Create, Edit, Disable, Enable, Draft Rotate, Delete
    // -------------------------------------------------------------------------
    const create109 = await api("/api/v1/extensions", cookie, "POST", {
      number: "109",
      displayName: "Sync Regression 109",
      voicemailEnabled: true,
      voicemailPin: "4321",
      outboundPermission: "LOCAL",
      maxContacts: 2,
      webrtcEnabled: true,
      enabled: true,
    });
    assert.equal(create109.status, 201);
    const c109Data = create109.json.data as {
      extension: { id: string; version: number };
      appliedToAsterisk: boolean;
      syncStatus: string;
      oneTimeCredentials: { sipSecret: string; webrtcSecret: string };
    };
    ext109Id = c109Data.extension.id;
    assert.equal(c109Data.appliedToAsterisk, false);
    assert.equal(c109Data.syncStatus, "PENDING_APPLY");
    assert.notEqual(c109Data.oneTimeCredentials.sipSecret, c109Data.oneTimeCredentials.webrtcSecret);
    observedSecrets.push(c109Data.oneTimeCredentials.sipSecret, c109Data.oneTimeCredentials.webrtcSecret);

    // Apply created extension
    const applyCreate = await api("/api/v1/config/apply", cookie, "POST", {});
    assert.equal(applyCreate.status, 200);
    assert.equal(await attemptSipRegister("109", c109Data.oneTimeCredentials.sipSecret), 200);
    // WebRTC secret must NOT authenticate regular SIP endpoint 109
    const crossCheck = await attemptSipRegister("109", c109Data.oneTimeCredentials.webrtcSecret);
    assert.ok(crossCheck === 401 || crossCheck === 403, "WebRTC secret must not work on regular SIP endpoint");

    // Edit extension 109
    const edit109 = await api(`/api/v1/extensions/${ext109Id}`, cookie, "PATCH", {
      displayName: "Sync Regression 109 Edited",
      callerIdName: "Sync Edited",
      version: c109Data.extension.version,
    });
    assert.equal(edit109.status, 200);
    const edit109Ver = (edit109.json.data as { version: number }).version;
    assert.equal((await api("/api/v1/config/apply", cookie, "POST", {})).status, 200);
    assert.match(asteriskCli("pjsip show endpoint 109"), /Sync Edited/);

    // Disable extension 109
    const disable109 = await api(`/api/v1/extensions/${ext109Id}`, cookie, "PATCH", {
      enabled: false,
      version: edit109Ver,
    });
    assert.equal(disable109.status, 200);
    assert.equal((await api("/api/v1/config/apply", cookie, "POST", {})).status, 200);
    const authsDisabled = await fetchRuntimeAuthHashes();
    assert.equal(authsDisabled.has("109-auth"), false, "Disabled extension auth must be removed from Asterisk");

    // Rotating a disabled extension must NOT falsely claim appliedToAsterisk
    const rotDisabled = await api(`/api/v1/extensions/${ext109Id}/rotate-secret`, cookie, "POST", {
      scope: "sip",
      applyNow: true,
    });
    assert.equal(rotDisabled.status, 200);
    const rotDisabledData = rotDisabled.json.data as {
      appliedToAsterisk: boolean;
      syncStatus: string;
      version: number;
      oneTimeCredentials: { sipSecret: string };
    };
    assert.equal(rotDisabledData.appliedToAsterisk, false);
    assert.equal(rotDisabledData.syncStatus, "EXTENSION_DISABLED");
    observedSecrets.push(rotDisabledData.oneTimeCredentials.sipSecret);

    // Re-enable extension 109 & apply
    const enable109 = await api(`/api/v1/extensions/${ext109Id}`, cookie, "PATCH", {
      enabled: true,
      version: rotDisabledData.version,
    });
    assert.equal(enable109.status, 200);
    assert.equal((await api("/api/v1/config/apply", cookie, "POST", {})).status, 200);
    assert.equal(await attemptSipRegister("109", rotDisabledData.oneTimeCredentials.sipSecret), 200);

    // Draft-only rotation (applyNow: false) must remain pending until manual apply
    const draftRot = await api(`/api/v1/extensions/${ext109Id}/rotate-secret`, cookie, "POST", {
      scope: "sip",
      applyNow: false,
    });
    assert.equal(draftRot.status, 200);
    const draftRotData = draftRot.json.data as {
      appliedToAsterisk: boolean;
      syncStatus: string;
      oneTimeCredentials: { sipSecret: string };
    };
    assert.equal(draftRotData.appliedToAsterisk, false);
    assert.equal(draftRotData.syncStatus, "PENDING_APPLY");
    observedSecrets.push(draftRotData.oneTimeCredentials.sipSecret);
    // Before manual apply, Asterisk still rejects the draft secret
    const preApplyStatus = await attemptSipRegister("109", draftRotData.oneTimeCredentials.sipSecret);
    assert.ok(preApplyStatus === 401 || preApplyStatus === 403);
    // After manual apply, Asterisk accepts the draft secret
    assert.equal((await api("/api/v1/config/apply", cookie, "POST", {})).status, 200);
    assert.equal(await attemptSipRegister("109", draftRotData.oneTimeCredentials.sipSecret), 200);

    // Delete extension 109 & apply
    assert.equal((await api(`/api/v1/extensions/${ext109Id}`, cookie, "DELETE")).status, 200);
    ext109Id = null;
    assert.equal((await api("/api/v1/config/apply", cookie, "POST", {})).status, 200);
    const authsAfterDel = await fetchRuntimeAuthHashes();
    assert.equal(authsAfterDel.has("109-auth"), false);
    assert.equal(authsAfterDel.has("109-webrtc-auth"), false);
    console.log("[PASS] Extension lifecycle (create/edit/disable/enable/draft-rotate/delete) synchronized and verified");

    // -------------------------------------------------------------------------
    // 4. Full Provisioning Pipeline: Trunk, Inbound, Outbound, IVR, Ring Group, Queue, Schedule
    // -------------------------------------------------------------------------
    const trunkRes = await api("/api/v1/trunks", cookie, "POST", {
      name: "Sync Test Trunk",
      slug: "synctrunk",
      providerType: "SIMULATED_LOCAL",
      host: "127.0.0.1",
      port: 5099,
      transport: "udp",
      username: "synctrunkuser",
      secret: "SyncTrunkSecret#2026!",
      outboundCallerId: "4165550199",
      callerIdPolicy: "FORCE_TRUNK",
      maxChannels: 4,
      enabled: true,
    });
    assert.equal(trunkRes.status, 201);
    trunkId = (trunkRes.json.data as { id: string }).id;
    observedSecrets.push("SyncTrunkSecret#2026!");

    const outboundRes = await api("/api/v1/routes/outbound", cookie, "POST", {
      name: "Sync Outbound Route",
      priority: 50,
      pattern: "9NXXNXXXXXX",
      stripDigits: 1,
      prependDigits: "",
      requiredPermission: "LOCAL",
      primaryTrunkId: trunkId,
      enabled: true,
    });
    assert.equal(outboundRes.status, 201);
    outboundId = (outboundRes.json.data as { id: string }).id;

    const rgRes = await api("/api/v1/ring-groups", cookie, "POST", {
      name: "Sync Ring Group",
      slug: "syncrg",
      strategy: "RINGALL",
      ringTimeoutSeconds: 15,
      members: ["101", "102"],
      fallbackType: "VOICEMAIL",
      fallbackValue: "101",
      enabled: true,
    });
    assert.equal(rgRes.status, 201);
    rgId = (rgRes.json.data as { id: string }).id;

    const queueRes = await api("/api/v1/queues", cookie, "POST", {
      name: "Sync Call Queue",
      slug: "syncqueue",
      strategy: "RINGALL",
      timeoutSeconds: 15,
      maxWaitSeconds: 30,
      maxCallers: 10,
      wrapupTimeSeconds: 5,
      joinEmpty: true,
      members: [{ extensionNumber: "101", penalty: 0, paused: false }],
      overflowType: "VOICEMAIL",
      overflowValue: "101",
      enabled: true,
    });
    assert.equal(queueRes.status, 201);
    queueId = (queueRes.json.data as { id: string }).id;

    const ivrRes = await api("/api/v1/ivrs", cookie, "POST", {
      name: "Sync IVR Menu",
      slug: "syncivr",
      builtInPrompt: "beep",
      timeoutSeconds: 5,
      maxRetries: 1,
      invalidDestType: "HANGUP",
      invalidDestValue: "hangup",
      timeoutDestType: "EXTENSION",
      timeoutDestValue: "101",
      options: [
        { digit: "1", label: "Ring Group", destinationType: "RING_GROUP", destinationValue: "syncrg" },
        { digit: "2", label: "Queue", destinationType: "QUEUE", destinationValue: "syncqueue" },
      ],
      enabled: true,
    });
    assert.equal(ivrRes.status, 201);
    ivrId = (ivrRes.json.data as { id: string }).id;

    const schedRes = await api("/api/v1/schedules", cookie, "POST", {
      name: "Sync Business Hours",
      slug: "syncsched",
      timezone: "America/Toronto",
      openDestType: "IVR",
      openDestValue: "syncivr",
      closedDestType: "VOICEMAIL",
      closedDestValue: "101",
      windows: [{ dayOfWeek: 1, startTime: "09:00", endTime: "17:00" }],
      holidays: [{ name: "New Year", date: "2027-01-01", allDay: true }],
      enabled: true,
    });
    assert.equal(schedRes.status, 201);
    schedId = (schedRes.json.data as { id: string }).id;

    const inboundRes = await api("/api/v1/routes/inbound", cookie, "POST", {
      name: "Sync Inbound DID",
      didPattern: "4165550199",
      trunkId,
      priority: 10,
      destinationType: "SCHEDULE",
      destinationValue: "syncsched",
      fallbackType: "VOICEMAIL",
      fallbackValue: "101",
      enabled: true,
    });
    assert.equal(inboundRes.status, 201);
    inboundId = (inboundRes.json.data as { id: string }).id;

    const applyAll = await api("/api/v1/config/apply", cookie, "POST", {});
    assert.equal(applyAll.status, 200, "Full telephony config bundle must apply and verify cleanly");

    // Verify all 7 feature areas are loaded in Asterisk runtime
    const runtimeWithTrunk = await fetchRuntimeAuthHashes();
    assert.equal(
      runtimeWithTrunk.get("trunk-synctrunk-auth")?.passwordSha256,
      sha256("SyncTrunkSecret#2026!"),
      "SIP trunk auth must be synchronized and verified in Asterisk",
    );
    assert.match(asteriskCli("dialplan show from-trunk"), /4165550199/);
    const localCtxOut = asteriskCli("dialplan show from-internal-LOCAL");
    const routeCtxMatch = localCtxOut.match(/out-route-50-[a-f0-9]+/);
    assert.ok(routeCtxMatch, `Expected included outbound route context in from-internal-LOCAL, got: ${localCtxOut}`);
    assert.match(asteriskCli(`dialplan show ${routeCtxMatch[0]}`), /_9NXXNXXXXXX/);
    assert.match(asteriskCli("dialplan show ivr-syncivr"), /ringgroup-syncrg/);
    assert.match(asteriskCli("dialplan show ringgroup-syncrg"), /PJSIP_DIAL_CONTACTS/);
    assert.match(asteriskCli("queue show syncqueue"), /syncqueue/);
    assert.match(asteriskCli("dialplan show schedule-syncsched"), /GotoIfTime/);
    console.log("[PASS] Full provisioning sync verified for Trunks, Inbound/Outbound Routes, IVR, Ring Groups, Queues, and Business Hours");

    // Clean up temporary routing/flow objects and re-apply
    assert.equal((await api(`/api/v1/routes/inbound/${inboundId}`, cookie, "DELETE")).status, 200);
    inboundId = null;
    assert.equal((await api(`/api/v1/schedules/${schedId}`, cookie, "DELETE")).status, 200);
    schedId = null;
    assert.equal((await api(`/api/v1/ivrs/${ivrId}`, cookie, "DELETE")).status, 200);
    ivrId = null;
    assert.equal((await api(`/api/v1/ring-groups/${rgId}`, cookie, "DELETE")).status, 200);
    rgId = null;
    assert.equal((await api(`/api/v1/queues/${queueId}`, cookie, "DELETE")).status, 200);
    queueId = null;
    assert.equal((await api(`/api/v1/routes/outbound/${outboundId}`, cookie, "DELETE")).status, 200);
    outboundId = null;
    assert.equal((await api(`/api/v1/trunks/${trunkId}`, cookie, "DELETE")).status, 200);
    trunkId = null;
    assert.equal((await api("/api/v1/config/apply", cookie, "POST", {})).status, 200);

    // -------------------------------------------------------------------------
    // 5. Asterisk Container Restart Persistence Verification
    // -------------------------------------------------------------------------
    console.log("[INFO] Restarting Asterisk container to verify credential & config persistence...");
    execFileSync("docker", ["compose", "restart", "asterisk"], {
      cwd: process.cwd(),
      stdio: "pipe",
    });
    await waitForAmiReady(30000);

    assert.equal(
      await attemptSipRegister("101", secret101Current),
      200,
      "Rotated 101 SIP secret must remain active after Asterisk container restart",
    );
    const postRestartOld = await attemptSipRegister("101", secret101Prev);
    assert.ok(
      postRestartOld === 401 || postRestartOld === 403,
      `Previous 101 SIP secret must remain rejected after restart, got ${postRestartOld}`,
    );
    const postRestartAuths = await fetchRuntimeAuthHashes();
    assert.equal(
      postRestartAuths.get("101-auth")?.passwordSha256,
      sha256(secret101Current),
      "101-auth runtime hash must persist across restart",
    );
    assert.equal(
      postRestartAuths.get("101-webrtc-auth")?.passwordSha256,
      sha256(wrSecretCurrent),
      "101-webrtc-auth runtime hash must persist across restart",
    );
    console.log("[PASS] Rotated SIP & WebRTC credentials persisted cleanly across Asterisk container restart");

    // -------------------------------------------------------------------------
    // 6. Zero Plaintext Secret Exposure Audit (List API, Audit Logs, Revisions, Process Logs)
    // -------------------------------------------------------------------------
    const extListFinal = JSON.stringify((await api("/api/v1/extensions", cookie)).json);
    const auditLogsFinal = JSON.stringify((await api("/api/v1/audit?limit=50", cookie)).json);
    const revFinal = JSON.stringify((await api("/api/v1/config/revisions", cookie)).json);
    const procLogs = agentLogs.join("\n") + "\n" + webLogs.join("\n");

    for (const sec of observedSecrets) {
      assert.equal(extListFinal.includes(sec), false, "Extension list API leaked plaintext secret");
      assert.equal(auditLogsFinal.includes(sec), false, "Audit logs API leaked plaintext secret");
      assert.equal(revFinal.includes(sec), false, "Config revisions API leaked plaintext secret");
      assert.equal(procLogs.includes(sec), false, "Service logs leaked plaintext secret");
    }
    console.log("[PASS] Zero plaintext SIP/WebRTC secrets exposed in list views, audit logs, revisions, or service logs");

    console.log("\nALL PROVISIONING SYNC REGRESSION CHECKS PASSED.");
  } finally {
    // Best-effort cleanup of any leftover test entities
    if (cookie) {
      for (const [ep, id] of [
        ["/api/v1/routes/inbound", inboundId],
        ["/api/v1/schedules", schedId],
        ["/api/v1/ivrs", ivrId],
        ["/api/v1/ring-groups", rgId],
        ["/api/v1/queues", queueId],
        ["/api/v1/routes/outbound", outboundId],
        ["/api/v1/trunks", trunkId],
        ["/api/v1/extensions", ext109Id],
      ] as const) {
        if (id) {
          try {
            await api(`${ep}/${id}`, cookie, "DELETE");
          } catch {
            // ignore
          }
        }
      }
      try {
        await api("/api/v1/config/apply", cookie, "POST", {});
      } catch {
        // ignore
      }
    }
    agentProc.kill("SIGTERM");
    webProc.kill("SIGTERM");
    await sleep(400);
  }
}

main().catch((err) => {
  console.error("[FAIL] Provisioning sync regression test failed:", err);
  process.exit(1);
});
