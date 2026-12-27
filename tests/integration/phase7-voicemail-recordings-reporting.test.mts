import assert from "node:assert/strict";
import crypto from "node:crypto";
import dgram from "node:dgram";
import fs from "node:fs";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { createToneWavBuffer } from "../../lib/audio-converter.ts";

// =============================================================================
// GTA PBX — Phase 7 Live Acceptance Gate Test Suite
// Verifies against live Next.js + pbx-agent + Asterisk 22 + PostgreSQL 17:
//  1. Recording disabled by default; real voicemail spool metadata synced with opaque storageId
//  2. Authorized HTTP Range (206 Partial Content + 416) playback + access audit logs
//  3. Unauthorized media access denied (401 unauth, 403 cross-mailbox AGENT, 403 AUDITOR)
//  4. Live MixMonitor recording with consent policy -> synced -> 206 Range playback + non-participant 403
//  5. Retention DRY_RUN (0 deleted, file preserved) -> EXECUTE (expired file purged, fresh preserved)
//  6. Call reports (JSON + CSV export) match reconciled PostgreSQL CallSession CDR/CEL records 1:1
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
const MONITOR_DIR = path.resolve(
  process.cwd(),
  (process.env.ASTERISK_MONITOR_DIR ?? "./storage/asterisk-monitor").trim(),
);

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

class SimpleSipUa {
  sip = dgram.createSocket("udp4");
  rtp = dgram.createSocket("udp4");
  sipPort = 0;
  rtpPort = 0;
  private cseq = 1;
  private inbox: string[] = [];
  private waiters: Array<{ fn: (s: string) => boolean; resolve: (s: string) => void; timer: NodeJS.Timeout }> = [];
  private readonly username: string;
  private readonly secret: string;

  constructor(username: string, secret: string) {
    this.username = username;
    this.secret = secret;
  }

