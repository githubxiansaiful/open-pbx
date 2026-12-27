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
const ADMIN_EMAIL = process.env.BOOTSTRAP_ADMIN_EMAIL ?? "";
const ADMIN_PASSWORD = process.env.BOOTSTRAP_ADMIN_PASSWORD ?? "";
const SIP_PORT = Number(process.env.ASTERISK_SIP_PORT ?? "5062");
const SIM_TRUNK_PORT = 5080;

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

function hdr(raw: string, name: string): string {
  return raw.match(new RegExp(`^${name}:\\s*(.+)$`, "im"))?.[1]?.trim() ?? "";
}

// Local Simulated SIP Trunk Peer (zero internet, zero paid calls)
class SimulatedTrunkPeer {
  socket = dgram.createSocket("udp4");
  receivedInvites: Array<{ requestUri: string; from: string; raw: string }> = [];
  private inbox: string[] = [];
  private waiters: Array<{ fn: (s: string) => boolean; resolve: (s: string) => void; timer: NodeJS.Timeout }> = [];
  private cseq = 1;

  async start(port: number): Promise<void> {
    this.socket.on("message", (buf, rinfo) => {
      const raw = buf.toString("utf8");
      if (raw.startsWith("OPTIONS ")) {
        this.replyTo(raw, 200, "OK", rinfo.address, rinfo.port);
        return;
      }
      if (raw.startsWith("INVITE ")) {
        const requestUri = raw.split(" ")[1] ?? "";
        const from = hdr(raw, "From");
        this.receivedInvites.push({ requestUri, from, raw });
        const sdp = [
          "v=0",
          `o=simtrunk ${Date.now()} 1 IN IP4 127.0.0.1`,
          "s=SimTrunk",
          "c=IN IP4 127.0.0.1",
          "t=0 0",
          "m=audio 40500 RTP/AVP 0",
          "a=rtpmap:0 PCMU/8000",
          "a=sendrecv",
          "",
        ].join("\r\n");
        this.replyTo(raw, 200, "OK", rinfo.address, rinfo.port, ["Content-Type: application/sdp"], sdp);
        return;
      }
      if (raw.startsWith("BYE ")) {
        this.replyTo(raw, 200, "OK", rinfo.address, rinfo.port);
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
      this.inbox.push(raw);
    });

    await new Promise<void>((resolve, reject) => {
      this.socket.once("error", reject);
      this.socket.bind(port, "0.0.0.0", () => resolve());
    });
  }

  private replyTo(
    req: string,
    code: number,
    reason: string,
    host: string,
    port: number,
    extra: string[] = [],
    body = "",
  ) {
    const vias = req.split("\r\n").filter((l) => /^via:/i.test(l));
    let to = hdr(req, "To");
    if (!to.includes("tag=")) to = `${to};tag=${randomToken(5)}`;
    const msg = [
      `SIP/2.0 ${code} ${reason}`,
      ...vias,
      `From: ${hdr(req, "From")}`,
      `To: ${to}`,
      `Call-ID: ${hdr(req, "Call-ID")}`,
      `CSeq: ${hdr(req, "CSeq")}`,
      `Contact: <sip:simtrunk@127.0.0.1:${SIM_TRUNK_PORT};transport=udp>`,
      ...extra,
      `Content-Length: ${Buffer.byteLength(body, "utf8")}`,
      "",
      body,
    ].join("\r\n");
    this.socket.send(Buffer.from(msg, "utf8"), port, host);
  }

  private waitFor(fn: (s: string) => boolean, ms = 8000): Promise<string> {
    const idx = this.inbox.findIndex(fn);
    if (idx !== -1) return Promise.resolve(this.inbox.splice(idx, 1)[0]);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Simulated trunk wait timeout")), ms);
      this.waiters.push({ fn, resolve, timer });
    });
  }

  async sendInboundCall(did: string, callerNum: string): Promise<{ callId: string; from: string; to: string; contact: string; status: number }> {
    const callId = `${randomToken(8)}@simtrunk`;
    const from = `"Sim Caller" <sip:${callerNum}@127.0.0.1>;tag=${randomToken(5)}`;
    const uri = `sip:${did}@127.0.0.1:${SIP_PORT}`;
    const seq = this.cseq++;
    const sdp = [
      "v=0",
      `o=simtrunk ${Date.now()} 1 IN IP4 127.0.0.1`,
      "s=InboundTest",
      "c=IN IP4 127.0.0.1",
      "t=0 0",
      "m=audio 40502 RTP/AVP 0",
      "a=rtpmap:0 PCMU/8000",
      "a=sendrecv",
      "",
    ].join("\r\n");

    const inv = [
      `INVITE ${uri} SIP/2.0`,
      `Via: SIP/2.0/UDP 127.0.0.1:${SIM_TRUNK_PORT};rport;branch=z9hG4bK${randomToken(6)}`,
      "Max-Forwards: 70",
      `From: ${from}`,
      `To: <sip:${did}@127.0.0.1>`,
      `Call-ID: ${callId}`,
      `CSeq: ${seq} INVITE`,
      `Contact: <sip:${callerNum}@127.0.0.1:${SIM_TRUNK_PORT};transport=udp>`,
      "Content-Type: application/sdp",
      `Content-Length: ${Buffer.byteLength(sdp, "utf8")}`,
      "",
      sdp,
    ].join("\r\n");

    this.socket.send(Buffer.from(inv, "utf8"), SIP_PORT, "127.0.0.1");
    const res = await this.waitFor(
      (m) => m.includes(callId) && m.includes(`CSeq: ${seq} `) && /^SIP\/2\.0 [2-6]/.test(m),
      10000,
    );
    const status = Number(res.split(" ")[1] ?? 0);
    const to = hdr(res, "To");
    const contact = hdr(res, "Contact").match(/<([^>]+)>/)?.[1] ?? uri;
    const ack = [
      `ACK ${contact} SIP/2.0`,
      `Via: SIP/2.0/UDP 127.0.0.1:${SIM_TRUNK_PORT};rport;branch=z9hG4bK${randomToken(6)}`,
      "Max-Forwards: 70",
      `From: ${from}`,
      `To: ${to}`,
      `Call-ID: ${callId}`,
      `CSeq: ${seq} ACK`,
      "Content-Length: 0",
      "",
      "",
    ].join("\r\n");
    this.socket.send(Buffer.from(ack, "utf8"), SIP_PORT, "127.0.0.1");
    return { callId, from, to, contact, status };
  }

  async bye(dlg: { callId: string; from: string; to: string; contact: string }) {
    const seq = this.cseq++;
    const msg = [
      `BYE ${dlg.contact} SIP/2.0`,
      `Via: SIP/2.0/UDP 127.0.0.1:${SIM_TRUNK_PORT};rport;branch=z9hG4bK${randomToken(6)}`,
      "Max-Forwards: 70",
      `From: ${dlg.from}`,
      `To: ${dlg.to}`,
      `Call-ID: ${dlg.callId}`,
      `CSeq: ${seq} BYE`,
      "Content-Length: 0",
      "",
      "",
    ].join("\r\n");
    this.socket.send(Buffer.from(msg, "utf8"), SIP_PORT, "127.0.0.1");
    await this.waitFor((m) => m.includes(dlg.callId) && m.includes(`CSeq: ${seq} `), 4000).catch(() => {});
  }

  close() {
    try {
      this.socket.close();
    } catch {}
  }
}

