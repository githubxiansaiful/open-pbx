import assert from "node:assert/strict";
import crypto from "node:crypto";
import dgram from "node:dgram";
import fs from "node:fs";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { createToneWavBuffer } from "../../lib/audio-converter.ts";
import { getLocalTimeParts } from "../../lib/schedule-engine.ts";

// =============================================================================
// GTA PBX — Phase 6 Acceptance Gate Test Suite
// Verifies end-to-end against live Next.js + pbx-agent + Asterisk 22:
//  1. Audio WAV upload validation (reject invalid/spoofed) & 8kHz conversion + stream
//  2. Route graph cycle detection & dependency-guarded deletes
//  3. Timezone-aware Schedule & DST Spring Forward / Fall Back / Holiday simulator
//  4. Live Asterisk config apply (including app_queue.so reload)
//  5. Live SIP + RFC 4733 DTMF calls exercising:
//     - IVR valid DTMF selection (digit 1 -> Ext 101)
//     - IVR invalid DTMF selection (digit 9 -> Ext 102)
//     - IVR input timeout (no DTMF -> Ext 101)
//     - Ring Group busy/no-answer fallback (Ext 102 returns 486 Busy -> Ext 101)
//     - Queue overflow (no available agents, joinEmpty=false -> Ext 101)
//     - Live Open schedule (routes to Ext 101) & Holiday Closed schedule (routes to Ext 102)
//  6. Clean restoration of baseline [101, 102] lab state
// =============================================================================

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

function parseSdpAudioPort(raw: string): number {
  const m = raw.match(/^m=audio\s+(\d+)/im);
  return m ? Number(m[1]) : 0;
}

class SimulatedTrunkCaller {
  sipSocket = dgram.createSocket("udp4");
  rtpSocket = dgram.createSocket("udp4");
  rtpPort = 0;
  private inbox: string[] = [];
  private waiters: Array<{ fn: (s: string) => boolean; resolve: (s: string) => void; timer: NodeJS.Timeout }> = [];
  private cseq = 1;
  private rtpSeq = 1;
  private rtpTs = 160;
  private readonly ssrc = crypto.randomBytes(4).readUInt32BE(0);

  async start(port: number): Promise<void> {
    this.sipSocket.on("message", (buf, rinfo) => {
      const raw = buf.toString("utf8");
      if (raw.startsWith("OPTIONS ") || raw.startsWith("BYE ")) {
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
      this.sipSocket.once("error", reject);
      this.sipSocket.bind(port, "0.0.0.0", () => resolve());
    });
    await new Promise<void>((resolve, reject) => {
      this.rtpSocket.once("error", reject);
      this.rtpSocket.bind(0, "0.0.0.0", () => {
        this.rtpPort = this.rtpSocket.address().port;
        resolve();
      });
    });
  }

  private replyTo(req: string, code: number, reason: string, host: string, port: number) {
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
      "Content-Length: 0",
      "",
      "",
    ].join("\r\n");
    this.sipSocket.send(Buffer.from(msg, "utf8"), port, host);
  }