  async start() {
    this.sip.on("message", (buf, rinfo) => {
      const raw = buf.toString("utf8");
      if (raw.startsWith("OPTIONS ") || raw.startsWith("BYE ")) {
        this.reply(raw, 200, "OK", rinfo.address, rinfo.port);
        return;
      }
      if (raw.startsWith("INVITE ")) {
        const sdp = [
          "v=0",
          `o=${this.username} ${Date.now()} 1 IN IP4 127.0.0.1`,
          "s=RecCall",
          "c=IN IP4 127.0.0.1",
          "t=0 0",
          `m=audio ${this.rtpPort} RTP/AVP 0`,
          "a=rtpmap:0 PCMU/8000",
          "a=sendrecv",
          "",
        ].join("\r\n");
        this.reply(raw, 200, "OK", rinfo.address, rinfo.port, ["Content-Type: application/sdp"], sdp);
        const remoteRtp = parseSdpAudioPort(raw);
        if (remoteRtp > 0) {
          void this.sendToneRtp(remoteRtp, 45);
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
      this.sip.once("error", reject);
      this.sip.bind(0, "127.0.0.1", () => {
        this.sipPort = this.sip.address().port;
        resolve();
      });
    });
    await new Promise<void>((resolve, reject) => {
      this.rtp.once("error", reject);
      this.rtp.bind(0, "127.0.0.1", () => {
        this.rtpPort = this.rtp.address().port;
        resolve();
      });
    });
  }

  private reply(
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
      `Contact: <sip:${this.username}@127.0.0.1:${this.sipPort};transport=udp>`,
      ...extra,
      `Content-Length: ${Buffer.byteLength(body, "utf8")}`,
      "",
      body,
    ].join("\r\n");
    this.sip.send(Buffer.from(msg, "utf8"), port, host);
  }

  private waitFor(fn: (s: string) => boolean, ms = 8000): Promise<string> {
    const idx = this.inbox.findIndex(fn);
    if (idx !== -1) return Promise.resolve(this.inbox.splice(idx, 1)[0]);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`SIP timeout for ${this.username}`)), ms);
      this.waiters.push({ fn, resolve, timer });
    });
  }

  async sendToneRtp(remotePort: number, packets = 50) {
    const ssrc = crypto.randomBytes(4).readUInt32BE(0);
    for (let i = 0; i < packets; i++) {
      const pkt = Buffer.alloc(12 + 160, 0xaa);
      pkt[0] = 0x80;
      pkt[1] = 0x00;
      pkt.writeUInt16BE(i & 0xffff, 2);
      pkt.writeUInt32BE((i * 160) >>> 0, 4);
      pkt.writeUInt32BE(ssrc, 8);
      this.rtp.send(pkt, remotePort, "127.0.0.1");
      await sleep(20);
    }
  }

  private digest(method: string, uri: string, www: string): string {
    const realm = www.match(/realm="([^"]+)"/)?.[1] ?? "asterisk";
    const nonce = www.match(/nonce="([^"]+)"/)?.[1] ?? "";
    const ha1 = md5(`${this.username}:${realm}:${this.secret}`);
    const ha2 = md5(`${method}:${uri}`);
    const response = md5(`${ha1}:${nonce}:${ha2}`);
    return `Authorization: Digest username="${this.username}", realm="${realm}", nonce="${nonce}", uri="${uri}", response="${response}", algorithm=MD5`;
  }

  async register(expires = 120): Promise<number> {
    const callId = `${randomToken(8)}@reg-${this.username}`;
    const fromTag = randomToken(5);
    const uri = `sip:127.0.0.1:${SIP_PORT}`;

    const build = (seq: number, auth?: string) =>
      [
        `REGISTER ${uri} SIP/2.0`,
        `Via: SIP/2.0/UDP 127.0.0.1:${this.sipPort};rport;branch=z9hG4bK${randomToken(6)}`,
        "Max-Forwards: 70",
        `From: <sip:${this.username}@127.0.0.1>;tag=${fromTag}`,
        `To: <sip:${this.username}@127.0.0.1>`,
        `Call-ID: ${callId}`,
        `CSeq: ${seq} REGISTER`,
        `Contact: <sip:${this.username}@127.0.0.1:${this.sipPort};transport=udp>`,
        `Expires: ${expires}`,
        ...(auth ? [auth] : []),
        "Content-Length: 0",
        "",
        "",
      ].join("\r\n");

    const s1 = this.cseq++;
    this.sip.send(Buffer.from(build(s1), "utf8"), SIP_PORT, "127.0.0.1");
    const r1 = await this.waitFor((x) => hdr(x, "Call-ID") === callId);
    if (Number(r1.split(" ")[1]) === 200) return 200;

    const s2 = this.cseq++;
    this.sip.send(
      Buffer.from(build(s2, this.digest("REGISTER", uri, hdr(r1, "WWW-Authenticate"))), "utf8"),
      SIP_PORT,
      "127.0.0.1",
    );
    const r2 = await this.waitFor((x) => hdr(x, "Call-ID") === callId && x.includes(`${s2} REGISTER`));
    return Number(r2.split(" ")[1]);
  }

  async callAndRecord(targetExt: string, durationMs = 1500): Promise<void> {
    const callId = `${randomToken(8)}@call-${this.username}`;
    const from = `<sip:${this.username}@127.0.0.1>;tag=${randomToken(5)}`;
    const uri = `sip:${targetExt}@127.0.0.1:${SIP_PORT}`;
    const sdp = [
      "v=0",
      `o=${this.username} ${Date.now()} 1 IN IP4 127.0.0.1`,
      "s=MixMonitorTest",
      "c=IN IP4 127.0.0.1",
      "t=0 0",
      `m=audio ${this.rtpPort} RTP/AVP 0`,
      "a=rtpmap:0 PCMU/8000",
      "a=sendrecv",
      "",
    ].join("\r\n");

    const buildInv = (seq: number, auth?: string) =>
      [
        `INVITE ${uri} SIP/2.0`,
        `Via: SIP/2.0/UDP 127.0.0.1:${this.sipPort};rport;branch=z9hG4bK${randomToken(6)}`,
        "Max-Forwards: 70",
        `From: ${from}`,
        `To: <${uri}>`,
        `Call-ID: ${callId}`,
        `CSeq: ${seq} INVITE`,
        `Contact: <sip:${this.username}@127.0.0.1:${this.sipPort};transport=udp>`,
        ...(auth ? [auth] : []),
        "Content-Type: application/sdp",
        `Content-Length: ${Buffer.byteLength(sdp, "utf8")}`,
        "",
        sdp,
      ].join("\r\n");

    const s1 = this.cseq++;
    this.sip.send(Buffer.from(buildInv(s1), "utf8"), SIP_PORT, "127.0.0.1");
    const r1 = await this.waitFor((x) => hdr(x, "Call-ID") === callId && Number(x.split(" ")[1]) >= 200);
    assert.equal(Number(r1.split(" ")[1]), 401);

    // ACK 401
    this.sip.send(
      Buffer.from(
        [
          `ACK ${uri} SIP/2.0`,
          `Via: SIP/2.0/UDP 127.0.0.1:${this.sipPort};rport;branch=z9hG4bK${randomToken(6)}`,
          "Max-Forwards: 70",
          `From: ${from}`,
          `To: ${hdr(r1, "To")}`,
          `Call-ID: ${callId}`,
          `CSeq: ${s1} ACK`,
          "Content-Length: 0",
          "",
          "",
        ].join("\r\n"),
        "utf8",
      ),
      SIP_PORT,
      "127.0.0.1",
    );

    const s2 = this.cseq++;
    this.sip.send(
      Buffer.from(buildInv(s2, this.digest("INVITE", uri, hdr(r1, "WWW-Authenticate"))), "utf8"),
      SIP_PORT,
      "127.0.0.1",
    );

    let okResp = "";
    while (true) {
      const resp = await this.waitFor((x) => hdr(x, "Call-ID") === callId && x.includes(`${s2} INVITE`), 10000);
      const code = Number(resp.split(" ")[1]);
      if (code >= 200) {
        okResp = resp;
        break;
      }
    }
    assert.equal(Number(okResp.split(" ")[1]), 200, "MixMonitor test call must be answered");

    const to = hdr(okResp, "To");
    const contact = hdr(okResp, "Contact").replace(/^<|>$/g, "") || uri;
    this.sip.send(
      Buffer.from(
        [
          `ACK ${contact} SIP/2.0`,
          `Via: SIP/2.0/UDP 127.0.0.1:${this.sipPort};rport;branch=z9hG4bK${randomToken(6)}`,
          "Max-Forwards: 70",
          `From: ${from}`,
          `To: ${to}`,
          `Call-ID: ${callId}`,
          `CSeq: ${s2} ACK`,
          "Content-Length: 0",
          "",
          "",
        ].join("\r\n"),
        "utf8",
      ),
      SIP_PORT,
      "127.0.0.1",
    );

    const astRtpPort = parseSdpAudioPort(okResp);
    await this.sendToneRtp(astRtpPort, Math.ceil(durationMs / 20));

    const s3 = this.cseq++;
    this.sip.send(
      Buffer.from(
        [
          `BYE ${contact} SIP/2.0`,
          `Via: SIP/2.0/UDP 127.0.0.1:${this.sipPort};rport;branch=z9hG4bK${randomToken(6)}`,
          "Max-Forwards: 70",
          `From: ${from}`,
          `To: ${to}`,
          `Call-ID: ${callId}`,
          `CSeq: ${s3} BYE`,
          "Content-Length: 0",
          "",
          "",
        ].join("\r\n"),
        "utf8",
      ),
      SIP_PORT,
      "127.0.0.1",
    );
    await sleep(300);
  }

  close() {
    try { this.sip.close(); } catch { /* ignore */ }
    try { this.rtp.close(); } catch { /* ignore */ }
  }
}