class ExtUa {
  socket = dgram.createSocket("udp4");
  localPort = 0;
  cseq = 1;
  readonly username: string;
  readonly password: string;
  onInvite?: (raw: string) => void;
  private inbox: string[] = [];
  private waiters: Array<{ fn: (s: string) => boolean; resolve: (s: string) => void; timer: NodeJS.Timeout }> = [];

  constructor(username: string, password: string) {
    this.username = username;
    this.password = password;
    this.socket.on("message", (buf) => {
      const raw = buf.toString("utf8");
      if (raw.startsWith("OPTIONS ")) {
        this.reply(raw, 200, "OK");
        return;
      }
      if (raw.startsWith("INVITE ") && this.onInvite) {
        this.onInvite(raw);
        return;
      }
      if (raw.startsWith("BYE ")) {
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
    this.socket.send(Buffer.from(raw, "utf8"), SIP_PORT, "127.0.0.1");
  }

  reply(req: string, code: number, reason: string, extra: string[] = [], body = "") {
    const vias = req.split("\r\n").filter((l) => /^via:/i.test(l));
    let to = hdr(req, "To");
    if (!to.includes("tag=")) to = `${to};tag=${randomToken(5)}`;
    this.send(
      [
        `SIP/2.0 ${code} ${reason}`,
        ...vias,
        `From: ${hdr(req, "From")}`,
        `To: ${to}`,
        `Call-ID: ${hdr(req, "Call-ID")}`,
        `CSeq: ${hdr(req, "CSeq")}`,
        `Contact: <sip:${this.username}@127.0.0.1:${this.localPort};transport=udp>`,
        ...extra,
        `Content-Length: ${Buffer.byteLength(body, "utf8")}`,
        "",
        body,
      ].join("\r\n"),
    );
  }

  waitFor(fn: (s: string) => boolean, ms = 8000): Promise<string> {
    const idx = this.inbox.findIndex(fn);
    if (idx !== -1) return Promise.resolve(this.inbox.splice(idx, 1)[0]);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`UA ${this.username} timeout`)), ms);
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

  async register(expires = 60): Promise<void> {
    const callId = `${randomToken(8)}@127.0.0.1`;
    const tag = randomToken(5);
    const uri = `sip:127.0.0.1:${SIP_PORT}`;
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
      const auth = this.digest(hdr(r1, "WWW-Authenticate"), "REGISTER", uri);
      const s2 = sendReg(auth);
      const r2 = await this.waitFor((m) => m.includes(callId) && m.includes(`CSeq: ${s2} `));
      assert.ok(r2.startsWith("SIP/2.0 200"));
    }
  }

