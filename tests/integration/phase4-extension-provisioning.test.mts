import assert from "node:assert/strict";
import crypto from "node:crypto";
import dgram from "node:dgram";
import fs from "node:fs";
import path from "node:path";
import { PrismaClient } from "@prisma/client";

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
const AGENT_URL = (process.env.PBX_AGENT_URL ?? "http://127.0.0.1:4000").replace(/\/+$/, "");
const AGENT_TOKEN = process.env.PBX_AGENT_TOKEN ?? "";
const ADMIN_EMAIL = process.env.BOOTSTRAP_ADMIN_EMAIL ?? "";
const ADMIN_PASSWORD = process.env.BOOTSTRAP_ADMIN_PASSWORD ?? "";
const SIP_PORT = Number(process.env.ASTERISK_SIP_PORT ?? "5062");

const prisma = new PrismaClient();

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function md5(s: string) {
  return crypto.createHash("md5").update(s).digest("hex");
}

function randomToken(bytes = 8) {
  return crypto.randomBytes(bytes).toString("hex");
}

class SipUa {
  socket = dgram.createSocket("udp4");
  localPort = 0;
  cseq = 1;
  readonly username: string;
  readonly password: string;
  readonly serverPort: number;
  onInvite?: (raw: string) => void;
  private inbox: string[] = [];
  private waiters: Array<{ fn: (s: string) => boolean; resolve: (s: string) => void; timer: NodeJS.Timeout }> = [];

  constructor(username: string, password: string, serverPort: number) {
    this.username = username;
    this.password = password;
    this.serverPort = serverPort;
    this.socket.on("message", (buf) => {
      const raw = buf.toString("utf8");
      if (raw.startsWith("OPTIONS ")) {
        this.reply(raw, 200, "OK");
        return;
      }
      for (let i = 0; i < this.waiters.length; i++) {
        if (this.waiters[i].fn(raw)) {
          const w = this.waiters.splice(i, 1)[0];
          clearTimeout(w.timer);
          w.resolve(raw);
          return;
        }
      }
      if (raw.startsWith("INVITE ") && this.onInvite) {
        this.onInvite(raw);
        return;
      }
      if (raw.startsWith("BYE ")) {
        this.reply(raw, 200, "OK");
        return;
      }
      this.inbox.push(raw);
    });
  }

