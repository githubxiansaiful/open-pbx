import assert from "node:assert/strict";
import { execSync } from "node:child_process";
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

const WEB_URL = process.env.TEST_BASE_URL ?? "http://127.0.0.1:3000";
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

// Lightweight SIP UA for generating one real live call during Phase 3 verification
class MiniSipUa {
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
    const vias = req
      .split("\r\n")
      .filter((l) => /^via:/i.test(l));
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

  async register(expires = 60): Promise<void> {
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
      assert.ok(r2.startsWith("SIP/2.0 200"), `REGISTER failed for ${this.username}`);
    }
  }

  async invite(exten: string): Promise<{ callId: string; from: string; to: string; contact: string }> {
    const callId = `${randomToken(8)}@127.0.0.1`;
    const from = `<sip:${this.username}@127.0.0.1>;tag=${randomToken(5)}`;
    const uri = `sip:${exten}@127.0.0.1:${this.serverPort}`;
    const sdp = [
      "v=0",
      `o=gtapbx ${Date.now()} 1 IN IP4 127.0.0.1`,
      "s=Phase3Test",
      "c=IN IP4 127.0.0.1",
      "t=0 0",
      "m=audio 40100 RTP/AVP 0",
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
    await this.waitFor((m) => m.includes(dlg.callId) && m.includes(`CSeq: ${seq} `));
  }

  close() {
    try {
      this.socket.close();
    } catch {
      // ignore
    }
  }
}