  private waitFor(fn: (s: string) => boolean, ms = 10000): Promise<string> {
    const idx = this.inbox.findIndex(fn);
    if (idx !== -1) return Promise.resolve(this.inbox.splice(idx, 1)[0]);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Simulated trunk SIP timeout")), ms);
      this.waiters.push({ fn, resolve, timer });
    });
  }

  async sendPcmuSilence(remotePort: number, packets = 10): Promise<void> {
    if (!remotePort) return;
    for (let i = 0; i < packets; i++) {
      const pkt = Buffer.alloc(12 + 160, 0xff); // 0xff = PCMU silence
      pkt[0] = 0x80;
      pkt[1] = 0x00; // PT=0 PCMU
      pkt.writeUInt16BE(this.rtpSeq++ & 0xffff, 2);
      pkt.writeUInt32BE(this.rtpTs >>> 0, 4);
      pkt.writeUInt32BE(this.ssrc, 8);
      this.rtpTs += 160;
      this.rtpSocket.send(pkt, remotePort, "127.0.0.1");
      await sleep(20);
    }
  }

  async sendDtmfDigit(remotePort: number, digit: string): Promise<void> {
    if (!remotePort) return;
    const eventCode =
      digit === "*" ? 10 : digit === "#" ? 11 : Number(digit);
    const startTs = this.rtpTs;
    const durations = [160, 320, 480, 640, 800, 960];

    for (let i = 0; i < durations.length; i++) {
      const pkt = Buffer.alloc(16);
      pkt[0] = 0x80;
      pkt[1] = (i === 0 ? 0x80 : 0x00) | 101; // PT=101 telephone-event
      pkt.writeUInt16BE(this.rtpSeq++ & 0xffff, 2);
      pkt.writeUInt32BE(startTs >>> 0, 4);
      pkt.writeUInt32BE(this.ssrc, 8);
      pkt[12] = eventCode;
      pkt[13] = 10; // volume
      pkt.writeUInt16BE(durations[i], 14);
      this.rtpSocket.send(pkt, remotePort, "127.0.0.1");
      await sleep(20);
    }
    // 3 end packets per RFC 4733
    for (let i = 0; i < 3; i++) {
      const pkt = Buffer.alloc(16);
      pkt[0] = 0x80;
      pkt[1] = 101;
      pkt.writeUInt16BE(this.rtpSeq++ & 0xffff, 2);
      pkt.writeUInt32BE(startTs >>> 0, 4);
      pkt.writeUInt32BE(this.ssrc, 8);
      pkt[12] = eventCode;
      pkt[13] = 0x80 | 10; // End bit set
      pkt.writeUInt16BE(1120, 14);
      this.rtpSocket.send(pkt, remotePort, "127.0.0.1");
      await sleep(20);
    }
    this.rtpTs += 1280;
  }

  async placeInboundCall(
    did: string,
    callerNum = "14165550999",
  ): Promise<{
    callId: string;
    from: string;
    to: string;
    contact: string;
    status: number;
    remoteRtpPort: number;
  }> {
    const callId = `${randomToken(8)}@simtrunk`;
    const from = `"Phase6 Caller" <sip:${callerNum}@127.0.0.1>;tag=${randomToken(5)}`;
    const uri = `sip:${did}@127.0.0.1:${SIP_PORT}`;
    const seq = this.cseq++;
    const sdp = [
      "v=0",
      `o=simtrunk ${Date.now()} 1 IN IP4 127.0.0.1`,
      "s=Phase6Call",
      "c=IN IP4 127.0.0.1",
      "t=0 0",
      `m=audio ${this.rtpPort} RTP/AVP 0 101`,
      "a=rtpmap:0 PCMU/8000",
      "a=rtpmap:101 telephone-event/8000",
      "a=fmtp:101 0-16",
      "a=sendrecv",
      "",
    ].join("\r\n");

    const inv = [
      `INVITE ${uri} SIP/2.0`,
      `Via: SIP/2.0/UDP 127.0.0.1:${SIM_TRUNK_PORT};rport;branch=z9hG4bK${randomToken(6)}`,
      "Max-Forwards: 70",
      `From: ${from}`,
      `To: <${uri}>`,
      `Call-ID: ${callId}`,
      `CSeq: ${seq} INVITE`,
      `Contact: <sip:simtrunk@127.0.0.1:${SIM_TRUNK_PORT};transport=udp>`,
      "Content-Type: application/sdp",
      `Content-Length: ${Buffer.byteLength(sdp, "utf8")}`,
      "",
      sdp,
    ].join("\r\n");

    this.sipSocket.send(Buffer.from(inv, "utf8"), SIP_PORT, "127.0.0.1");

    let finalResp = "";
    while (true) {
      const resp = await this.waitFor((s) => hdr(s, "Call-ID") === callId && s.startsWith("SIP/2.0 "), 12000);
      const code = Number(resp.split(" ")[1]);
      if (code >= 200) {
        finalResp = resp;
        break;
      }
    }

    const status = Number(finalResp.split(" ")[1]);
    const to = hdr(finalResp, "To");
    const contact = hdr(finalResp, "Contact").replace(/^<|>$/g, "") || uri;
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
    this.sipSocket.send(Buffer.from(ack, "utf8"), SIP_PORT, "127.0.0.1");

    return {
      callId,
      from,
      to,
      contact,
      status,
      remoteRtpPort: parseSdpAudioPort(finalResp),
    };
  }

  async hangup(call: { callId: string; from: string; to: string; contact: string }) {
    const seq = this.cseq++;
    const bye = [
      `BYE ${call.contact} SIP/2.0`,
      `Via: SIP/2.0/UDP 127.0.0.1:${SIM_TRUNK_PORT};rport;branch=z9hG4bK${randomToken(6)}`,
      "Max-Forwards: 70",
      `From: ${call.from}`,
      `To: ${call.to}`,
      `Call-ID: ${call.callId}`,
      `CSeq: ${seq} BYE`,
      "Content-Length: 0",
      "",
      "",
    ].join("\r\n");
    this.sipSocket.send(Buffer.from(bye, "utf8"), SIP_PORT, "127.0.0.1");
    await sleep(150);
  }

  close() {
    try { this.sipSocket.close(); } catch { /* ignore */ }
    try { this.rtpSocket.close(); } catch { /* ignore */ }
  }
}