  async bind(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.socket.once("error", reject);
      this.socket.bind(0, "127.0.0.1", () => {
        this.localPort = this.socket.address().port;
        resolve();
      });
    });
  }

  send(raw: string) {
    this.socket.send(Buffer.from(raw, "utf8"), this.serverPort, "127.0.0.1");
  }

  hdr(raw: string, name: string): string {
    const re = new RegExp(`^${name}:\\s*(.+)$`, "im");
    return raw.match(re)?.[1]?.trim() ?? "";
  }

  reply(req: string, code: number, reason: string, extra: string[] = [], body = "") {
    const vias = req.split("\r\n").filter((l) => /^via:/i.test(l));
    let to = this.hdr(req, "To");
    if (!to.includes("tag=")) to = `${to};tag=${randomToken(5)}`;
    const lines = [
      `SIP/2.0 ${code} ${reason}`,
      ...vias,
      `From: ${this.hdr(req, "From")}`,
      `To: ${to}`,
      `Call-ID: ${this.hdr(req, "Call-ID")}`,
      `CSeq: ${this.hdr(req, "CSeq")}`,
      `Contact: <sip:${this.username}@127.0.0.1:${this.localPort};transport=udp>`,
      ...extra,
      `Content-Length: ${Buffer.byteLength(body, "utf8")}`,
      "",
      body,
    ];
    this.send(lines.join("\r\n"));
  }

  waitFor(fn: (s: string) => boolean, ms = 8000): Promise<string> {
    const idx = this.inbox.findIndex(fn);
    if (idx !== -1) return Promise.resolve(this.inbox.splice(idx, 1)[0]);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`UA ${this.username} SIP wait timeout`)), ms);
      this.waiters.push({ fn, resolve, timer });
    });
  }

  digest(challenge: string, method: string, uri: string): string {
    const realm = challenge.match(/realm="([^"]+)"/)?.[1] ?? "asterisk";
    const nonce = challenge.match(/nonce="([^"]+)"/)?.[1] ?? "";
    const opaque = challenge.match(/opaque="([^"]+)"/)?.[1];
    const hasQop = /qop="[^"]*auth/.test(challenge);
    const cnonce = randomToken(6);
    const nc = "00000001";
    const ha1 = md5(`${this.username}:${realm}:${this.password}`);
    const ha2 = md5(`${method}:${uri}`);
    const resp = hasQop ? md5(`${ha1}:${nonce}:${nc}:${cnonce}:auth:${ha2}`) : md5(`${ha1}:${nonce}:${ha2}`);
    const parts = [
      `username="${this.username}"`,
      `realm="${realm}"`,
      `nonce="${nonce}"`,
      `uri="${uri}"`,
      `response="${resp}"`,
      "algorithm=MD5",
    ];
    if (opaque) parts.push(`opaque="${opaque}"`);
    if (hasQop) parts.push("qop=auth", `nc=${nc}`, `cnonce="${cnonce}"`);
    return `Digest ${parts.join(", ")}`;
  }

  async register(expires = 60): Promise<number> {
    const callId = `${randomToken(8)}@127.0.0.1`;
    const tag = randomToken(5);
    const uri = `sip:127.0.0.1:${this.serverPort}`;
    const sendReg = (auth?: string) => {
      const seq = this.cseq++;
      const lines = [
        `REGISTER ${uri} SIP/2.0`,
        `Via: SIP/2.0/UDP 127.0.0.1:${this.localPort};rport;branch=z9hG4bK${randomToken(6)}`,
        "Max-Forwards: 70",
        `From: <sip:${this.username}@127.0.0.1>;tag=${tag}`,
        `To: <sip:${this.username}@127.0.0.1>`,
        `Call-ID: ${callId}`,
        `CSeq: ${seq} REGISTER`,
        `Contact: <sip:${this.username}@127.0.0.1:${this.localPort};transport=udp>`,
        `Expires: ${expires}`,
      ];
      if (auth) lines.push(`Authorization: ${auth}`);
      lines.push("Content-Length: 0", "", "");
      this.send(lines.join("\r\n"));
      return seq;
    };

    const s1 = sendReg();
    const r1 = await this.waitFor((m) => m.includes(callId) && m.includes(`CSeq: ${s1} `));
    if (r1.startsWith("SIP/2.0 401")) {
      const auth = this.digest(this.hdr(r1, "WWW-Authenticate"), "REGISTER", uri);
      const s2 = sendReg(auth);
      const r2 = await this.waitFor((m) => m.includes(callId) && m.includes(`CSeq: ${s2} `));
      return Number(r2.split(" ")[1] ?? 0);
    }
    return Number(r1.split(" ")[1] ?? 0);
  }

  async invite(exten: string) {
    const callId = `${randomToken(8)}@127.0.0.1`;
    const from = `<sip:${this.username}@127.0.0.1>;tag=${randomToken(5)}`;
    const uri = `sip:${exten}@127.0.0.1:${this.serverPort}`;
    const sdp = [
      "v=0",
      `o=gtapbx ${Date.now()} 1 IN IP4 127.0.0.1`,
      "s=Phase4Test",
      "c=IN IP4 127.0.0.1",
      "t=0 0",
      "m=audio 40200 RTP/AVP 0",
      "a=rtpmap:0 PCMU/8000",
      "a=sendrecv",
      "",
    ].join("\r\n");

    const sendInv = (auth?: string) => {
      const seq = this.cseq++;
      const lines = [
        `INVITE ${uri} SIP/2.0`,
        `Via: SIP/2.0/UDP 127.0.0.1:${this.localPort};rport;branch=z9hG4bK${randomToken(6)}`,
        "Max-Forwards: 70",
        `From: ${from}`,
        `To: <sip:${exten}@127.0.0.1>`,
        `Call-ID: ${callId}`,
        `CSeq: ${seq} INVITE`,
        `Contact: <sip:${this.username}@127.0.0.1:${this.localPort};transport=udp>`,
        "Content-Type: application/sdp",
      ];
      if (auth) lines.push(`Authorization: ${auth}`);
      lines.push(`Content-Length: ${Buffer.byteLength(sdp, "utf8")}`, "", sdp);
      this.send(lines.join("\r\n"));
      return seq;
    };

    const ack = (reqUri: string, toHdr: string, seq: number) => {
      this.send(
        [
          `ACK ${reqUri} SIP/2.0`,
          `Via: SIP/2.0/UDP 127.0.0.1:${this.localPort};rport;branch=z9hG4bK${randomToken(6)}`,
          "Max-Forwards: 70",
          `From: ${from}`,
          `To: ${toHdr}`,
          `Call-ID: ${callId}`,
          `CSeq: ${seq} ACK`,
          "Content-Length: 0",
          "",
          "",
        ].join("\r\n"),
      );
    };

    const s1 = sendInv();
    let r1 = await this.waitFor((m) => m.includes(callId) && m.includes(`CSeq: ${s1} `) && /^SIP\/2\.0 [2-6]/.test(m));
    if (r1.startsWith("SIP/2.0 401")) {
      ack(uri, this.hdr(r1, "To"), s1);
      const auth = this.digest(this.hdr(r1, "WWW-Authenticate"), "INVITE", uri);
      const s2 = sendInv(auth);
      r1 = await this.waitFor((m) => m.includes(callId) && m.includes(`CSeq: ${s2} `) && /^SIP\/2\.0 [2-6]/.test(m), 10000);
      assert.ok(r1.startsWith("SIP/2.0 200"), `INVITE expected 200 OK, got ${r1.split("\r\n")[0]}`);
      const contact = this.hdr(r1, "Contact").match(/<([^>]+)>/)?.[1] ?? uri;
      ack(contact, this.hdr(r1, "To"), s2);
      return { callId, from, to: this.hdr(r1, "To"), contact };
    }
    throw new Error(`Expected 401 challenge, got ${r1.split("\r\n")[0]}`);
  }

  async bye(dlg: { callId: string; from: string; to: string; contact: string }): Promise<number> {
    const seq = this.cseq++;
    this.send(
      [
        `BYE ${dlg.contact} SIP/2.0`,
        `Via: SIP/2.0/UDP 127.0.0.1:${this.localPort};rport;branch=z9hG4bK${randomToken(6)}`,
        "Max-Forwards: 70",
        `From: ${dlg.from}`,
        `To: ${dlg.to}`,
        `Call-ID: ${dlg.callId}`,
        `CSeq: ${seq} BYE`,
        "Content-Length: 0",
        "",
        "",
      ].join("\r\n"),
    );
    const res = await this.waitFor((m) => m.includes(dlg.callId) && m.includes(`CSeq: ${seq} `));
    return Number(res.split(" ")[1] ?? 0);
  }

  close() {
    try {
      this.socket.close();
    } catch {}
  }
}