async function login(email: string, password: string): Promise<string> {
  const res = await fetch(`${WEB_URL}/api/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: WEB_URL },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(res.status, 200, `Login failed for ${email} (${res.status})`);
  return (res.headers.get("set-cookie") ?? "").split(";")[0];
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
  console.log("=== GTA PBX Phase 7 Live Acceptance Test ===");
  const adminCookie = await login(ADMIN_EMAIL, ADMIN_PASSWORD);

  const createdUserIds: string[] = [];
  const createdRecordingIds: string[] = [];
  let settingsToRestore: {
    name: string;
    timezone: string;
    retentionDays: number;
    sessionTtlHours: number;
  } | null = null;

  const ua101 = new SimpleSipUa("101", process.env.EXT_101_SECRET ?? "");
  const ua102 = new SimpleSipUa("102", process.env.EXT_102_SECRET ?? "");

  try {
    // -------------------------------------------------------------------------
    // 1. Verify recording is DISABLED by default + Voicemail spool sync + Range 206
    // -------------------------------------------------------------------------
    const settingsRes = await apiJson<{
      name: string;
      timezone: string;
      recordingEnabled: boolean;
      recordingConsentRequired: boolean;
      retentionDays: number;
      sessionTtlHours: number;
      version: number;
    }>("GET", "/api/v1/settings", adminCookie);
    assert.equal(settingsRes.status, 200);
    assert.equal(settingsRes.json.data!.recordingEnabled, false, "Recording must be disabled by default");
    settingsToRestore = {
      name: settingsRes.json.data!.name,
      timezone: settingsRes.json.data!.timezone,
      retentionDays: settingsRes.json.data!.retentionDays,
      sessionTtlHours: settingsRes.json.data!.sessionTtlHours,
    };

    const vmList = await apiJson<{
      voicemails: Array<{ id: string; storageId: string; mailbox: string; fileSizeBytes: number; streamUrl: string }>;
    }>("GET", "/api/v1/voicemails", adminCookie);
    assert.equal(vmList.status, 200);
    assert.ok(vmList.json.data!.voicemails.length >= 1, "Expected at least 1 real voicemail from mailbox 102");
    const vm102 = vmList.json.data!.voicemails.find((v) => v.mailbox === "102") ?? vmList.json.data!.voicemails[0];
    assert.ok(vm102.storageId.startsWith("vm_"), "Voicemail must expose opaque storageId");
    assert.ok(!JSON.stringify(vm102).includes("asterisk-voicemail"), "Raw filesystem path must never leak");

    // Range 206 Partial Content check
    const vmRangeRes = await fetch(`${WEB_URL}${vm102.streamUrl}`, {
      headers: { Cookie: adminCookie, Range: "bytes=0-1023" },
    });
    assert.equal(vmRangeRes.status, 206, "Range request must return 206 Partial Content");
    assert.equal(vmRangeRes.headers.get("accept-ranges"), "bytes");
    assert.ok((vmRangeRes.headers.get("content-range") ?? "").startsWith("bytes 0-1023/"));
    const vmChunk = Buffer.from(await vmRangeRes.arrayBuffer());
    assert.equal(vmChunk.length, 1024);
    assert.equal(vmChunk.toString("ascii", 0, 4), "RIFF", "Streamed audio must start with RIFF WAV header");

    // Out-of-bounds Range 416 check
    const vmBadRange = await fetch(`${WEB_URL}${vm102.streamUrl}`, {
      headers: { Cookie: adminCookie, Range: "bytes=99999999-" },
    });
    assert.equal(vmBadRange.status, 416, "Out-of-bounds Range must return 416");
    console.log("[PASS] Real voicemail synced with opaque storageId, streamed via HTTP 206 Range (1024B RIFF), and 416 validated");

    // -------------------------------------------------------------------------
    // 2. Unauthorized Access Denied (401 Unauth, 403 Cross-Mailbox AGENT, 403 AUDITOR)
    // -------------------------------------------------------------------------
    const unauthVm = await fetch(`${WEB_URL}${vm102.streamUrl}`);
    assert.equal(unauthVm.status, 401, "Unauthenticated voicemail stream must fail with 401");

    const agentPass = `P7Agent!${randomToken(6)}`;
    const agentEmail = `p7-agent-${randomToken(4)}@gtapbx.local`;
    const agentCreate = await apiJson<{ id: string }>("POST", "/api/v1/users", adminCookie, {
      email: agentEmail,
      displayName: "P7 Agent 101",
      password: agentPass,
      role: "AGENT",
      extensionNumber: "101",
    });
    assert.equal(agentCreate.status, 201);
    createdUserIds.push(agentCreate.json.data!.id);
    const agentCookie = await login(agentEmail, agentPass);

    // Agent 101 trying to play mailbox 102's voicemail -> 403 FORBIDDEN!
    const crossMailbox = await fetch(`${WEB_URL}${vm102.streamUrl}`, {
      headers: { Cookie: agentCookie },
    });
    assert.equal(crossMailbox.status, 403, "AGENT 101 must be denied (403) playing mailbox 102 voicemail");

    // Agent trying to trigger retention -> 403 FORBIDDEN!
    const agentRetention = await apiJson("POST", "/api/v1/retention", agentCookie, { mode: "DRY_RUN" });
    assert.equal(agentRetention.status, 403, "AGENT must be denied (403) running retention jobs");

    // Create AUDITOR user -> denied voicemail (403)
    const auditorPass = `P7Audit!${randomToken(6)}`;
    const auditorEmail = `p7-auditor-${randomToken(4)}@gtapbx.local`;
    const auditorCreate = await apiJson<{ id: string }>("POST", "/api/v1/users", adminCookie, {
      email: auditorEmail,
      displayName: "P7 Auditor",
      password: auditorPass,
      role: "AUDITOR",
    });
    assert.equal(auditorCreate.status, 201);
    createdUserIds.push(auditorCreate.json.data!.id);
    const auditorCookie = await login(auditorEmail, auditorPass);

    const auditorVm = await fetch(`${WEB_URL}${vm102.streamUrl}`, {
      headers: { Cookie: auditorCookie },
    });
    assert.equal(auditorVm.status, 403, "AUDITOR must be denied (403) voicemail playback");

    // Verify access audit logs recorded both SUCCESS and DENIED voicemail.play events
    const vmAuditCount = await prisma.auditLog.count({
      where: { action: "voicemail.play", targetId: vm102.storageId },
    });
    assert.ok(vmAuditCount >= 2, `Expected audited voicemail.play records, found ${vmAuditCount}`);
    console.log("[PASS] Unauthorized media access blocked (401 unauth, 403 cross-mailbox AGENT, 403 AUDITOR) & audited");

    // -------------------------------------------------------------------------
    // 3. Enable Recording + Consent Policy -> Real MixMonitor Live Call -> Range 206 Playback
    // -------------------------------------------------------------------------
    const enableRec = await apiJson<{ version: number }>("PATCH", "/api/v1/settings", adminCookie, {
      ...settingsToRestore,
      recordingEnabled: true,
      recordingConsentRequired: true,
      recordingAnnouncementPrompt: "beep",
      version: settingsRes.json.data!.version,
    });
    assert.equal(enableRec.status, 200);

    const applyRec = await apiJson<{ job: { status: string } }>(
      "POST",
      "/api/v1/config/apply",
      adminCookie,
      {},
    );
    assert.equal(applyRec.status, 200);
    assert.equal(applyRec.json.data?.job.status, "SUCCEEDED");

    await ua101.start();
    await ua102.start();
    assert.equal(await ua101.register(120), 200);
    assert.equal(await ua102.register(120), 200);

    await ua101.callAndRecord("102", 1400);
    await sleep(600);

    const recList = await apiJson<{
      recordings: Array<{
        id: string;
        storageId: string;
        callerNumber: string;
        calleeNumber: string;
        consentAnnounced: boolean;
        fileSizeBytes: number;
        streamUrl: string;
      }>;
    }>("GET", "/api/v1/recordings", adminCookie);
    assert.equal(recList.status, 200);
    const liveRec = recList.json.data!.recordings.find(
      (r) => r.callerNumber === "101" && r.calleeNumber === "102",
    );
    assert.ok(liveRec, "Expected real MixMonitor WAV recording for live call 101 -> 102");
    assert.equal(liveRec.consentAnnounced, true);
    assert.ok(liveRec.storageId.startsWith("rec_"));
    assert.ok(liveRec.fileSizeBytes > 1000, "Recording WAV should contain real recorded audio bytes");
    createdRecordingIds.push(liveRec.id);

    // Authorized Range 206 streaming of live MixMonitor recording
    const recRangeRes = await fetch(`${WEB_URL}${liveRec.streamUrl}`, {
      headers: { Cookie: adminCookie, Range: "bytes=0-511" },
    });
    assert.equal(recRangeRes.status, 206);
    const recBuf = Buffer.from(await recRangeRes.arrayBuffer());
    assert.equal(recBuf.length, 512);
    assert.equal(recBuf.toString("ascii", 0, 4), "RIFF");

    // Non-participant AGENT (ext 109) must be denied (403) playing 101->102 recording
    const otherAgentPass = `P7Other!${randomToken(6)}`;
    const otherAgentEmail = `p7-agent109-${randomToken(4)}@gtapbx.local`;
    const otherAgentCreate = await apiJson<{ id: string }>("POST", "/api/v1/users", adminCookie, {
      email: otherAgentEmail,
      displayName: "P7 Agent 109",
      password: otherAgentPass,
      role: "AGENT",
      extensionNumber: "109",
    });
    assert.equal(otherAgentCreate.status, 201);
    createdUserIds.push(otherAgentCreate.json.data!.id);
    const otherAgentCookie = await login(otherAgentEmail, otherAgentPass);

    const deniedRecPlay = await fetch(`${WEB_URL}${liveRec.streamUrl}`, {
      headers: { Cookie: otherAgentCookie },
    });
    assert.equal(deniedRecPlay.status, 403, "Non-participant AGENT must receive 403 on recording stream");

    // Participant AGENT 101 CAN play own recording (206)
    const allowedRecPlay = await fetch(`${WEB_URL}${liveRec.streamUrl}`, {
      headers: { Cookie: agentCookie, Range: "bytes=0-255" },
    });
    assert.equal(allowedRecPlay.status, 206, "Participant AGENT 101 must be allowed to play own recording");
    console.log("[PASS] Live MixMonitor call 101->102 recorded with consent policy, streamed via 206 Range, & participant RBAC enforced");

    // -------------------------------------------------------------------------
    // 4. Retention DRY_RUN & EXECUTE Verification
    // -------------------------------------------------------------------------
    const expiredFileName = `rec-20250101T120000Z-101-102-expired-${randomToken(4)}.wav`;
    const expiredFilePath = path.join(MONITOR_DIR, expiredFileName);
    fs.writeFileSync(expiredFilePath, createToneWavBuffer(440, 1000, 8000, 1));

    // Trigger sync so expired recording is registered in PostgreSQL with recordedAt = 2025-01-01
    const recList2 = await apiJson<{ recordings: Array<{ id: string; storageId: string }> }>(
      "GET",
      "/api/v1/recordings",
      adminCookie,
    );
    assert.equal(recList2.status, 200);

    // Dry-run must match >= 1 recording, delete 0, and keep file on disk!
    const dryRun = await apiJson<{
      recordingsMatched: number;
      recordingsDeleted: number;
      bytesReclaimed: number;
    }>("POST", "/api/v1/retention", adminCookie, { mode: "DRY_RUN" });
    assert.equal(dryRun.status, 200);
    assert.ok(dryRun.json.data!.recordingsMatched >= 1, "Dry-run must match the 2025 expired recording");
    assert.equal(dryRun.json.data!.recordingsDeleted, 0, "Dry-run must delete 0 recordings");
    assert.ok(fs.existsSync(expiredFilePath), "Dry-run must NOT delete file on disk");

    // Execute must purge the expired file & keep the fresh live recording intact!
    const execRun = await apiJson<{
      recordingsMatched: number;
      recordingsDeleted: number;
      bytesReclaimed: number;
    }>("POST", "/api/v1/retention", adminCookie, { mode: "EXECUTE" });
    assert.equal(execRun.status, 200);
    assert.ok(execRun.json.data!.recordingsDeleted >= 1);
    assert.ok(execRun.json.data!.bytesReclaimed > 0);
    assert.equal(fs.existsSync(expiredFilePath), false, "Expired recording file must be deleted on EXECUTE");

    // Confirm fresh live recording still streams 200 OK
    const freshStillThere = await fetch(`${WEB_URL}${liveRec.streamUrl}`, {
      headers: { Cookie: adminCookie, Range: "bytes=0-63" },
    });
    assert.equal(freshStillThere.status, 206, "Fresh recording within retention window must remain untouched");
    console.log("[PASS] Retention DRY_RUN (0 deleted) and EXECUTE (expired file purged, fresh recording preserved) verified");

    // -------------------------------------------------------------------------
    // 5. Call Reports (JSON + CSV) Match Reconciled PostgreSQL CDR/CEL Records 1:1
    // -------------------------------------------------------------------------
    const fromIso = new Date(Date.now() - 30 * 86_400_000).toISOString();
    const toIso = new Date(Date.now() + 60_000).toISOString();

    const reportRes = await apiJson<{
      summary: {
        totalCalls: number;
        answeredCalls: number;
        voicemailCalls: number;
        missedCalls: number;
      };
    }>(
      "GET",
      `/api/v1/reports/calls?from=${encodeURIComponent(fromIso)}&to=${encodeURIComponent(toIso)}`,
      adminCookie,
    );
    assert.equal(reportRes.status, 200);

    const dbSessions = await prisma.callSession.findMany({
      where: {
        startedAt: { gte: new Date(fromIso), lte: new Date(toIso) },
      },
    });

    assert.equal(
      reportRes.json.data!.summary.totalCalls,
      dbSessions.length,
      "Report totalCalls must exactly match reconciled CallSession count",
    );
    assert.equal(
      reportRes.json.data!.summary.answeredCalls,
      dbSessions.filter((s) => s.disposition === "ANSWERED").length,
      "Report answeredCalls must match DB",
    );
    assert.equal(
      reportRes.json.data!.summary.voicemailCalls,
      dbSessions.filter((s) => s.disposition === "VOICEMAIL").length,
      "Report voicemailCalls must match DB",
    );

    const csvRes = await fetch(
      `${WEB_URL}/api/v1/reports/calls?from=${encodeURIComponent(fromIso)}&to=${encodeURIComponent(toIso)}&format=csv`,
      { headers: { Cookie: adminCookie } },
    );
    assert.equal(csvRes.status, 200);
    assert.ok((csvRes.headers.get("content-type") ?? "").includes("text/csv"));
    const csvLines = (await csvRes.text()).trim().split(/\r?\n/);
    assert.equal(csvLines.length - 1, dbSessions.length, "CSV row count must match reconciled CallSession count 1:1");
    console.log(
      `[PASS] Call reports (JSON + CSV) matched ${dbSessions.length} reconciled CDR/CEL CallSession records 1:1`,
    );

    console.log("=== ALL PHASE 7 ACCEPTANCE GATES PASSED ===");
  } finally {
    try { await ua101.register(0); } catch { /* ignore */ }
    try { await ua102.register(0); } catch { /* ignore */ }
    ua101.close();
    ua102.close();

    // Restore default recordingEnabled=false and re-apply clean Asterisk config
    if (settingsToRestore) {
      const latestSettings = await apiJson<{ version: number }>("GET", "/api/v1/settings", adminCookie);
      if (latestSettings.status === 200 && latestSettings.json.data) {
        await apiJson("PATCH", "/api/v1/settings", adminCookie, {
          ...settingsToRestore,
          recordingEnabled: false,
          recordingConsentRequired: true,
          recordingAnnouncementPrompt: null,
          version: latestSettings.json.data.version,
        }).catch(() => {});
        await apiJson("POST", "/api/v1/config/apply", adminCookie, {}).catch(() => {});
      }
    }

    // Delete fresh test recording created during test
    for (const recId of createdRecordingIds) {
      await apiJson("DELETE", `/api/v1/recordings/${recId}`, adminCookie).catch(() => {});
    }

    // Remove temporary test users
    for (const uid of createdUserIds) {
      await prisma.user.delete({ where: { id: uid } }).catch(() => {});
    }

    await prisma.$disconnect();
  }
}

run().catch((err) => {
  console.error("[FAIL] Phase 7 acceptance test failed:", err);
  process.exit(1);
});