class ExtensionSipClient {
  socket = dgram.createSocket("udp4");
  localPort = 0;
  receivedInvites = 0;
  mode: "ANSWER" | "BUSY" = "ANSWER";
  private cseq = 1;
  private inbox: string[] = [];
  private waiters: Array<{ fn: (s: string) => boolean; resolve: (s: string) => void; timer: NodeJS.Timeout }> = [];
  private inviteWaiters: Array<{ resolve: () => void; timer: NodeJS.Timeout }> = [];
  private readonly username: string;
  private readonly secret: string;

  constructor(username: string, secret: string) {
    this.username = username;
    this.secret = secret;
  }

  async start(): Promise<void> {
    this.socket.on("message", (buf, rinfo) => {
      const raw = buf.toString("utf8");
      if (raw.startsWith("OPTIONS ") || raw.startsWith("BYE ")) {
        this.replySimple(raw, 200, "OK", rinfo.address, rinfo.port);
        return;
      }
      if (raw.startsWith("INVITE ")) {
        this.receivedInvites++;
        while (this.inviteWaiters.length > 0) {
          const w = this.inviteWaiters.shift()!;
          clearTimeout(w.timer);
          w.resolve();
        }
        if (this.mode === "BUSY") {
          this.replySimple(raw, 486, "Busy Here", rinfo.address, rinfo.port);
        } else {
          const sdp = [
            "v=0",
            `o=${this.username} ${Date.now()} 1 IN IP4 127.0.0.1`,
            "s=ExtAnswer",
            "c=IN IP4 127.0.0.1",
            "t=0 0",
            "m=audio 40610 RTP/AVP 0",
            "a=rtpmap:0 PCMU/8000",
            "a=sendrecv",
            "",
          ].join("\r\n");
          this.replySimple(raw, 200, "OK", rinfo.address, rinfo.port, ["Content-Type: application/sdp"], sdp);
        }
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
      this.socket.bind(0, "127.0.0.1", () => {
        this.localPort = this.socket.address().port;
        resolve();
      });
    });
  }

  waitForNextInvite(ms = 10000): Promise<void> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`Extension ${this.username} did not receive INVITE within ${ms}ms`)),
        ms,
      );
      this.inviteWaiters.push({ resolve, timer });
    });
  }

  private replySimple(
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
      `Contact: <sip:${this.username}@127.0.0.1:${this.localPort};transport=udp>`,
      ...extra,
      `Content-Length: ${Buffer.byteLength(body, "utf8")}`,
      "",
      body,
    ].join("\r\n");
    this.socket.send(Buffer.from(msg, "utf8"), port, host);
  }

  private waitFor(fn: (s: string) => boolean, ms = 6000): Promise<string> {
    const idx = this.inbox.findIndex(fn);
    if (idx !== -1) return Promise.resolve(this.inbox.splice(idx, 1)[0]);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`SIP wait timeout for ${this.username}`)), ms);
      this.waiters.push({ fn, resolve, timer });
    });
  }

  async register(expires = 120): Promise<number> {
    const callId = `${randomToken(8)}@ext-${this.username}`;
    const fromTag = randomToken(5);
    const uri = `sip:127.0.0.1:${SIP_PORT}`;

    const build = (seq: number, authHeader?: string) =>
      [
        `REGISTER ${uri} SIP/2.0`,
        `Via: SIP/2.0/UDP 127.0.0.1:${this.localPort};rport;branch=z9hG4bK${randomToken(6)}`,
        "Max-Forwards: 70",
        `From: <sip:${this.username}@127.0.0.1>;tag=${fromTag}`,
        `To: <sip:${this.username}@127.0.0.1>`,
        `Call-ID: ${callId}`,
        `CSeq: ${seq} REGISTER`,
        `Contact: <sip:${this.username}@127.0.0.1:${this.localPort};transport=udp>`,
        `Expires: ${expires}`,
        ...(authHeader ? [authHeader] : []),
        "Content-Length: 0",
        "",
        "",
      ].join("\r\n");

    const seq1 = this.cseq++;
    this.socket.send(Buffer.from(build(seq1), "utf8"), SIP_PORT, "127.0.0.1");
    const r1 = await this.waitFor((s) => hdr(s, "Call-ID") === callId && s.startsWith("SIP/2.0 "));
    const code1 = Number(r1.split(" ")[1]);
    if (code1 === 200) return 200;

    const www = hdr(r1, "WWW-Authenticate");
    const realm = www.match(/realm="([^"]+)"/)?.[1] ?? "asterisk";
    const nonce = www.match(/nonce="([^"]+)"/)?.[1] ?? "";
    const ha1 = md5(`${this.username}:${realm}:${this.secret}`);
    const ha2 = md5(`REGISTER:${uri}`);
    const response = md5(`${ha1}:${nonce}:${ha2}`);
    const auth = `Authorization: Digest username="${this.username}", realm="${realm}", nonce="${nonce}", uri="${uri}", response="${response}", algorithm=MD5`;

    const seq2 = this.cseq++;
    this.socket.send(Buffer.from(build(seq2, auth), "utf8"), SIP_PORT, "127.0.0.1");
    const r2 = await this.waitFor((s) => hdr(s, "Call-ID") === callId && s.includes(`${seq2} REGISTER`));
    return Number(r2.split(" ")[1]);
  }

  close() {
    try { this.socket.close(); } catch { /* ignore */ }
  }
}