async function loginAdmin(): Promise<string> {
  const res = await fetch(`${WEB_URL}/api/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: WEB_URL },
    body: JSON.stringify({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }),
  });
  assert.equal(res.status, 200, "Admin login failed");
  const cookie = res.headers.get("set-cookie")?.match(/gta_pbx_session=([^;]+)/)?.[1];
  assert.ok(cookie, "Missing session cookie");
  return cookie;
}

async function main() {
  console.log("=== GTA PBX Phase 3 Read-Only Integration Verification ===");

  // 1. Private pbx-agent enforces Bearer auth
  const unauthAgent = await fetch(`${AGENT_URL}/internal/health`);
  assert.equal(unauthAgent.status, 401, "pbx-agent must reject unauthenticated calls");

  const agentHealthRes = await fetch(`${AGENT_URL}/internal/health`, {
    headers: { Authorization: `Bearer ${AGENT_TOKEN}` },
  });
  assert.equal(agentHealthRes.status, 200);
  const agentHealth = (await agentHealthRes.json()) as { amiStatus: string; endpointCount: number };
  assert.equal(agentHealth.amiStatus, "connected", `Expected AMI connected, got ${agentHealth.amiStatus}`);
  assert.ok(agentHealth.endpointCount >= 2, `Expected >=2 endpoints, got ${agentHealth.endpointCount}`);
  console.log(`[PASS] pbx-agent private auth & AMI connected (${agentHealth.endpointCount} endpoints)`);

  // 2. Unauthenticated Next.js SSE & Phase 3 endpoints fail server-side
  for (const ep of ["/api/v1/overview", "/api/v1/calls/live", "/api/v1/calls", "/api/v1/events/stream"]) {
    const res = await fetch(`${WEB_URL}${ep}`);
    assert.equal(res.status, 401, `Expected 401 for unauthenticated ${ep}`);
  }
  console.log("[PASS] Unauthenticated /overview, /calls/live, /calls, and /events/stream return 401");

  const cookie = await loginAdmin();

  try {
    // 3. Open authenticated SSE stream and capture live events while placing a real SIP call
    const sseAbort = new AbortController();
    const receivedEvents: string[] = [];
    const ssePromise = (async () => {
      const res = await fetch(`${WEB_URL}/api/v1/events/stream`, {
        headers: { Cookie: `gta_pbx_session=${cookie}` },
        signal: sseAbort.signal,
      });
      assert.equal(res.status, 200);
      const reader = res.body!.getReader();
      const dec = new TextDecoder();
      let buf = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        while (buf.includes("\n\n")) {
          const frame = buf.slice(0, buf.indexOf("\n\n"));
          buf = buf.slice(buf.indexOf("\n\n") + 2);
          const evLine = frame.split("\n").find((l) => l.startsWith("event:"));
          if (evLine) receivedEvents.push(evLine.slice(6).trim());
        }
      }
    })().catch(() => {});

    await sleep(600);
    assert.ok(receivedEvents.includes("snapshot.sync"), "SSE must emit initial snapshot.sync");

    // Record baseline linked call count before our live call
    const beforeCount = await prisma.callSession.count();

    // Place a real local SIP call 101 -> 102 and keep it up for 2 seconds so Live Calls sees it!
    const ua101 = new MiniSipUa("101", process.env.EXT_101_SECRET ?? "", SIP_PORT);
    const ua102 = new MiniSipUa("102", process.env.EXT_102_SECRET ?? "", SIP_PORT);
    await ua101.bind();
    await ua102.bind();

    try {
      await ua101.register(60);
      await ua102.register(60);

      ua102.onInvite = (req) => {
        ua102.reply(req, 180, "Ringing");
        const sdp = [
          "v=0",
          `o=gtapbx ${Date.now()} 1 IN IP4 127.0.0.1`,
          "s=Phase3Ans",
          "c=IN IP4 127.0.0.1",
          "t=0 0",
          "m=audio 40102 RTP/AVP 0",
          "a=rtpmap:0 PCMU/8000",
          "a=sendrecv",
          "",
        ].join("\r\n");
        setTimeout(() => {
          ua102.reply(req, 200, "OK", ["Content-Type: application/sdp"], sdp);
        }, 250);
      };

      const dlg = await ua101.invite("102");
      await sleep(700);

      // Query /api/v1/calls/live while call is active!
      const liveRes = await fetch(`${WEB_URL}/api/v1/calls/live`, {
        headers: { Cookie: `gta_pbx_session=${cookie}` },
      });
      assert.equal(liveRes.status, 200);
      const liveJson = (await liveRes.json()) as {
        data: { liveCalls: Array<{ callerNumber: string; calleeNumber: string; state: string; legs: unknown[] }> };
      };
      assert.ok(liveJson.data.liveCalls.length >= 1, "Expected >=1 live call while 101->102 is active");
      const activeCall = liveJson.data.liveCalls.find(
        (c) => c.callerNumber === "101" && c.calleeNumber === "102",
      );
      assert.ok(activeCall, "Active 101->102 linked call must appear in /api/v1/calls/live");
      assert.equal(activeCall.state, "up");
      assert.ok(activeCall.legs.length >= 2, "Linked call must group both PJSIP legs under one session");
      console.log(
        `[PASS] Real live call 101->102 appeared in /api/v1/calls/live (state=${activeCall.state}, legs=${activeCall.legs.length})`,
      );

      await sleep(1000);
      await ua101.bye(dlg);
    } finally {
      try { await ua101.register(0); } catch {}
      try { await ua102.register(0); } catch {}
      ua101.close();
      ua102.close();
    }

    await sleep(1500);
    sseAbort.abort();
    await ssePromise;

    assert.ok(receivedEvents.includes("call.started"), `Expected call.started in SSE (${receivedEvents.join(",")})`);
    assert.ok(receivedEvents.includes("call.ended"), `Expected call.ended in SSE (${receivedEvents.join(",")})`);
    console.log(`[PASS] Realtime SSE delivered live call lifecycle (${Array.from(new Set(receivedEvents)).join(", ")})`);

    // 4. Verify durable CDR/CEL reconciliation created exactly +1 CallSession (not duplicated per leg!)
    const afterCount = await prisma.callSession.count();
    assert.equal(
      afterCount,
      beforeCount + 1,
      `Expected exactly +1 reconciled CallSession (before=${beforeCount}, after=${afterCount})`,
    );

    const overviewRes = await fetch(`${WEB_URL}/api/v1/overview`, {
      headers: { Cookie: `gta_pbx_session=${cookie}` },
    });
    assert.equal(overviewRes.status, 200);
    const overviewJson = (await overviewRes.json()) as {
      data: { metrics: { totalLinkedCalls: number; answeredCount: number } };
    };
    assert.equal(overviewJson.data.metrics.totalLinkedCalls, afterCount);
    console.log(
      `[PASS] Linked-call reconciliation counted 1 session for multi-leg call (total=${afterCount}, answered=${overviewJson.data.metrics.answeredCount})`,
    );

    // 5. Duplicate event / re-import idempotency check
    const legsBefore = await prisma.callLeg.count();
    for (let i = 0; i < 2; i++) {
      const recRes = await fetch(`${AGENT_URL}/internal/reconcile`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${AGENT_TOKEN}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ fromRowId: 0 }),
      });
      assert.equal(recRes.status, 200);
    }
    const sessionsAfterReplay = await prisma.callSession.count();
    const legsAfterReplay = await prisma.callLeg.count();
    assert.equal(sessionsAfterReplay, afterCount, "Re-importing CDRs must not duplicate CallSessions");
    assert.equal(legsAfterReplay, legsBefore, "Re-importing CDRs must not duplicate CallLegs");
    console.log(
      `[PASS] Idempotent CDR/CEL replay produced zero duplicates (sessions=${sessionsAfterReplay}, legs=${legsAfterReplay})`,
    );

    // 6. Restart Asterisk and verify automatic AMI disconnect detection + reconnect + resnapshot recovery!
    console.log("[INFO] Restarting Asterisk container to verify AMI reconnect recovery...");
    execSync("docker compose restart asterisk", { stdio: "ignore" });

    let sawReconnectingOrRecovered = false;
    let recovered = false;
    for (let i = 0; i < 30; i++) {
      await sleep(1000);
      const r = await fetch(`${AGENT_URL}/internal/health`, {
        headers: { Authorization: `Bearer ${AGENT_TOKEN}` },
      });
      const h = (await r.json()) as {
        amiStatus: string;
        stale: boolean;
        endpointCount: number;
        lastSnapshotAt: string | null;
      };
      if (h.amiStatus !== "connected" || h.stale) {
        sawReconnectingOrRecovered = true;
      }
      if (h.amiStatus === "connected" && !h.stale && h.endpointCount >= 2 && i >= 3) {
        recovered = true;
        break;
      }
    }
    assert.equal(recovered, true, "pbx-agent must automatically reconnect and resnapshot after Asterisk restart");
    console.log(
      `[PASS] Asterisk restart recovery verified (disconnectObserved=${sawReconnectingOrRecovered}, reconnected & resnapshotted=true)`,
    );

    // 7. Verify CSV export endpoint works for authorized user
    const csvRes = await fetch(`${WEB_URL}/api/v1/calls?format=csv`, {
      headers: { Cookie: `gta_pbx_session=${cookie}` },
    });
    assert.equal(csvRes.status, 200);
    const csvText = await csvRes.text();
    assert.ok(csvText.startsWith("linked_id,started_at_utc"), "CSV export must return valid header");
    console.log("[PASS] Authorized CSV call history export verified");

    console.log("=== ALL PHASE 3 LIVE INTEGRATION CHECKS PASSED ===");
  } finally {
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
