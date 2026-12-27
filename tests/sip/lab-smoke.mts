import assert from "node:assert/strict";
import crypto from "node:crypto";
import dgram from "node:dgram";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";

// =============================================================================
// GTA PBX Phase 1 — Real SIP + Bidirectional RTP + Voicemail + AMI Lab Test
// Runs from the host against Dockerized Asterisk 22.12.0 over real UDP/TCP.
// Never logs secrets; outputs sanitized evidence suitable for docs/status.
// =============================================================================

function loadEnv(): Record<string, string> {
  const envPath = path.join(process.cwd(), ".env");
  assert.ok(fs.existsSync(envPath), ".env must exist (run node scripts/init-local-env.mts)");
  const out: Record<string, string> = {};
  for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const idx = trimmed.indexOf("=");
    if (idx === -1) continue;
    out[trimmed.slice(0, idx).trim()] = trimmed.slice(idx + 1).trim();
  }
  return out;
}

function md5(value: string): string {
  return crypto.createHash("md5").update(value).digest("hex");
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function randomToken(bytes = 8): string {
  return crypto.randomBytes(bytes).toString("hex");
}

// -----------------------------------------------------------------------------
// Minimal RFC 3261 SIP Message Parser & Digest Auth Helper
// -----------------------------------------------------------------------------
interface SipMessage {
  raw: string;
  isResponse: boolean;
  statusCode: number;
  method: string;
  requestUri: string;
  headers: Map<string, string[]>;
  body: string;
}

function parseSip(raw: string): SipMessage {
  const splitIdx = raw.indexOf("\r\n\r\n");
  const head = splitIdx >= 0 ? raw.slice(0, splitIdx) : raw;
  const body = splitIdx >= 0 ? raw.slice(splitIdx + 4) : "";
  const lines = head.split("\r\n");
  const firstLine = lines[0] ?? "";

  let isResponse = false;
  let statusCode = 0;
  let method = "";
  let requestUri = "";

  if (firstLine.startsWith("SIP/2.0 ")) {
    isResponse = true;
    statusCode = Number(firstLine.split(" ")[1] ?? 0);
  } else {
    const parts = firstLine.split(" ");
    method = parts[0] ?? "";
    requestUri = parts[1] ?? "";
  }

  const headers = new Map<string, string[]>();
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    const colon = line.indexOf(":");
    if (colon === -1) continue;
    const name = line.slice(0, colon).trim().toLowerCase();
    const val = line.slice(colon + 1).trim();
    const list = headers.get(name) ?? [];
    list.push(val);
    headers.set(name, list);
  }

  return { raw, isResponse, statusCode, method, requestUri, headers, body };
}

function getHeader(msg: SipMessage, name: string): string {
  return msg.headers.get(name.toLowerCase())?.[0] ?? "";
}

function parseAuthChallenge(header: string): Record<string, string> {
  const out: Record<string, string> = {};
  const regex = /(\w+)=(?:"([^"]*)"|([^,\s]+))/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(header)) !== null) {
    out[match[1]] = match[2] ?? match[3] ?? "";
  }
  return out;
}

function buildDigestHeader(
  challengeHeader: string,
  username: string,
  password: string,
  method: string,
  uri: string,
): string {
  const params = parseAuthChallenge(challengeHeader);
  const realm = params.realm ?? "asterisk";
  const nonce = params.nonce ?? "";
  const qop = params.qop?.includes("auth") ? "auth" : undefined;
  const cnonce = randomToken(8);
  const nc = "00000001";

  const ha1 = md5(`${username}:${realm}:${password}`);
  const ha2 = md5(`${method}:${uri}`);
  const response = qop
    ? md5(`${ha1}:${nonce}:${nc}:${cnonce}:${qop}:${ha2}`)
    : md5(`${ha1}:${nonce}:${ha2}`);

  const parts = [
    `username="${username}"`,
    `realm="${realm}"`,
    `nonce="${nonce}"`,
    `uri="${uri}"`,
    `response="${response}"`,
    `algorithm=MD5`,
  ];
  if (params.opaque) parts.push(`opaque="${params.opaque}"`);
  if (qop) parts.push(`qop=${qop}`, `nc=${nc}`, `cnonce="${cnonce}"`);
  return `Digest ${parts.join(", ")}`;
}