  async invite(exten: string): Promise<{ callId: string; from: string; to: string; contact: string; status: number }> {
    const callId = `${randomToken(8)}@127.0.0.1`;
    const from = `<sip:${this.username}@127.0.0.1>;tag=${randomToken(5)}`;
    const uri = `sip:${exten}@127.0.0.1:${SIP_PORT}`;
    const sdp = [
      "v=0",
      `o=ext ${Date.now()} 1 IN IP4 127.0.0.1`,
      "s=OutTest",
      "c=IN IP4 127.0.0.1",
      "t=0 0",
      "m=audio 40504 RTP/AVP 0",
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
      ack(uri, hdr(r1, "To"), s1);
      const auth = this.digest(hdr(r1, "WWW-Authenticate"), "INVITE", uri);
      const s2 = sendInv(auth);
      r1 = await this.waitFor((m) => m.includes(callId) && m.includes(`CSeq: ${s2} `) && /^SIP\/2\.0 [2-6]/.test(m), 10000);
      const contact = hdr(r1, "Contact").match(/<([^>]+)>/)?.[1] ?? uri;
      ack(contact, hdr(r1, "To"), s2);
      return { callId, from, to: hdr(r1, "To"), contact, status: Number(r1.split(" ")[1] ?? 0) };
    }
    throw new Error("Expected 401 challenge");
  }