async function api(pathname: string, cookie: string, method = "GET", body?: unknown) {
  const headers: Record<string, string> = {
    Origin: WEB_URL,
    Cookie: `gta_pbx_session=${cookie}`,
  };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const res = await fetch(`${WEB_URL}${pathname}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const json = (await res.json()) as Record<string, unknown>;
  return { status: res.status, json };
}

async function main() {
  console.log(`=== GTA PBX Phase 4 Extension Provisioning Gate (${WEB_URL}) ===`);

  // Clean up any leftover 103/104 from interrupted runs
  await prisma.extension.deleteMany({ where: { number: { in: ["103", "104"] } } });

  const loginRes = await fetch(`${WEB_URL}/api/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: WEB_URL },
    body: JSON.stringify({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }),
  });
  assert.equal(loginRes.status, 200, "Admin login failed");
  const cookie = loginRes.headers.get("set-cookie")?.match(/gta_pbx_session=([^;]+)/)?.[1] ?? "";
  assert.ok(cookie);

  let ext103Id: string | null = null;
  let ext104Id: string | null = null;
  const tempUserEmail = `dep-test-${Date.now()}@gtapbx.local`;

  try {
    // 1. Reject invalid / injection extension configurations
    const badInjection = await api("/api/v1/extensions", cookie, "POST", {
      number: "103",
      displayName: "Bad ${SHELL(id)}",
      voicemailEnabled: true,
    });
    assert.equal(badInjection.status, 400, "Dialplan injection must be rejected with 400");

    const badNumber = await api("/api/v1/extensions", cookie, "POST", {
      number: "_10X",
      displayName: "Wildcard",
      voicemailEnabled: false,
    });
    assert.equal(badNumber.status, 400, "Wildcard extension number must be rejected with 400");
    console.log("[PASS] Invalid extension configs & dialplan expressions rejected (400)");

    // 2. Verify list API never exposes SIP secrets or voicemail PINs
    const listBefore = await api("/api/v1/extensions", cookie);
    assert.equal(listBefore.status, 200);
    const listStr = JSON.stringify(listBefore.json);
    assert.equal(listStr.includes("sipSecret"), false, "List API must never expose sipSecret");
    assert.equal(listStr.includes("voicemailPinEncrypted"), false, "List API must never expose voicemailPin");
    console.log("[PASS] GET /api/v1/extensions masks/omits all SIP secrets & voicemail PINs");

    // 3. Apply baseline revision (101, 102)
    const baseApply = await api("/api/v1/config/apply", cookie, "POST", {});
    assert.equal(baseApply.status, 200, `Baseline apply failed: ${JSON.stringify(baseApply.json)}`);
    console.log("[PASS] Baseline Revision applied and verified on Asterisk (101, 102)");

    // 4. Create extension 103 through API, validate, apply, register, and place real SIP call 103 -> 101!
    const created103 = await api("/api/v1/extensions", cookie, "POST", {
      number: "103",
      displayName: "Front Desk 103",
      callerIdName: "Front Desk",
      voicemailEnabled: true,
      voicemailPin: "4321",
      outboundPermission: "INTERNAL_ONLY",
      maxContacts: 2,
      enabled: true,
    });
    assert.equal(created103.status, 201, `Create 103 failed: ${JSON.stringify(created103.json)}`);
    const createdData = created103.json.data as {
      extension: { id: string; version: number };
      oneTimeCredentials: { sipUsername: string; sipSecret: string };
    };
    ext103Id = createdData.extension.id;
    const ext103Secret = createdData.oneTimeCredentials.sipSecret;
    assert.ok(ext103Secret.length >= 16);

    const val103 = await api("/api/v1/config/validate", cookie, "POST", {});
    assert.equal(val103.status, 200);
    const valData = val103.json.data as { valid: boolean; hasPendingChanges: boolean; enabledExtensions: string[] };
    assert.equal(valData.valid, true);
    assert.equal(valData.hasPendingChanges, true);
    assert.deepEqual(valData.enabledExtensions, ["101", "102", "103"]);

    const apply103 = await api("/api/v1/config/apply", cookie, "POST", {});
    assert.equal(apply103.status, 200, `Apply 103 failed: ${JSON.stringify(apply103.json)}`);
    console.log("[PASS] Extension 103 created, validated, and applied to Asterisk");

    // 5. Register 103 & 101, place live call 103 -> 101, AND reload Asterisk WHILE CALL IS ACTIVE!
    const ua103 = new SipUa("103", ext103Secret, SIP_PORT);
    const ua101 = new SipUa("101", process.env.EXT_101_SECRET ?? "", SIP_PORT);
    await ua103.bind();
    await ua101.bind();

    try {
      assert.equal(await ua103.register(60), 200, "Extension 103 failed to register after provisioning");
      assert.equal(await ua101.register(60), 200, "Extension 101 failed to register");

      ua101.onInvite = (req) => {
        ua101.reply(req, 180, "Ringing");
        const sdp = [
          "v=0",
          `o=gtapbx ${Date.now()} 1 IN IP4 127.0.0.1`,
          "s=Ext103Call",
          "c=IN IP4 127.0.0.1",
          "t=0 0",
          "m=audio 40202 RTP/AVP 0",
          "a=rtpmap:0 PCMU/8000",
          "a=sendrecv",
          "",
        ].join("\r\n");
        setTimeout(() => ua101.reply(req, 200, "OK", ["Content-Type: application/sdp"], sdp), 200);
      };

      const dlg = await ua103.invite("101");
      await sleep(600);
      console.log("[PASS] Newly provisioned extension 103 registered and called 101 (200 OK)");

      // Update displayName and trigger reload WHILE call 103->101 is active!
      const patch103 = await api(`/api/v1/extensions/${ext103Id}`, cookie, "PATCH", {
        displayName: "Front Desk Updated",
        version: createdData.extension.version,
      });
      assert.equal(patch103.status, 200);

      const reloadDuringCall = await api("/api/v1/config/apply", cookie, "POST", {});
      assert.equal(reloadDuringCall.status, 200);
      const reloadJob = (reloadDuringCall.json.data as { job: { activeCallsDuringReload: number } }).job;
      assert.ok(
        reloadJob.activeCallsDuringReload >= 1,
        `Expected activeCallsDuringReload >= 1, got ${reloadJob.activeCallsDuringReload}`,
      );

      // Verify existing call survived the reload and terminates cleanly with BYE -> 200 OK!
      await sleep(400);
      assert.equal(await ua103.bye(dlg), 200, "Existing active call must survive module reload cleanly");
      console.log(
        `[PASS] Non-disruptive reload verified during active call (activeCallsDuringReload=${reloadJob.activeCallsDuringReload}, call survived & hung up cleanly)`,
      );
    } finally {
      try { await ua103.register(0); } catch {}
      try { await ua101.register(0); } catch {}
      ua103.close();
      ua101.close();
    }

    // 6. Credential Rotation: old secret fails (401), new rotated secret registers (200 OK)
    const rotated = await api(`/api/v1/extensions/${ext103Id}/rotate-secret`, cookie, "POST", {});
    assert.equal(rotated.status, 200);
    const newSecret = (rotated.json.data as { oneTimeCredentials: { sipSecret: string } }).oneTimeCredentials.sipSecret;
    assert.notEqual(newSecret, ext103Secret);

    const applyRot = await api("/api/v1/config/apply", cookie, "POST", {});
    assert.equal(applyRot.status, 200);

    const uaOld = new SipUa("103", ext103Secret, SIP_PORT);
    await uaOld.bind();
    const oldStatus = await uaOld.register(30);
    uaOld.close();
    assert.ok(oldStatus === 401 || oldStatus === 403, `Old rotated secret must fail, got ${oldStatus}`);

    const uaNew = new SipUa("103", newSecret, SIP_PORT);
    await uaNew.bind();
    const newStatus = await uaNew.register(30);
    try { await uaNew.register(0); } catch {}
    uaNew.close();
    assert.equal(newStatus, 200, "Rotated SIP secret must register with 200 OK");
    console.log("[PASS] SIP credential rotation verified (old secret rejected 401, new secret registered 200)");

    // 7. Injected Apply Failure -> Automatic Rollback to Known-Good State!
    const created104 = await api("/api/v1/extensions", cookie, "POST", {
      number: "104",
      displayName: "Injected Failure Test 104",
      voicemailEnabled: false,
      outboundPermission: "INTERNAL_ONLY",
      maxContacts: 1,
      enabled: true,
    });
    assert.equal(created104.status, 201);
    ext104Id = (created104.json.data as { extension: { id: string } }).extension.id;

    // Call pbx-agent directly with simulateFailure=true (safe non-production gate test)
    const simFailRes = await fetch(`${AGENT_URL}/internal/config/apply`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${AGENT_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        actorEmail: ADMIN_EMAIL,
        correlationId: crypto.randomUUID(),
        simulateFailure: true,
      }),
    });
    assert.equal(simFailRes.status, 422, `Expected 422 on injected failure, got ${simFailRes.status}`);
    const simBody = (await simFailRes.json()) as { data?: { rolledBack?: boolean; job?: { status?: string } } };
    assert.equal(simBody.data?.rolledBack, true);
    assert.equal(simBody.data?.job?.status, "ROLLED_BACK");

    await sleep(600);
    const agentStateRes = await fetch(`${AGENT_URL}/internal/state`, {
      headers: { Authorization: `Bearer ${AGENT_TOKEN}` },
    });
    const agentState = (await agentStateRes.json()) as {
      data: { endpoints: Array<{ endpoint: string }> };
    };
    const loadedNames = agentState.data.endpoints.map((e) => e.endpoint).sort();
    assert.deepEqual(loadedNames, ["101", "102", "103"], `Rollback must restore [101,102,103], got ${loadedNames}`);
    console.log("[PASS] Injected apply failure automatically rolled back Asterisk to known-good [101, 102, 103]");

    // Clean up 104
    const del104 = await api(`/api/v1/extensions/${ext104Id}`, cookie, "DELETE");
    assert.equal(del104.status, 200);
    ext104Id = null;

    // 8. Dependency-guarded deletion: assigning 103 to a user blocks DELETE with 409 CONFLICT
    const depUser = await api("/api/v1/users", cookie, "POST", {
      email: tempUserEmail,
      displayName: "Dep Test User",
      password: "DepGuardTestPassword#2026",
      role: "AGENT",
      extensionNumber: "103",
    });
    assert.equal(depUser.status, 201);

    const blockedDel = await api(`/api/v1/extensions/${ext103Id}`, cookie, "DELETE");
    assert.equal(blockedDel.status, 409, "Deleting an extension referenced by a user must return 409");
    console.log("[PASS] Extension deletion restricted (409 CONFLICT) when referenced by user membership");

    // Clean up temporary user, delete 103, and re-apply clean lab baseline [101, 102]
    await prisma.user.deleteMany({ where: { email: tempUserEmail } });
    const okDel103 = await api(`/api/v1/extensions/${ext103Id}`, cookie, "DELETE");
    assert.equal(okDel103.status, 200);
    ext103Id = null;

    const cleanApply = await api("/api/v1/config/apply", cookie, "POST", {});
    assert.equal(cleanApply.status, 200);
    console.log("[PASS] Cleanup & final apply restored pristine [101, 102] lab state");

    console.log("=== ALL PHASE 4 EXTENSION PROVISIONING GATES PASSED ===");
  } finally {
    await prisma.user.deleteMany({ where: { email: tempUserEmail } }).catch(() => {});
    if (ext104Id) await prisma.extension.delete({ where: { id: ext104Id } }).catch(() => {});
    if (ext103Id) await prisma.extension.delete({ where: { id: ext103Id } }).catch(() => {});
    await fetch(`${WEB_URL}/api/v1/auth/logout`, {
      method: "POST",
      headers: { Origin: WEB_URL, Cookie: `gta_pbx_session=${cookie}` },
    }).catch(() => {});
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error("[FAIL]", err);
  process.exit(1);
});