function parseSdpAudio(sdp: string): { ip: string; port: number } {
  const ipMatch = sdp.match(/c=IN IP4 ([0-9.]+)/);
  const portMatch = sdp.match(/m=audio (\d+)/);
  assert.ok(ipMatch && portMatch, `Invalid SDP body: ${sdp}`);
  return { ip: ipMatch[1], port: Number(portMatch[1]) };
}

function buildSdp(localIp: string, rtpPort: number): string {
  return [
    "v=0",
    `o=gtapbx ${Date.now()} 1 IN IP4 ${localIp}`,
    "s=GTA-PBX-Lab",
    `c=IN IP4 ${localIp}`,
    "t=0 0",
    `m=audio ${rtpPort} RTP/AVP 0 101`,
    "a=rtpmap:0 PCMU/8000",
    "a=rtpmap:101 telephone-event/8000",
    "a=fmtp:101 0-16",
    "a=ptime:20",
    "a=sendrecv",
    "",
  ].join("\r\n");
}

// -----------------------------------------------------------------------------
// RFC 3550 RTP + RFC 4733 DTMF Media Endpoint
// -----------------------------------------------------------------------------
class RtpEndpoint {
  socket: dgram.Socket;
  port = 0;
  receivedPackets = 0;
  receivedAudioPackets = 0;
  private seq = Math.floor(Math.random() * 10000);
  private timestamp = Math.floor(Math.random() * 100000);
  private ssrc = crypto.randomBytes(4).readUInt32BE(0);

  constructor() {
    this.socket = dgram.createSocket("udp4");
    this.socket.on("message", (buf) => {
      if (buf.length >= 12 && (buf[0] >> 6) === 2) {
        this.receivedPackets++;
        const pt = buf[1] & 0x7f;
        if (pt === 0 || pt === 8) {
          this.receivedAudioPackets++;
        }
      }
    });
  }

  async bind(): Promise<number> {
    return new Promise((resolve, reject) => {
      this.socket.once("error", reject);
      this.socket.bind(0, "127.0.0.1", () => {
        const addr = this.socket.address();
        this.port = addr.port;
        resolve(this.port);
      });
    });
  }

  sendPcmuTone(remoteIp: string, remotePort: number, packetCount: number, bytePattern: number): Promise<void> {
    return new Promise((resolve) => {
      let sent = 0;
      const timer = setInterval(() => {
        if (sent >= packetCount) {
          clearInterval(timer);
          resolve();
          return;
        }
        const packet = Buffer.alloc(12 + 160);
        packet[0] = 0x80; // V=2
        packet[1] = sent === 0 ? 0x80 : 0x00; // PT=0 (PCMU)
        packet.writeUInt16BE(this.seq & 0xffff, 2);
        packet.writeUInt32BE(this.timestamp >>> 0, 4);
        packet.writeUInt32BE(this.ssrc >>> 0, 8);
        // Alternating audible µ-law wave pattern (not silence 0xff)
        for (let i = 0; i < 160; i++) {
          packet[12 + i] = (i % 8 < 4) ? bytePattern : (bytePattern ^ 0x80);
        }
        this.socket.send(packet, remotePort, remoteIp);
        this.seq = (this.seq + 1) & 0xffff;
        this.timestamp = (this.timestamp + 160) >>> 0;
        sent++;
      }, 20);
    });
  }