async function loginAdmin(): Promise<string> {
  const res = await fetch(`${WEB_URL}/api/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: WEB_URL },
    body: JSON.stringify({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }),
  });
  assert.equal(res.status, 200, `Admin login failed (${res.status})`);
  const setCookie = res.headers.get("set-cookie") ?? "";
  const cookie = setCookie.split(";")[0];
  assert.ok(cookie.startsWith("gta_pbx_session="));
  return cookie;
}

async function apiJson<T>(
  method: string,
  urlPath: string,
  cookie: string,
  body?: unknown,
): Promise<{ status: number; json: { ok?: boolean; data?: T; error?: { code?: string; message?: string } } }> {
  const res = await fetch(`${WEB_URL}${urlPath}`, {
    method,
    headers: {
      Cookie: cookie,
      Origin: WEB_URL,
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const json = (await res.json()) as {
    ok?: boolean;
    data?: T;
    error?: { code?: string; message?: string };
  };
  return { status: res.status, json };
}

async function run() {
  console.log("=== GTA PBX Phase 6 Live Acceptance Test ===");
  const cookie = await loginAdmin();

  const createdIds = {
    inboundRouteIds: [] as string[],
    scheduleIds: [] as string[],
    ivrIds: [] as string[],
    ringGroupIds: [] as string[],
    queueIds: [] as string[],
    audioIds: [] as string[],
    trunkId: null as string | null,
  };

  const trunkPeer = new SimulatedTrunkCaller();
  const ext101 = new ExtensionSipClient("101", process.env.EXT_101_SECRET ?? "");
  const ext102 = new ExtensionSipClient("102", process.env.EXT_102_SECRET ?? "");

  try {
    // -------------------------------------------------------------------------
    // 1. Safe Audio Upload & Validation
    // -------------------------------------------------------------------------
    const badForm = new FormData();
    badForm.append("name", "Spoofed Shell Script");
    badForm.append(
      "file",
      new Blob([Buffer.from("#!/bin/sh\necho bad\n".repeat(10))], { type: "audio/wav" }),
      "../../evil.wav",
    );
    const badUpload = await fetch(`${WEB_URL}/api/v1/audio`, {
      method: "POST",
      headers: { Cookie: cookie, Origin: WEB_URL },
      body: badForm,
    });
    assert.equal(badUpload.status, 400, "Non-WAV magic bytes must be rejected with 400");

    const goodWav = createToneWavBuffer(440, 600, 16000, 2);
    const goodForm = new FormData();
    goodForm.append("name", "Phase 6 Greeting");
    goodForm.append("description", "Automated 600ms test tone");
    goodForm.append("file", new Blob([new Uint8Array(goodWav)], { type: "audio/wav" }), "greeting.wav");
    const uploadRes = await fetch(`${WEB_URL}/api/v1/audio`, {
      method: "POST",
      headers: { Cookie: cookie, Origin: WEB_URL },
      body: goodForm,
    });
    assert.equal(uploadRes.status, 201, "Valid WAV upload must return 201");
    const uploadJson = (await uploadRes.json()) as {
      ok: boolean;
      data: { id: string; storageKey: string; sampleRate: number; channels: number };
    };
    assert.equal(uploadJson.data.sampleRate, 8000);
    assert.equal(uploadJson.data.channels, 1);
    createdIds.audioIds.push(uploadJson.data.id);

    // Authorized audio preview stream works
    const streamRes = await fetch(`${WEB_URL}/api/v1/audio/${uploadJson.data.id}`, {
      headers: { Cookie: cookie },
    });
    assert.equal(streamRes.status, 200);
    assert.equal(streamRes.headers.get("content-type"), "audio/wav");
    console.log("[PASS] Audio upload rejected spoofed file, converted valid 16kHz stereo WAV -> 8kHz mono WAV+ULAW, and streamed authorized preview");

    // -------------------------------------------------------------------------
    // 2. Create Local Simulated Trunk + Ring Group + Queue + IVR + Schedules
    // -------------------------------------------------------------------------
    const trunkRes = await apiJson<{ id: string }>("POST", "/api/v1/trunks", cookie, {
      name: "Phase 6 Sim Trunk",
      slug: "phase6-sim",
      providerType: "SIMULATED_LOCAL",
      host: "host.docker.internal",
      port: SIM_TRUNK_PORT,
      transport: "udp",
      matchIp: "172.29.40.1",
      maxChannels: 10,
      enabled: true,
    });
    assert.equal(trunkRes.status, 201, `Create trunk failed: ${JSON.stringify(trunkRes.json)}`);
    createdIds.trunkId = trunkRes.json.data!.id;

    // Ring Group: HUNT with member 102 (will reply 486 Busy) -> fallback Ext 101
    const rgRes = await apiJson<{ id: string; version: number }>("POST", "/api/v1/ring-groups", cookie, {
      name: "Phase 6 Hunt Group",
      slug: "p6-hunt",
      strategy: "HUNT",
      ringTimeoutSeconds: 8,
      members: ["102"],
      fallbackType: "EXTENSION",
      fallbackValue: "101",
      enabled: true,
    });
    assert.equal(rgRes.status, 201, `Create ring group failed: ${JSON.stringify(rgRes.json)}`);
    createdIds.ringGroupIds.push(rgRes.json.data!.id);

    // Queue: joinEmpty=false, single agent 102 (paused=true -> empty/unavailable -> immediate overflow to Ext 101!)
    const qRes = await apiJson<{ id: string }>("POST", "/api/v1/queues", cookie, {
      name: "Phase 6 Overflow Queue",
      slug: "p6-queue",
      strategy: "RRMEMORY",
      timeoutSeconds: 8,
      maxWaitSeconds: 5,
      maxCallers: 5,
      wrapupTimeSeconds: 0,
      joinEmpty: false,
      members: [{ extensionNumber: "102", penalty: 0, paused: true }],
      overflowType: "EXTENSION",
      overflowValue: "101",
      enabled: true,
    });
    assert.equal(qRes.status, 201, `Create queue failed: ${JSON.stringify(qRes.json)}`);
    createdIds.queueIds.push(qRes.json.data!.id);

    // IVR Menu: custom uploaded greeting, timeout=2s, maxRetries=0, key 1 -> 101, invalid -> 102, timeout -> 101
    const ivrRes = await apiJson<{ id: string }>("POST", "/api/v1/ivrs", cookie, {
      name: "Phase 6 Main IVR",
      slug: "p6-ivr",
      greetingAssetId: uploadJson.data.id,
      timeoutSeconds: 2,
      maxRetries: 0,
      invalidDestType: "EXTENSION",
      invalidDestValue: "102",
      timeoutDestType: "EXTENSION",
      timeoutDestValue: "101",
      options: [
        { digit: "1", label: "Sales", destinationType: "EXTENSION", destinationValue: "101" },
        { digit: "2", label: "Hunt Group", destinationType: "RING_GROUP", destinationValue: "p6-hunt" },
      ],
      enabled: true,
    });
    assert.equal(ivrRes.status, 201, `Create IVR failed: ${JSON.stringify(ivrRes.json)}`);
    createdIds.ivrIds.push(ivrRes.json.data!.id);

    // Verify audio asset delete is blocked (409) while attached to IVR
    const blockedAudioDel = await apiJson("DELETE", `/api/v1/audio/${uploadJson.data.id}`, cookie);
    assert.equal(blockedAudioDel.status, 409, "Deleting referenced audio prompt must return 409");

    // Verify Route Graph Cycle Detection blocks Ring Group -> IVR loop (since IVR option 2 -> p6-hunt!)
    const loopAttempt = await apiJson("PATCH", `/api/v1/ring-groups/${rgRes.json.data!.id}`, cookie, {
      fallbackType: "IVR",
      fallbackValue: "p6-ivr",
      version: rgRes.json.data!.version,
    });
    assert.equal(loopAttempt.status, 400, "Routing loop must be rejected with 400");
    assert.ok(
      (loopAttempt.json.error?.message ?? "").includes("Routing loop detected"),
      `Expected loop error, got: ${JSON.stringify(loopAttempt.json)}`,
    );
    console.log("[PASS] Route graph rejected cycle (p6-ivr -> p6-hunt -> p6-ivr) and blocked deleting referenced audio (409)");

    // Schedules:
    // 1) Open schedule (all days 00:00-23:59 in America/Toronto) -> Open=101, Closed=102
    const openSchedRes = await apiJson<{ id: string }>("POST", "/api/v1/schedules", cookie, {
      name: "Phase 6 Open Schedule",
      slug: "p6-open",
      timezone: "America/Toronto",
      openDestType: "EXTENSION",
      openDestValue: "101",
      closedDestType: "EXTENSION",
      closedDestValue: "102",
      windows: [0, 1, 2, 3, 4, 5, 6].map((d) => ({
        dayOfWeek: d,
        startTime: "00:00",
        endTime: "23:59",
      })),
      holidays: [],
      enabled: true,
    });
    assert.equal(openSchedRes.status, 201, `Create open schedule failed: ${JSON.stringify(openSchedRes.json)}`);
    createdIds.scheduleIds.push(openSchedRes.json.data!.id);

    // 2) Holiday-closed + DST test schedule: Mon & Sun 09:00-17:00 America/Toronto + TODAY in America/Toronto as all-day Holiday!
    const todayToronto = getLocalTimeParts(new Date(), "America/Toronto").dateStr;
    const holidaySchedRes = await apiJson<{ id: string }>("POST", "/api/v1/schedules", cookie, {
      name: "Phase 6 Holiday DST Schedule",
      slug: "p6-closed",
      timezone: "America/Toronto",
      openDestType: "EXTENSION",
      openDestValue: "101",
      closedDestType: "EXTENSION",
      closedDestValue: "102",
      windows: [
        { dayOfWeek: 0, startTime: "09:00", endTime: "17:00" },
        { dayOfWeek: 1, startTime: "09:00", endTime: "17:00" },
      ],
      holidays: [
        { name: "Today Lab Holiday", date: todayToronto, allDay: true, startTime: null, endTime: null },
      ],
      enabled: true,
    });
    assert.equal(holidaySchedRes.status, 201, `Create holiday schedule failed: ${JSON.stringify(holidaySchedRes.json)}`);
    createdIds.scheduleIds.push(holidaySchedRes.json.data!.id);

    // -------------------------------------------------------------------------
    // 3. Schedule & DST Edge-Case Simulation API Check
    // -------------------------------------------------------------------------
    const simSpring = await apiJson<{ isOpen: boolean; localTime: string }>(
      "POST",
      "/api/v1/schedules/simulate",
      cookie,
      { scheduleId: holidaySchedRes.json.data!.id, timestampIso: "2026-03-08T13:30:00Z" },
    );
    assert.equal(simSpring.status, 200);
    assert.equal(simSpring.json.data!.isOpen, true);
    assert.equal(simSpring.json.data!.localTime, "09:30");

    const simFall = await apiJson<{ isOpen: boolean; localTime: string }>(
      "POST",
      "/api/v1/schedules/simulate",
      cookie,
      { scheduleId: holidaySchedRes.json.data!.id, timestampIso: "2026-11-01T13:30:00Z" },
    );
    assert.equal(simFall.status, 200);
    assert.equal(simFall.json.data!.isOpen, false);
    assert.equal(simFall.json.data!.localTime, "08:30");
    console.log("[PASS] Schedule simulator verified America/Toronto DST spring-forward (09:30 EDT OPEN) & fall-back (08:30 EST CLOSED)");

    // -------------------------------------------------------------------------
    // 4. Wire Inbound DIDs to IVR, Ring Group, Queue, Open & Closed Schedules
    // -------------------------------------------------------------------------
    const didMappings: Array<{ name: string; did: string; type: string; value: string }> = [
      { name: "P6 DID IVR", did: "14165550601", type: "IVR", value: "p6-ivr" },
      { name: "P6 DID RingGroup", did: "14165550602", type: "RING_GROUP", value: "p6-hunt" },
      { name: "P6 DID Queue", did: "14165550603", type: "QUEUE", value: "p6-queue" },
      { name: "P6 DID OpenSched", did: "14165550604", type: "SCHEDULE", value: "p6-open" },
      { name: "P6 DID ClosedSched", did: "14165550605", type: "SCHEDULE", value: "p6-closed" },
    ];

    for (const m of didMappings) {
      const routeRes: {
        status: number;
        json: { ok?: boolean; data?: { id: string }; error?: { code?: string; message?: string } };
      } = await apiJson<{ id: string }>("POST", "/api/v1/routes/inbound", cookie, {
        name: m.name,
        didPattern: m.did,
        trunkId: createdIds.trunkId,
        priority: 10,
        destinationType: m.type,
        destinationValue: m.value,
        fallbackType: "HANGUP",
        fallbackValue: null,
        enabled: true,
      });
      assert.equal(routeRes.status, 201, `Inbound route ${m.name} failed: ${JSON.stringify(routeRes.json)}`);
      createdIds.inboundRouteIds.push(routeRes.json.data!.id);
    }

    // Apply all Phase 6 configs to live Asterisk
    const applyRes = await apiJson<{ job: { status: string } }>(
      "POST",
      "/api/v1/config/apply",
      cookie,
      {},
    );
    assert.equal(applyRes.status, 200, `Config apply failed: ${JSON.stringify(applyRes.json)}`);
    assert.equal(applyRes.json.data?.job.status, "SUCCEEDED");
    console.log("[PASS] Applied Phase 6 config (IVR, Ring Group, Queue, Schedules, Audio) to live Asterisk");

    // -------------------------------------------------------------------------
    // 5. Live SIP/RTP/DTMF Telephony Calls against Asterisk 22
    // -------------------------------------------------------------------------
    await trunkPeer.start(SIM_TRUNK_PORT);
    await ext101.start();
    await ext102.start();
    assert.equal(await ext101.register(120), 200, "Ext 101 must register");
    assert.equal(await ext102.register(120), 200, "Ext 102 must register");

    // Call A: IVR valid DTMF digit 1 -> Ext 101
    {
      const wait101 = ext101.waitForNextInvite(10000);
      const call = await trunkPeer.placeInboundCall("14165550601");
      assert.equal(call.status, 200, "IVR should answer call");
      await trunkPeer.sendPcmuSilence(call.remoteRtpPort, 8);
      await trunkPeer.sendDtmfDigit(call.remoteRtpPort, "1");
      await wait101;
      await sleep(250);
      await trunkPeer.hangup(call);
      console.log("[PASS] Live IVR valid DTMF '1' (custom uploaded audio prompt) routed to Ext 101");
    }

    // Call B: IVR invalid DTMF digit 9 -> invalidDest Ext 102
    {
      ext102.mode = "ANSWER";
      const wait102 = ext102.waitForNextInvite(10000);
      const call = await trunkPeer.placeInboundCall("14165550601");
      assert.equal(call.status, 200);
      await trunkPeer.sendPcmuSilence(call.remoteRtpPort, 8);
      await trunkPeer.sendDtmfDigit(call.remoteRtpPort, "9");
      await wait102;
      await sleep(250);
      await trunkPeer.hangup(call);
      console.log("[PASS] Live IVR invalid DTMF '9' routed to invalid fallback Ext 102");
    }

    // Call C: IVR timeout (no DTMF) -> timeoutDest Ext 101
    {
      const wait101 = ext101.waitForNextInvite(10000);
      const call = await trunkPeer.placeInboundCall("14165550601");
      assert.equal(call.status, 200);
      // Do not send any DTMF; wait for 600ms greeting + 2s WaitExten timeout
      await wait101;
      await sleep(250);
      await trunkPeer.hangup(call);
      console.log("[PASS] Live IVR input timeout routed to timeout fallback Ext 101");
    }

    // Call D: Ring Group busy/no-answer fallback (Ext 102 returns 486 Busy -> fallback Ext 101)
    {
      ext102.mode = "BUSY";
      const wait102Busy = ext102.waitForNextInvite(8000);
      const wait101Fallback = ext101.waitForNextInvite(10000);
      const call = await trunkPeer.placeInboundCall("14165550602");
      assert.equal(call.status, 200, "Ring group fallback should answer via Ext 101");
      await wait102Busy;
      await wait101Fallback;
      await sleep(250);
      await trunkPeer.hangup(call);
      ext102.mode = "ANSWER";
      console.log("[PASS] Live Ring Group HUNT received 486 Busy on Ext 102 and fell back to Ext 101");
    }

    // Call E: Queue overflow (joinEmpty=false, paused/unavailable agent -> overflow Ext 101)
    {
      const wait101Overflow = ext101.waitForNextInvite(10000);
      const call = await trunkPeer.placeInboundCall("14165550603");
      assert.equal(call.status, 200, "Queue overflow should answer via Ext 101");
      await wait101Overflow;
      await sleep(250);
      await trunkPeer.hangup(call);
      console.log("[PASS] Live Queue overflow (joinEmpty=false, no available agents) routed to Ext 101");
    }

    // Call F1: Live Open Schedule -> Ext 101
    {
      const wait101Open = ext101.waitForNextInvite(10000);
      const call = await trunkPeer.placeInboundCall("14165550604");
      assert.equal(call.status, 200);
      await wait101Open;
      await sleep(250);
      await trunkPeer.hangup(call);
      console.log("[PASS] Live Open Schedule (America/Toronto) routed to Open destination Ext 101");
    }

    // Call F2: Live Holiday-Closed Schedule -> Ext 102
    {
      const wait102Closed = ext102.waitForNextInvite(10000);
      const call = await trunkPeer.placeInboundCall("14165550605");
      assert.equal(call.status, 200);
      await wait102Closed;
      await sleep(250);
      await trunkPeer.hangup(call);
      console.log("[PASS] Live Holiday-Closed Schedule (America/Toronto holiday override) routed to Closed destination Ext 102");
    }

    console.log("=== ALL PHASE 6 ACCEPTANCE GATES PASSED ===");
  } finally {
    try { await ext101.register(0); } catch { /* ignore */ }
    try { await ext102.register(0); } catch { /* ignore */ }
    ext101.close();
    ext102.close();
    trunkPeer.close();

    // Clean up temporary Phase 6 test records in strict reverse dependency order
    for (const id of createdIds.inboundRouteIds) {
      await apiJson("DELETE", `/api/v1/routes/inbound/${id}`, cookie).catch(() => {});
    }
    for (const id of createdIds.scheduleIds) {
      await apiJson("DELETE", `/api/v1/schedules/${id}`, cookie).catch(() => {});
    }
    for (const id of createdIds.ivrIds) {
      await apiJson("DELETE", `/api/v1/ivrs/${id}`, cookie).catch(() => {});
    }
    for (const id of createdIds.ringGroupIds) {
      await apiJson("DELETE", `/api/v1/ring-groups/${id}`, cookie).catch(() => {});
    }
    for (const id of createdIds.queueIds) {
      await apiJson("DELETE", `/api/v1/queues/${id}`, cookie).catch(() => {});
    }
    for (const id of createdIds.audioIds) {
      await apiJson("DELETE", `/api/v1/audio/${id}`, cookie).catch(() => {});
    }
    if (createdIds.trunkId) {
      await apiJson("DELETE", `/api/v1/trunks/${createdIds.trunkId}`, cookie).catch(() => {});
    }
    // Re-apply clean baseline [101, 102]
    await apiJson("POST", "/api/v1/config/apply", cookie, {}).catch(() => {});
    await prisma.$disconnect();
  }
}

run().catch((err) => {
  console.error("[FAIL] Phase 6 acceptance test failed:", err);
  process.exit(1);
});