  async bye(dlg: { callId: string; from: string; to: string; contact: string }) {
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
    await this.waitFor((m) => m.includes(dlg.callId) && m.includes(`CSeq: ${seq} `), 4000).catch(() => {});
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
  console.log(`=== GTA PBX Phase 5 Routing & Simulated Trunk Gate (${WEB_URL}) ===`);

  const loginRes = await fetch(`${WEB_URL}/api/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: WEB_URL },
    body: JSON.stringify({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }),
  });
  assert.equal(loginRes.status, 200);
  const cookie = loginRes.headers.get("set-cookie")?.match(/gta_pbx_session=([^;]+)/)?.[1] ?? "";

  const simPeer = new SimulatedTrunkPeer();
  await simPeer.start(SIM_TRUNK_PORT);

  let trunkId: string | null = null;
  const inboundIds: string[] = [];
  const outboundIds: string[] = [];
  let ext101Id: string | null = null;
  let ext101OrigPerm = "INTERNAL_ONLY";

  try {
    // 1. Create Simulated Local Trunk with encrypted secret and verify masking
    const trunkSecret = "SimTrunkSecret#2026";
    const createTrunk = await api("/api/v1/trunks", cookie, "POST", {
      name: "Simulated Lab Carrier",
      slug: "sim-carrier-1",
      providerType: "SIMULATED_LOCAL",
      host: "host.docker.internal",
      port: SIM_TRUNK_PORT,
      transport: "udp",
      username: "simlabuser",
      secret: trunkSecret,
      outboundCallerId: "14165550100",
      callerIdPolicy: "FORCE_TRUNK",
      matchIp: "172.29.40.1",
      maxChannels: 5,
      enabled: true,
    });
    assert.equal(createTrunk.status, 201, `Create trunk failed: ${JSON.stringify(createTrunk.json)}`);
    trunkId = (createTrunk.json.data as { id: string }).id;

    const listTrunks = await api("/api/v1/trunks", cookie);
    assert.equal(listTrunks.status, 200);
    const listStr = JSON.stringify(listTrunks.json);
    assert.equal(listStr.includes(trunkSecret), false, "Trunk list API must never leak plaintext secret");
    assert.equal(listStr.includes("secretEncrypted"), false, "Trunk list API must never leak encrypted secret");
    assert.ok(listStr.includes("••••••••••••"), "Trunk list API must indicate masked secret");
    console.log("[PASS] Simulated local trunk created & secret masked in API responses");

    // 2. Create Inbound Routes (Exact DID 14165550101 -> Ext 101 + ANY catch-all -> Voicemail 102)
    const inExact = await api("/api/v1/routes/inbound", cookie, "POST", {
      name: "Main Line DID",
      didPattern: "14165550101",
      trunkId,
      priority: 100,
      destinationType: "EXTENSION",
      destinationValue: "101",
      fallbackType: "VOICEMAIL",
      fallbackValue: "101",
      enabled: true,
    });
    assert.equal(inExact.status, 201);
    inboundIds.push((inExact.json.data as { id: string }).id);

    const inFallback = await api("/api/v1/routes/inbound", cookie, "POST", {
      name: "Catch All Voicemail",
      didPattern: "ANY",
      trunkId: null,
      priority: 500,
      destinationType: "VOICEMAIL",
      destinationValue: "102",
      fallbackType: "HANGUP",
      fallbackValue: null,
      enabled: true,
    });
    assert.equal(inFallback.status, 201);
    inboundIds.push((inFallback.json.data as { id: string }).id);

    // 3. Create Outbound Route (9555XXXX -> strip 1, prepend 1416, LOCAL permission -> sim-carrier-1)
    const outRoute = await api("/api/v1/routes/outbound", cookie, "POST", {
      name: "Simulated Local 555",
      priority: 100,
      pattern: "9555XXXX",
      stripDigits: 1,
      prependDigits: "1416",
      requiredPermission: "LOCAL",
      primaryTrunkId: trunkId,
      enabled: true,
    });
    assert.equal(outRoute.status, 201);
    outboundIds.push((outRoute.json.data as { id: string }).id);

    // 4. Verify dependency check blocks deleting trunk while routes reference it
    const blockedTrunkDel = await api(`/api/v1/trunks/${trunkId}`, cookie, "DELETE");
    assert.equal(blockedTrunkDel.status, 409, "Deleting a trunk referenced by routes must fail with 409");
    console.log("[PASS] Trunk deletion guarded (409 CONFLICT) when referenced by routes");

    // 5. Grant extension 101 LOCAL permission (keep 102 at INTERNAL_ONLY) and apply to Asterisk
    const ext101 = await prisma.extension.findFirstOrThrow({ where: { number: "101" } });
    ext101Id = ext101.id;
    ext101OrigPerm = ext101.outboundPermission;

    // Verify simulator denies 101 while INTERNAL_ONLY
    const simDenied = await api("/api/v1/routes/simulate", cookie, "POST", {
      extensionNumber: "101",
      dialedNumber: "95551234",
    });
    assert.equal((simDenied.json.data as { allowed: boolean }).allowed, false);

    const patch101 = await api(`/api/v1/extensions/${ext101.id}`, cookie, "PATCH", {
      outboundPermission: "LOCAL",
      version: ext101.version,
    });
    assert.equal(patch101.status, 200);

    // Simulator now allows 101 -> 95551234 normalized to 14165551234, denies unmapped 011...
    const simAllowed = await api("/api/v1/routes/simulate", cookie, "POST", {
      extensionNumber: "101",
      dialedNumber: "95551234",
    });
    assert.equal((simAllowed.json.data as { allowed: boolean }).allowed, true);
    assert.equal((simAllowed.json.data as { normalizedNumber: string }).normalizedNumber, "14165551234");

    const simIntlDenied = await api("/api/v1/routes/simulate", cookie, "POST", {
      extensionNumber: "101",
      dialedNumber: "011442079460000",
    });
    assert.equal((simIntlDenied.json.data as { allowed: boolean }).allowed, false);
    console.log("[PASS] Deterministic route simulator verified permission, normalization, and default-deny");

    // Apply all trunks & routes to Asterisk!
    const applied = await api("/api/v1/config/apply", cookie, "POST", {});
    assert.equal(applied.status, 200, `Config apply failed: ${JSON.stringify(applied.json)}`);
    console.log("[PASS] Trunk & inbound/outbound route config applied and verified in Asterisk");

    // 6. Live SIP Outbound Allowed (101 LOCAL -> 95551234 -> Simulated Trunk receives 14165551234 + CID 14165550100!)
    const ua101 = new ExtUa("101", process.env.EXT_101_SECRET ?? "");
    const ua102 = new ExtUa("102", process.env.EXT_102_SECRET ?? "");
    await ua101.bind();
    await ua102.bind();

    try {
      await ua101.register(60);
      await ua102.register(60);

      const outDlg = await ua101.invite("95551234");
      assert.equal(outDlg.status, 200, "Authorized LOCAL outbound call should connect to simulated trunk");
      await sleep(300);
      assert.equal(simPeer.receivedInvites.length, 1, "Simulated trunk must receive exactly 1 outbound INVITE");
      assert.ok(
        simPeer.receivedInvites[0].requestUri.includes("14165551234"),
        `Expected normalized 14165551234 in Request-URI, got ${simPeer.receivedInvites[0].requestUri}`,
      );
      assert.ok(
        simPeer.receivedInvites[0].from.includes("14165550100"),
        `Expected trunk Caller ID 14165550100 in From header, got ${simPeer.receivedInvites[0].from}`,
      );
      await ua101.bye(outDlg);
      console.log("[PASS] Live outbound call 101->95551234 normalized to 14165551234 with trunk CID 14165550100 on simulated peer");

      // 7. Live SIP Unauthorized Outbound Denied (102 INTERNAL_ONLY -> 95551234 MUST NOT reach trunk!)
      const invBefore = simPeer.receivedInvites.length;
      const deniedDlg = await ua102.invite("95551234");
      await sleep(400);
      if (deniedDlg.status === 200) {
        await ua102.bye(deniedDlg);
      }
      assert.equal(
        simPeer.receivedInvites.length,
        invBefore,
        "INTERNAL_ONLY extension 102 must NEVER reach outbound trunk",
      );
      console.log("[PASS] Unauthorized outbound attempt from INTERNAL_ONLY extension 102 blocked before trunk");

      // 8. Live Inbound Exact DID -> Extension 101
      let ext101Rang = false;
      ua101.onInvite = (req) => {
        ext101Rang = true;
        const sdp = [
          "v=0",
          `o=ext101 ${Date.now()} 1 IN IP4 127.0.0.1`,
          "s=InAns",
          "c=IN IP4 127.0.0.1",
          "t=0 0",
          "m=audio 40506 RTP/AVP 0",
          "a=rtpmap:0 PCMU/8000",
          "a=sendrecv",
          "",
        ].join("\r\n");
        ua101.reply(req, 200, "OK", ["Content-Type: application/sdp"], sdp);
      };

      const inExactDlg = await simPeer.sendInboundCall("14165550101", "16475550199");
      assert.equal(inExactDlg.status, 200, "Exact DID inbound call must ring & connect to 101");
      assert.equal(ext101Rang, true, "Extension 101 must have received inbound DID INVITE");
      await simPeer.bye(inExactDlg);
      console.log("[PASS] Live inbound DID 14165550101 deterministically routed to extension 101");

      // 9. Live Inbound Unmapped DID -> ANY Catch-All Fallback (Voicemail 102)
      ext101Rang = false;
      const inFallbackDlg = await simPeer.sendInboundCall("14165559999", "16475550199");
      assert.equal(inFallbackDlg.status, 200, "Unmapped DID must hit ANY catch-all fallback (Voicemail 102)");
      assert.equal(ext101Rang, false, "Unmapped DID must not ring 101");
      await simPeer.bye(inFallbackDlg);
      console.log("[PASS] Live unmapped DID 14165559999 routed to ANY catch-all fallback (Voicemail 102)");
    } finally {
      try { await ua101.register(0); } catch {}
      try { await ua102.register(0); } catch {}
      ua101.close();
      ua102.close();
    }

    console.log("=== ALL PHASE 5 ROUTING & SIMULATED TRUNK GATES PASSED ===");
  } finally {
    simPeer.close();
    // Clean up temporary simulated routes/trunk & restore extension 101 to INTERNAL_ONLY + apply clean state
    for (const id of outboundIds) {
      await api(`/api/v1/routes/outbound/${id}`, cookie, "DELETE").catch(() => {});
    }
    for (const id of inboundIds) {
      await api(`/api/v1/routes/inbound/${id}`, cookie, "DELETE").catch(() => {});
    }
    if (trunkId) {
      await api(`/api/v1/trunks/${trunkId}`, cookie, "DELETE").catch(() => {});
    }
    if (ext101Id) {
      const fresh101 = await prisma.extension.findUnique({ where: { id: ext101Id } });
      if (fresh101) {
        await api(`/api/v1/extensions/${ext101Id}`, cookie, "PATCH", {
          outboundPermission: ext101OrigPerm,
          version: fresh101.version,
        }).catch(() => {});
      }
    }
    await api("/api/v1/config/apply", cookie, "POST", {}).catch(() => {});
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