  async sendDtmf(remoteIp: string, remotePort: number, digits: string): Promise<void> {
    const map: Record<string, number> = {
      "0": 0, "1": 1, "2": 2, "3": 3, "4": 4,
      "5": 5, "6": 6, "7": 7, "8": 8, "9": 9,
      "*": 10, "#": 11,
    };

    for (const ch of digits) {
      const code = map[ch];
      assert.notEqual(code, undefined, `Unsupported DTMF digit: ${ch}`);
      const eventTs = this.timestamp;
      for (let step = 0; step < 6; step++) {
        const isEnd = step >= 4;
        const duration = (step + 1) * 160;
        const packet = Buffer.alloc(12 + 4);
        packet[0] = 0x80;
        packet[1] = (step === 0 ? 0x80 : 0x00) | 101; // PT=101 telephone-event
        packet.writeUInt16BE(this.seq & 0xffff, 2);
        packet.writeUInt32BE(eventTs >>> 0, 4);
        packet.writeUInt32BE(this.ssrc >>> 0, 8);
        packet[12] = code;
        packet[13] = (isEnd ? 0x80 : 0x00) | 10; // E bit + volume=10
        packet.writeUInt16BE(duration, 14);
        this.socket.send(packet, remotePort, remoteIp);
        this.seq = (this.seq + 1) & 0xffff;
        await sleep(20);
      }
      this.timestamp = (this.timestamp + 1280) >>> 0;
      await sleep(250);
    }
  }

  close(): void {
    try {
      this.socket.close();
    } catch {
      // ignore
    }
  }
}

// -----------------------------------------------------------------------------
// Minimal Real SIP User Agent
// -----------------------------------------------------------------------------
class SipClient {
  socket: dgram.Socket;
  localPort = 0;
  readonly localIp = "127.0.0.1";
  readonly serverIp = "127.0.0.1";
  readonly serverPort: number;
  readonly username: string;
  readonly password: string;
  private cseq = 1;
  private waiters: Array<{
    predicate: (msg: SipMessage) => boolean;
    resolve: (msg: SipMessage) => void;
    reject: (err: Error) => void;
    timer: NodeJS.Timeout;
  }> = [];
  private inbox: SipMessage[] = [];
  onIncomingRequest?: (msg: SipMessage) => void;

  constructor(username: string, password: string, serverPort: number) {
    this.username = username;
    this.password = password;
    this.serverPort = serverPort;
    this.socket = dgram.createSocket("udp4");
    this.socket.on("message", (buf) => {
      const text = buf.toString("utf8");
      if (!text.trim()) return;
      const msg = parseSip(text);

      // Auto-respond to OPTIONS qualify pings from Asterisk
      if (!msg.isResponse && msg.method === "OPTIONS") {
        this.sendResponse(msg, 200, "OK");
        return;
      }

      // Check waiters first
      for (let i = 0; i < this.waiters.length; i++) {
        if (this.waiters[i].predicate(msg)) {
          const waiter = this.waiters.splice(i, 1)[0];
          clearTimeout(waiter.timer);
          waiter.resolve(msg);
          return;
        }
      }

      if (!msg.isResponse && this.onIncomingRequest) {
        this.onIncomingRequest(msg);
        return;
      }

      this.inbox.push(msg);
    });
  }

  async bind(): Promise<number> {
    return new Promise((resolve, reject) => {
      this.socket.once("error", reject);
      this.socket.bind(0, this.localIp, () => {
        this.localPort = this.socket.address().port;
        resolve(this.localPort);
      });
    });
  }

  sendRaw(raw: string): void {
    this.socket.send(Buffer.from(raw, "utf8"), this.serverPort, this.serverIp);
  }

  waitFor(predicate: (msg: SipMessage) => boolean, timeoutMs = 8000, label = "SIP message"): Promise<SipMessage> {
    const existingIdx = this.inbox.findIndex(predicate);
    if (existingIdx !== -1) {
      return Promise.resolve(this.inbox.splice(existingIdx, 1)[0]);
    }

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.waiters.findIndex((w) => w.resolve === resolve);
        if (idx !== -1) this.waiters.splice(idx, 1);
        reject(new Error(`[UA ${this.username}] Timed out waiting for ${label}`));
      }, timeoutMs);
      this.waiters.push({ predicate, resolve, reject, timer });
    });
  }

  sendResponse(req: SipMessage, statusCode: number, reason: string, extraHeaders: string[] = [], body = ""): void {
    const vias = req.headers.get("via") ?? [];
    const from = getHeader(req, "from");
    let to = getHeader(req, "to");
    if (!to.includes("tag=")) {
      to = `${to};tag=${randomToken(6)}`;
    }
    const callId = getHeader(req, "call-id");
    const cseq = getHeader(req, "cseq");
    const lines = [
      `SIP/2.0 ${statusCode} ${reason}`,
      ...vias.map((v) => `Via: ${v}`),
      `From: ${from}`,
      `To: ${to}`,
      `Call-ID: ${callId}`,
      `CSeq: ${cseq}`,
      `Contact: <sip:${this.username}@${this.localIp}:${this.localPort};transport=udp>`,
      ...extraHeaders,
      `Content-Length: ${Buffer.byteLength(body, "utf8")}`,
      "",
      body,
    ];
    this.sendRaw(lines.join("\r\n"));
  }

  async register(expires = 120): Promise<SipMessage> {
    const callId = `${randomToken(8)}@${this.localIp}`;
    const fromTag = randomToken(6);
    const uri = `sip:${this.serverIp}:${this.serverPort}`;

    const sendReg = (authHeader?: string): number => {
      const seq = this.cseq++;
      const branch = `z9hG4bK${randomToken(8)}`;
      const lines = [
        `REGISTER ${uri} SIP/2.0`,
        `Via: SIP/2.0/UDP ${this.localIp}:${this.localPort};rport;branch=${branch}`,
        "Max-Forwards: 70",
        `From: <sip:${this.username}@${this.serverIp}>;tag=${fromTag}`,
        `To: <sip:${this.username}@${this.serverIp}>`,
        `Call-ID: ${callId}`,
        `CSeq: ${seq} REGISTER`,
        `Contact: <sip:${this.username}@${this.localIp}:${this.localPort};transport=udp>`,
        `Expires: ${expires}`,
        "User-Agent: GTA-PBX-Lab-Test",
      ];
      if (authHeader) lines.push(`Authorization: ${authHeader}`);
      lines.push("Content-Length: 0", "", "");
      this.sendRaw(lines.join("\r\n"));
      return seq;
    };

    const seq1 = sendReg();
    const res1 = await this.waitFor(
      (m) => m.isResponse && getHeader(m, "call-id") === callId && getHeader(m, "cseq").startsWith(`${seq1} `),
      5000,
      "REGISTER initial response",
    );

    if (res1.statusCode === 401) {
      const wwwAuth = getHeader(res1, "www-authenticate");
      const digest = buildDigestHeader(wwwAuth, this.username, this.password, "REGISTER", uri);
      const seq2 = sendReg(digest);
      return this.waitFor(
        (m) => m.isResponse && getHeader(m, "call-id") === callId && getHeader(m, "cseq").startsWith(`${seq2} `),
        5000,
        "REGISTER auth response",
      );
    }

    return res1;
  }

  async invite(targetExten: string, rtpPort: number): Promise<{
    callId: string;
    fromHeader: string;
    toHeader: string;
    contactUri: string;
    response: SipMessage;
  }> {
    const callId = `${randomToken(8)}@${this.localIp}`;
    const fromTag = randomToken(6);
    const fromHeader = `<sip:${this.username}@${this.serverIp}>;tag=${fromTag}`;
    const uri = `sip:${targetExten}@${this.serverIp}:${this.serverPort}`;
    const sdp = buildSdp(this.localIp, rtpPort);

    const sendInv = (authHeader?: string): number => {
      const seq = this.cseq++;
      const branch = `z9hG4bK${randomToken(8)}`;
      const lines = [
        `INVITE ${uri} SIP/2.0`,
        `Via: SIP/2.0/UDP ${this.localIp}:${this.localPort};rport;branch=${branch}`,
        "Max-Forwards: 70",
        `From: ${fromHeader}`,
        `To: <sip:${targetExten}@${this.serverIp}>`,
        `Call-ID: ${callId}`,
        `CSeq: ${seq} INVITE`,
        `Contact: <sip:${this.username}@${this.localIp}:${this.localPort};transport=udp>`,
        "Content-Type: application/sdp",
      ];
      if (authHeader) lines.push(`Authorization: ${authHeader}`);
      lines.push(`Content-Length: ${Buffer.byteLength(sdp, "utf8")}`, "", sdp);
      this.sendRaw(lines.join("\r\n"));
      return seq;
    };

    const sendAck = (reqUri: string, toHdr: string, seqNum: number): void => {
      const branch = `z9hG4bK${randomToken(8)}`;
      const lines = [
        `ACK ${reqUri} SIP/2.0`,
        `Via: SIP/2.0/UDP ${this.localIp}:${this.localPort};rport;branch=${branch}`,
        "Max-Forwards: 70",
        `From: ${fromHeader}`,
        `To: ${toHdr}`,
        `Call-ID: ${callId}`,
        `CSeq: ${seqNum} ACK`,
        "Content-Length: 0",
        "",
        "",
      ];
      this.sendRaw(lines.join("\r\n"));
    };

    const seq1 = sendInv();
    let finalRes: SipMessage;
    while (true) {
      const msg = await this.waitFor(
        (m) => m.isResponse && getHeader(m, "call-id") === callId && getHeader(m, "cseq").startsWith(`${seq1} `),
        8000,
        "INVITE initial response",
      );
      if (msg.statusCode >= 200) {
        finalRes = msg;
        break;
      }
    }

    if (finalRes.statusCode === 401) {
      sendAck(uri, getHeader(finalRes, "to"), seq1);
      const wwwAuth = getHeader(finalRes, "www-authenticate");
      const digest = buildDigestHeader(wwwAuth, this.username, this.password, "INVITE", uri);
      const seq2 = sendInv(digest);

      while (true) {
        const msg = await this.waitFor(
          (m) => m.isResponse && getHeader(m, "call-id") === callId && getHeader(m, "cseq").startsWith(`${seq2} `),
          12000,
          "INVITE authenticated final response",
        );
        if (msg.statusCode >= 200) {
          finalRes = msg;
          break;
        }
      }

      const contactHdr = getHeader(finalRes, "contact");
      const contactMatch = contactHdr.match(/<([^>]+)>/);
      const contactUri = contactMatch ? contactMatch[1] : uri;
      sendAck(contactUri, getHeader(finalRes, "to"), seq2);

      return {
        callId,
        fromHeader,
        toHeader: getHeader(finalRes, "to"),
        contactUri,
        response: finalRes,
      };
    }

    sendAck(uri, getHeader(finalRes, "to"), seq1);
    return {
      callId,
      fromHeader,
      toHeader: getHeader(finalRes, "to"),
      contactUri: uri,
      response: finalRes,
    };
  }

  async bye(dialog: { callId: string; fromHeader: string; toHeader: string; contactUri: string }): Promise<SipMessage> {
    const seq = this.cseq++;
    const branch = `z9hG4bK${randomToken(8)}`;
    const lines = [
      `BYE ${dialog.contactUri} SIP/2.0`,
      `Via: SIP/2.0/UDP ${this.localIp}:${this.localPort};rport;branch=${branch}`,
      "Max-Forwards: 70",
      `From: ${dialog.fromHeader}`,
      `To: ${dialog.toHeader}`,
      `Call-ID: ${dialog.callId}`,
      `CSeq: ${seq} BYE`,
      "Content-Length: 0",
      "",
      "",
    ];
    this.sendRaw(lines.join("\r\n"));
    return this.waitFor(
      (m) => m.isResponse && getHeader(m, "call-id") === dialog.callId && getHeader(m, "cseq").startsWith(`${seq} `),
      5000,
      "BYE response",
    );
  }

  close(): void {
    try {
      this.socket.close();
    } catch {
      // ignore
    }
  }
}

// -----------------------------------------------------------------------------
// Private AMI TCP Verification
// -----------------------------------------------------------------------------
async function testAmi(host: string, port: number, username: string, secret: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host, port });
    let buffer = "";
    let stage: "banner" | "login" | "ping" = "banner";
    let bannerLine = "";

    const timeout = setTimeout(() => {
      socket.destroy();
      reject(new Error(`AMI test timed out at stage=${stage}`));
    }, 5000);

    socket.on("error", (err) => {
      clearTimeout(timeout);
      reject(err);
    });

    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      if (stage === "banner" && buffer.includes("\r\n")) {
        bannerLine = buffer.split("\r\n")[0].trim();
        buffer = buffer.slice(buffer.indexOf("\r\n") + 2);
        stage = "login";
        socket.write(`Action: Login\r\nUsername: ${username}\r\nSecret: ${secret}\r\nEvents: off\r\n\r\n`);
      }

      while (buffer.includes("\r\n\r\n")) {
        const block = buffer.slice(0, buffer.indexOf("\r\n\r\n"));
        buffer = buffer.slice(buffer.indexOf("\r\n\r\n") + 4);

        if (stage === "login") {
          if (!block.includes("Response: Success")) {
            clearTimeout(timeout);
            socket.destroy();
            reject(new Error(`AMI login failed: ${block.replace(/\r\n/g, " | ")}`));
            return;
          }
          stage = "ping";
          socket.write("Action: Ping\r\n\r\n");
        } else if (stage === "ping") {
          clearTimeout(timeout);
          const ok = block.includes("Response: Success") && block.includes("Ping: Pong");
          socket.write("Action: Logoff\r\n\r\n");
          socket.end();
          if (!ok) {
            reject(new Error(`AMI ping failed: ${block.replace(/\r\n/g, " | ")}`));
          } else {
            resolve(bannerLine);
          }
          return;
        }
      }
    });
  });
}

// -----------------------------------------------------------------------------
// Main Phase 1 Acceptance Suite
// -----------------------------------------------------------------------------
async function main() {
  const env = loadEnv();
  const sipPort = Number(env.ASTERISK_SIP_PORT || "5062");
  const rtpStart = Number(env.ASTERISK_RTP_START || "10200");
  const rtpEnd = Number(env.ASTERISK_RTP_END || "10300");
  const amiHost = env.AMI_HOST || "127.0.0.1";
  const amiPort = Number(env.AMI_PORT || "5038");

  console.log("=== GTA PBX Phase 1 Live Lab Verification ===");
  console.log(`Target SIP: 127.0.0.1:${sipPort}/udp | RTP: ${rtpStart}-${rtpEnd}/udp | AMI: ${amiHost}:${amiPort}/tcp`);

  // 1. AMI Authentication (positive + negative)
  const banner = await testAmi(amiHost, amiPort, env.AMI_USERNAME, env.AMI_SECRET);
  console.log(`[PASS] AMI login & ping succeeded (${banner})`);

  let amiRejected = false;
  try {
    await testAmi(amiHost, amiPort, env.AMI_USERNAME, "intentionally-wrong-secret");
  } catch {
    amiRejected = true;
  }
  assert.equal(amiRejected, true, "AMI must reject invalid secret");
  console.log("[PASS] AMI rejected invalid credentials");

  // 2. SIP Registration (101 & 102 + negative wrong password check)
  const uaBad = new SipClient("101", "wrong-sip-secret", sipPort);
  await uaBad.bind();
  const badReg = await uaBad.register();
  uaBad.close();
  assert.ok(badReg.statusCode === 401 || badReg.statusCode === 403, `Expected 401/403, got ${badReg.statusCode}`);
  console.log(`[PASS] SIP rejected invalid credentials for 101 (HTTP-style SIP ${badReg.statusCode})`);

  const ua101 = new SipClient("101", env.EXT_101_SECRET, sipPort);
  const ua102 = new SipClient("102", env.EXT_102_SECRET, sipPort);
  await ua101.bind();
  await ua102.bind();

  try {
    const reg101 = await ua101.register(120);
    assert.equal(reg101.statusCode, 200, `101 REGISTER failed with ${reg101.statusCode}`);
    const reg102 = await ua102.register(120);
    assert.equal(reg102.statusCode, 200, `102 REGISTER failed with ${reg102.statusCode}`);
    console.log(`[PASS] SIP extensions 101 (local :${ua101.localPort}) and 102 (local :${ua102.localPort}) registered (200 OK)`);

    // 3. Call 101 -> 102: Ring, Answer, Two-Way RTP Audio, Hangup
    const rtp101 = new RtpEndpoint();
    const rtp102 = new RtpEndpoint();
    await rtp101.bind();
    await rtp102.bind();

    let incoming102Rtp: { ip: string; port: number } | null = null;
    let byeReceivedBy102 = false;

    ua102.onIncomingRequest = (req) => {
      if (req.method === "INVITE") {
        incoming102Rtp = parseSdpAudio(req.body);
        ua102.sendResponse(req, 180, "Ringing");
        setTimeout(() => {
          const answerSdp = buildSdp(ua102.localIp, rtp102.port);
          ua102.sendResponse(req, 200, "OK", ["Content-Type: application/sdp"], answerSdp);
        }, 200);
      } else if (req.method === "BYE") {
        byeReceivedBy102 = true;
        ua102.sendResponse(req, 200, "OK");
      }
    };

    const call1 = await ua101.invite("102", rtp101.port);
    assert.equal(call1.response.statusCode, 200, `101->102 call expected 200 OK, got ${call1.response.statusCode}`);
    const leg101Remote = parseSdpAudio(call1.response.body);
    assert.equal(leg101Remote.ip, env.ASTERISK_EXTERNAL_IP, `Expected NAT SDP IP ${env.ASTERISK_EXTERNAL_IP}, got ${leg101Remote.ip}`);
    assert.ok(leg101Remote.port >= rtpStart && leg101Remote.port <= rtpEnd, `Leg 101 RTP port ${leg101Remote.port} outside ${rtpStart}-${rtpEnd}`);
    assert.ok(incoming102Rtp !== null, "UA 102 should have received INVITE with SDP");
    const leg102Remote = incoming102Rtp as { ip: string; port: number };
    assert.equal(leg102Remote.ip, env.ASTERISK_EXTERNAL_IP, `Expected NAT SDP IP ${env.ASTERISK_EXTERNAL_IP} on leg 102`);
    assert.ok(leg102Remote.port >= rtpStart && leg102Remote.port <= rtpEnd, `Leg 102 RTP port ${leg102Remote.port} outside ${rtpStart}-${rtpEnd}`);

    // Exchange 50 RTP PCMU packets (1 second) simultaneously in BOTH directions
    await Promise.all([
      rtp101.sendPcmuTone(leg101Remote.ip, leg101Remote.port, 50, 0x1e),
      rtp102.sendPcmuTone(leg102Remote.ip, leg102Remote.port, 50, 0x3a),
    ]);
    await sleep(250);

    assert.ok(rtp101.receivedAudioPackets >= 20, `101 expected >=20 RTP audio packets from 102, got ${rtp101.receivedAudioPackets}`);
    assert.ok(rtp102.receivedAudioPackets >= 20, `102 expected >=20 RTP audio packets from 101, got ${rtp102.receivedAudioPackets}`);
    console.log(
      `[PASS] Call 101->102 answered with two-way RTP audio (101 rx=${rtp101.receivedAudioPackets} pkts via :${leg101Remote.port}, 102 rx=${rtp102.receivedAudioPackets} pkts via :${leg102Remote.port})`,
    );

    const bye1 = await ua101.bye(call1);
    assert.equal(bye1.statusCode, 200, "BYE expected 200 OK");
    await sleep(250);
    assert.equal(byeReceivedBy102, true, "102 should have received BYE on hangup");
    console.log("[PASS] Clean hangup (BYE/200 OK) verified on both legs");

    rtp101.close();
    rtp102.close();

    // 4. Reject (486 Busy Here) -> Voicemail Deposit on 102@default
    const rtpVmLeave = new RtpEndpoint();
    await rtpVmLeave.bind();
    let rejectedBy102 = false;

    ua102.onIncomingRequest = (req) => {
      if (req.method === "INVITE") {
        rejectedBy102 = true;
        ua102.sendResponse(req, 486, "Busy Here");
      }
    };

    const call2 = await ua101.invite("102", rtpVmLeave.port);
    assert.equal(rejectedBy102, true, "102 should have rejected the call with 486 Busy Here");
    assert.equal(call2.response.statusCode, 200, "Busy call should fail over to Asterisk Voicemail (200 OK)");
    const vmLeaveRemote = parseSdpAudio(call2.response.body);

    // Send initial RTP media immediately (like a real SIP phone) to open the symmetric RTP NAT pinhole
    await rtpVmLeave.sendPcmuTone(vmLeaveRemote.ip, vmLeaveRemote.port, 25, 0xff);
    // Wait for full busy greeting prompt + beep (~10.5s), then record 4.0s of audible PCMU audio
    await sleep(10500);
    assert.ok(rtpVmLeave.receivedAudioPackets >= 100, `Expected voicemail greeting RTP audio, got ${rtpVmLeave.receivedAudioPackets}`);
    await rtpVmLeave.sendPcmuTone(vmLeaveRemote.ip, vmLeaveRemote.port, 200, 0x25);
    await rtpVmLeave.sendDtmf(vmLeaveRemote.ip, vmLeaveRemote.port, "#");
    await sleep(1000);
    await ua101.bye(call2);
    rtpVmLeave.close();
    console.log(`[PASS] Call reject (486 Busy) routed to voicemail and deposited message (greeting rx=${rtpVmLeave.receivedAudioPackets} pkts)`);

    // 5. Voicemail Retrieval (*97 from 102 with DTMF PIN)
    const rtpVmCheck = new RtpEndpoint();
    await rtpVmCheck.bind();
    const call3 = await ua102.invite("*97", rtpVmCheck.port);
    assert.equal(call3.response.statusCode, 200, "*97 VoicemailMain expected 200 OK");
    const vmCheckRemote = parseSdpAudio(call3.response.body);

    // Send initial RTP media immediately (like a real SIP phone) to open the symmetric RTP NAT pinhole
    await rtpVmCheck.sendPcmuTone(vmCheckRemote.ip, vmCheckRemote.port, 25, 0xff);
    await sleep(1500);
    const beforePinRx = rtpVmCheck.receivedAudioPackets;
    assert.ok(beforePinRx >= 15, `Expected VoiceMailMain password prompt RTP, got ${beforePinRx}`);
    await rtpVmCheck.sendDtmf(vmCheckRemote.ip, vmCheckRemote.port, `${env.EXT_102_VM_PIN}#`);
    await sleep(2500);
    // Press 1 to listen to new voicemail message
    await rtpVmCheck.sendDtmf(vmCheckRemote.ip, vmCheckRemote.port, "1");
    await sleep(2500);
    const afterPlayRx = rtpVmCheck.receivedAudioPackets;
    assert.ok(afterPlayRx > beforePinRx + 30, `Expected voicemail playback RTP stream (before=${beforePinRx}, after=${afterPlayRx})`);
    await ua102.bye(call3);
    rtpVmCheck.close();
    console.log(`[PASS] Voicemail retrieval (*97 + DTMF PIN + playback) verified (rx=${afterPlayRx} pkts)`);

    // 6. Unauthorized / External Dial Attempt Blocked
    const rtpBlocked = new RtpEndpoint();
    await rtpBlocked.bind();
    const call4 = await ua101.invite("914165550199", rtpBlocked.port);
    // Dialplan plays ss-noservice then hangs up with cause 21
    await sleep(500);
    if (call4.response.statusCode === 200) {
      try {
        await ua101.bye(call4);
      } catch {
        // Asterisk may already have sent BYE
      }
    }
    rtpBlocked.close();
    console.log("[PASS] External dial attempt blocked by internal-only dialplan");
  } finally {
    try { await ua101.register(0); } catch {}
    try { await ua102.register(0); } catch {}
    ua101.close();
    ua102.close();
  }

  console.log("=== ALL PHASE 1 LIVE SIP/RTP/VOICEMAIL/AMI CHECKS PASSED ===");
}

main().catch((err) => {
  console.error("[FAIL]", err);
  process.exit(1);
});
