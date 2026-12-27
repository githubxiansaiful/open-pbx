import crypto from "node:crypto";
import net from "node:net";
import {
  mapDeviceStateToPresence,
  normalizeDirection,
  type AmiConnectionState,
  type EndpointStatusDto,
  type LiveCallDto,
  type LiveCallLegDto,
  type PbxAgentStateSnapshot,
  type RealtimeEventEnvelope,
  type RealtimeEventType,
} from "../../packages/contracts/pbx.ts";

type AmiMessage = Record<string, string>;

type EventListener = (event: RealtimeEventEnvelope) => void;

const BACKOFF_MS = [1000, 2000, 4000, 8000, 15000] as const;
const MAX_DEDUPE_KEYS = 2000;
const HEARTBEAT_INTERVAL_MS = 10000;
const HEARTBEAT_TIMEOUT_MS = 25000;

function parseAmiBlock(block: string): AmiMessage {
  const msg: AmiMessage = {};
  for (const line of block.split("\r\n")) {
    const idx = line.indexOf(":");
    if (idx === -1) continue;
    const key = line.slice(0, idx).trim();
    const val = line.slice(idx + 1).trim();
    if (!(key in msg)) {
      msg[key] = val;
    }
  }
  return msg;
}

function extractEndpointFromDevice(device: string | undefined): string | null {
  if (!device) return null;
  const match = device.match(/^PJSIP\/([^/-]+)/i);
  return match ? match[1] : null;
}

function normalizeChannelState(stateDesc: string | undefined, stateNum: string | undefined): string {
  if (stateDesc) return stateDesc;
  switch (stateNum) {
    case "4":
      return "Ring";
    case "5":
      return "Ringing";
    case "6":
      return "Up";
    default:
      return "Down";
  }
}

export class PersistentAmiAdapter {
  private readonly host: string;
  private readonly port: number;
  private readonly username: string;
  private readonly secret: string;
  private readonly instanceId: string;
  private readonly companyId: string;
  private readonly onCallEnded?: () => void;

  private socket: net.Socket | null = null;
  private buffer = "";
  private bannerSeen = false;
  private stopped = false;

  private amiStatus: AmiConnectionState = "disconnected";
  private lastConnectedAt: string | null = null;
  private lastSnapshotAt: string | null = null;
  private lastEventAt: string | null = null;
  private lastPongAt = 0;
  private reconnectAttempts = 0;
  private lastError: string | null = null;

  private reconnectTimer: NodeJS.Timeout | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;

  private readonly endpoints = new Map<string, EndpointStatusDto>();
  private readonly channels = new Map<string, LiveCallLegDto & { linkedId: string; callerName: string | null }>();
  private readonly listeners = new Set<EventListener>();
  private readonly dedupeKeys: string[] = [];
  private readonly dedupeSet = new Set<string>();
  private actionSeq = 1;

  // Track snapshot accumulation cleanly
  private pendingEndpoints = new Map<string, EndpointStatusDto>();
  private pendingChannels = new Map<string, LiveCallLegDto & { linkedId: string; callerName: string | null }>();
  private snapshotEndpointActionId: string | null = null;
  private snapshotContactActionId: string | null = null;
  private snapshotChannelActionId: string | null = null;

  constructor(opts: {
    host: string;
    port: number;
    username: string;
    secret: string;
    instanceId: string;
    companyId: string;
    onCallEnded?: () => void;
  }) {
    this.host = opts.host;
    this.port = opts.port;
    this.username = opts.username;
    this.secret = opts.secret;
    this.instanceId = opts.instanceId;
    this.companyId = opts.companyId;
    this.onCallEnded = opts.onCallEnded;
  }

  start(): void {
    this.stopped = false;
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.socket) {
      try {
        this.socket.write("Action: Logoff\r\n\r\n");
      } catch {
        // ignore
      }
      this.socket.destroy();
      this.socket = null;
    }
    this.amiStatus = "disconnected";
  }

  subscribe(listener: EventListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  isStale(): boolean {
    if (this.amiStatus !== "connected") return true;
    if (this.lastPongAt === 0) return false;
    return Date.now() - this.lastPongAt > HEARTBEAT_TIMEOUT_MS;
  }

  requestResnapshot(): void {
    if (this.amiStatus === "connected") {
      this.requestFullSnapshot();
    }
  }

  broadcastConfigEvent(payload: Record<string, unknown>, correlationId: string): void {
    this.emit("config.apply", payload, correlationId);
  }

  getSnapshot(checkpoint: PbxAgentStateSnapshot["checkpoint"]): PbxAgentStateSnapshot {
    return {
      instanceId: this.instanceId,
      companyId: this.companyId,
      amiStatus: this.amiStatus,
      stale: this.isStale(),
      lastConnectedAt: this.lastConnectedAt,
      lastSnapshotAt: this.lastSnapshotAt,
      lastEventAt: this.lastEventAt,
      reconnectAttempts: this.reconnectAttempts,
      lastError: this.lastError,
      endpoints: Array.from(this.endpoints.values()).sort((a, b) =>
        a.endpoint.localeCompare(b.endpoint, undefined, { numeric: true }),
      ),
      liveCalls: this.buildLiveCalls(),
      checkpoint,
    };
  }

  private emit<T>(type: RealtimeEventType, payload: T, correlationId?: string): void {
    const envelope: RealtimeEventEnvelope<T> = {
      version: 1,
      eventId: crypto.randomUUID(),
      instanceId: this.instanceId,
      companyId: this.companyId,
      type,
      occurredAt: new Date().toISOString(),
      correlationId: correlationId ?? crypto.randomUUID(),
      payload,
    };
    for (const listener of this.listeners) {
      try {
        listener(envelope);
      } catch {
        // isolate subscriber errors
      }
    }
  }

  private isDuplicateEvent(msg: AmiMessage): boolean {
    const event = msg.Event;
    if (!event) return false;
    const fingerprint = [
      event,
      msg.Timestamp ?? "",
      msg.Uniqueid ?? "",
      msg.Linkedid ?? "",
      msg.Channel ?? "",
      msg.ChannelState ?? "",
      msg.Device ?? "",
      msg.State ?? "",
      msg.URI ?? "",
      msg.ContactStatus ?? "",
      msg.Cause ?? "",
    ].join("|");

    if (this.dedupeSet.has(fingerprint)) {
      return true;
    }
    this.dedupeSet.add(fingerprint);
    this.dedupeKeys.push(fingerprint);
    if (this.dedupeKeys.length > MAX_DEDUPE_KEYS) {
      const oldest = this.dedupeKeys.shift();
      if (oldest) this.dedupeSet.delete(oldest);
    }
    return false;
  }

  private sendAction(fields: Record<string, string>): string {
    const actionId = `gtapbx-${this.actionSeq++}`;
    if (!this.socket || this.socket.destroyed) return actionId;
    const lines = Object.entries({ ...fields, ActionID: actionId }).map(
      ([k, v]) => `${k}: ${v}`,
    );
    this.socket.write(`${lines.join("\r\n")}\r\n\r\n`);
    return actionId;
  }

  private connect(): void {
    if (this.stopped) return;
    if (this.socket) {
      this.socket.destroy();
      this.socket = null;
    }

    this.buffer = "";
    this.bannerSeen = false;
    const socket = net.createConnection({ host: this.host, port: this.port });
    this.socket = socket;

    socket.on("data", (chunk) => {
      this.buffer += chunk.toString("utf8");

      if (!this.bannerSeen && this.buffer.includes("\r\n")) {
        const firstLine = this.buffer.slice(0, this.buffer.indexOf("\r\n")).trim();
        this.buffer = this.buffer.slice(this.buffer.indexOf("\r\n") + 2);
        this.bannerSeen = true;
        if (!firstLine.startsWith("Asterisk Call Manager/")) {
          this.lastError = `Unexpected AMI banner: ${firstLine}`;
          socket.destroy();
          return;
        }
        this.sendAction({
          Action: "Login",
          Username: this.username,
          Secret: this.secret,
          Events: "on",
        });
      }

      while (this.buffer.includes("\r\n\r\n")) {
        const rawBlock = this.buffer.slice(0, this.buffer.indexOf("\r\n\r\n"));
        this.buffer = this.buffer.slice(this.buffer.indexOf("\r\n\r\n") + 4);
        if (!rawBlock.trim()) continue;
        this.handleMessage(parseAmiBlock(rawBlock));
      }
    });

    socket.on("error", (err) => {
      this.lastError = err.message;
    });

    socket.on("close", () => {
      this.stopHeartbeat();
      if (this.stopped) return;
      const wasConnected = this.amiStatus === "connected";
      this.amiStatus = "reconnecting";
      if (wasConnected || this.reconnectAttempts === 0) {
        this.emit("health.updated", {
          amiStatus: this.amiStatus,
          stale: true,
          lastError: this.lastError ?? "AMI TCP connection closed",
        });
      }
      this.scheduleReconnect();
    });
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer) return;
    const idx = Math.min(this.reconnectAttempts, BACKOFF_MS.length - 1);
    const delayMs = BACKOFF_MS[idx];
    this.reconnectAttempts++;
    console.warn(`[pbx-agent/ami] Reconnecting in ${delayMs}ms (attempt ${this.reconnectAttempts})...`);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delayMs);
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.lastPongAt = Date.now();
    this.heartbeatTimer = setInterval(() => {
      if (Date.now() - this.lastPongAt > HEARTBEAT_TIMEOUT_MS) {
        this.lastError = "AMI Ping heartbeat timed out";
        this.socket?.destroy();
        return;
      }
      this.sendAction({ Action: "Ping" });
    }, HEARTBEAT_INTERVAL_MS);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private requestFullSnapshot(): void {
    this.pendingEndpoints = new Map();
    this.pendingChannels = new Map();
    this.snapshotEndpointActionId = this.sendAction({ Action: "PJSIPShowEndpoints" });
    this.snapshotContactActionId = this.sendAction({ Action: "PJSIPShowContacts" });
    this.snapshotChannelActionId = this.sendAction({ Action: "CoreShowChannels" });
  }

  private handleMessage(msg: AmiMessage): void {
    // Response handling (Login, Ping)
    if (msg.Response) {
      if (msg.Message === "Authentication accepted") {
        this.amiStatus = "connected";
        this.lastConnectedAt = new Date().toISOString();
        this.reconnectAttempts = 0;
        this.lastError = null;
        this.startHeartbeat();
        console.log(`[pbx-agent/ami] Connected & authenticated to ${this.host}:${this.port}`);
        this.requestFullSnapshot();
        this.emit("health.updated", {
          amiStatus: "connected",
          stale: false,
          lastConnectedAt: this.lastConnectedAt,
        });
        return;
      }

      if (msg.Response === "Error" && msg.Message?.toLowerCase().includes("authentication")) {
        this.lastError = msg.Message;
        this.amiStatus = "disconnected";
        this.socket?.destroy();
        return;
      }

      if (msg.Ping === "Pong") {
        this.lastPongAt = Date.now();
        return;
      }
      return;
    }

    const event = msg.Event;
    if (!event) return;
    this.lastEventAt = new Date().toISOString();

    // Snapshot list events (correlated by ActionID)
    if (event === "EndpointList" && msg.ActionID === this.snapshotEndpointActionId) {
      const name = msg.ObjectName;
      if (name) {
        const deviceState = msg.DeviceState ?? "Unavailable";
        const activeChannels = Number(msg.ActiveChannels ?? "0") || 0;
        const existing = this.pendingEndpoints.get(name);
        this.pendingEndpoints.set(name, {
          endpoint: name,
          deviceState,
          contactStatus: existing?.contactStatus ?? null,
          contactUri: existing?.contactUri ?? null,
          rttMs: existing?.rttMs ?? null,
          activeChannels,
          state: mapDeviceStateToPresence(deviceState, existing?.contactStatus ?? null),
          updatedAt: new Date().toISOString(),
        });
      }
      return;
    }

    if (event === "EndpointListComplete" && msg.ActionID === this.snapshotEndpointActionId) {
      this.endpoints.clear();
      for (const [k, v] of this.pendingEndpoints.entries()) {
        this.endpoints.set(k, v);
      }
      this.lastSnapshotAt = new Date().toISOString();
      this.emit("snapshot.sync", {
        amiStatus: this.amiStatus,
        stale: false,
        endpoints: Array.from(this.endpoints.values()),
        liveCalls: this.buildLiveCalls(),
      });
      return;
    }

    if (event === "ContactList" && msg.ActionID === this.snapshotContactActionId) {
      const name = msg.Endpoint ?? msg.AOR;
      if (name) {
        const targetMap = this.endpoints.has(name) ? this.endpoints : this.pendingEndpoints;
        const prev = targetMap.get(name);
        const contactStatus = msg.Status ?? null;
        const rttRaw = Number(msg.RoundtripUsec ?? "NaN");
        const rttMs = Number.isFinite(rttRaw) ? Math.round((rttRaw / 1000) * 10) / 10 : null;
        const deviceState = prev?.deviceState ?? (contactStatus === "Reachable" ? "Not in use" : "Unavailable");
        const updated: EndpointStatusDto = {
          endpoint: name,
          deviceState,
          contactStatus,
          contactUri: msg.Uri ?? null,
          rttMs,
          activeChannels: prev?.activeChannels ?? 0,
          state: mapDeviceStateToPresence(deviceState, contactStatus),
          updatedAt: new Date().toISOString(),
        };
        this.endpoints.set(name, updated);
        this.pendingEndpoints.set(name, updated);
      }
      return;
    }

    if (event === "ContactListComplete" && msg.ActionID === this.snapshotContactActionId) {
      this.lastSnapshotAt = new Date().toISOString();
      this.emit("snapshot.sync", {
        amiStatus: this.amiStatus,
        stale: false,
        endpoints: Array.from(this.endpoints.values()),
        liveCalls: this.buildLiveCalls(),
      });
      return;
    }

    if (event === "CoreShowChannel" && msg.ActionID === this.snapshotChannelActionId) {
      const uniqueId = msg.Uniqueid;
      const linkedId = msg.Linkedid || uniqueId;
      if (uniqueId && linkedId) {
        this.pendingChannels.set(uniqueId, {
          uniqueId,
          linkedId,
          channel: msg.Channel ?? "unknown",
          state: normalizeChannelState(msg.ChannelStateDesc, msg.ChannelState),
          callerNum: msg.CallerIDNum ?? "",
          callerName: msg.CallerIDName || null,
          connectedNum: msg.ConnectedLineNum ?? "",
          exten: msg.Exten ?? "",
          context: msg.Context ?? "",
          application: msg.Application ?? "",
          startedAt: new Date().toISOString(),
          answeredAt: msg.ChannelState === "6" ? new Date().toISOString() : null,
        });
      }
      return;
    }

    if (event === "CoreShowChannelsComplete" && msg.ActionID === this.snapshotChannelActionId) {
      this.channels.clear();
      for (const [k, v] of this.pendingChannels.entries()) {
        this.channels.set(k, v);
      }
      this.lastSnapshotAt = new Date().toISOString();
      this.emit("snapshot.sync", {
        amiStatus: this.amiStatus,
        stale: false,
        endpoints: Array.from(this.endpoints.values()),
        liveCalls: this.buildLiveCalls(),
      });
      return;
    }

    // Deduplicate live streaming events
    if (this.isDuplicateEvent(msg)) {
      return;
    }

    // Live endpoint & contact events
    if (event === "ContactStatus") {
      const name = msg.EndpointName ?? msg.AOR;
      if (name) {
        const prev = this.endpoints.get(name);
        const contactStatus = msg.ContactStatus ?? null;
        const rttRaw = Number(msg.RoundtripUsec ?? "NaN");
        const rttMs = Number.isFinite(rttRaw) ? Math.round((rttRaw / 1000) * 10) / 10 : prev?.rttMs ?? null;
        const deviceState =
          contactStatus === "Reachable" || contactStatus === "Created"
            ? "NOT_INUSE"
            : contactStatus === "Removed" || contactStatus === "Unreachable"
              ? "UNAVAILABLE"
              : prev?.deviceState ?? "UNAVAILABLE";
        const updated: EndpointStatusDto = {
          endpoint: name,
          deviceState,
          contactStatus,
          contactUri: contactStatus === "Removed" ? null : msg.URI ?? prev?.contactUri ?? null,
          rttMs: contactStatus === "Removed" ? null : rttMs,
          activeChannels: prev?.activeChannels ?? 0,
          state: mapDeviceStateToPresence(deviceState, contactStatus),
          updatedAt: new Date().toISOString(),
        };
        this.endpoints.set(name, updated);
        this.emit("endpoint.status", updated);
      }
      return;
    }

    if (event === "DeviceStateChange") {
      const name = extractEndpointFromDevice(msg.Device);
      if (name) {
        const prev = this.endpoints.get(name);
        const deviceState = msg.State ?? "UNKNOWN";
        const updated: EndpointStatusDto = {
          endpoint: name,
          deviceState,
          contactStatus: prev?.contactStatus ?? null,
          contactUri: prev?.contactUri ?? null,
          rttMs: prev?.rttMs ?? null,
          activeChannels: prev?.activeChannels ?? 0,
          state: mapDeviceStateToPresence(deviceState, prev?.contactStatus ?? null),
          updatedAt: new Date().toISOString(),
        };
        this.endpoints.set(name, updated);
        this.emit("endpoint.status", updated);
      }
      return;
    }

    // Live channel / call lifecycle events
    if (event === "Newchannel") {
      const uniqueId = msg.Uniqueid;
      const linkedId = msg.Linkedid || uniqueId;
      if (!uniqueId || !linkedId) return;

      const hadCall = this.hasLinkedCall(linkedId);
      const nowIso = new Date().toISOString();
      this.channels.set(uniqueId, {
        uniqueId,
        linkedId,
        channel: msg.Channel ?? "unknown",
        state: normalizeChannelState(msg.ChannelStateDesc, msg.ChannelState),
        callerNum: msg.CallerIDNum ?? "",
        callerName: msg.CallerIDName || null,
        connectedNum: msg.ConnectedLineNum ?? "",
        exten: msg.Exten ?? "",
        context: msg.Context ?? "",
        application: "",
        startedAt: nowIso,
        answeredAt: msg.ChannelState === "6" ? nowIso : null,
      });

      const call = this.findLinkedCall(linkedId);
      if (call) {
        this.emit(hadCall ? "call.updated" : "call.started", call, linkedId);
      }
      return;
    }

    if (event === "Newstate" || event === "DialBegin" || event === "BridgeEnter") {
      const uniqueId = msg.Uniqueid ?? msg.DestUniqueid;
      if (!uniqueId) return;
      const existing = this.channels.get(uniqueId);
      if (!existing) return;

      const nextState =
        event === "BridgeEnter"
          ? "Up"
          : normalizeChannelState(msg.ChannelStateDesc, msg.ChannelState);
      const becameUp = existing.state !== "Up" && nextState === "Up";
      existing.state = nextState;
      if (becameUp && !existing.answeredAt) {
        existing.answeredAt = new Date().toISOString();
      }
      if (msg.ConnectedLineNum) existing.connectedNum = msg.ConnectedLineNum;
      if (msg.DialString) existing.application = `Dial(${msg.DialString})`;

      const call = this.findLinkedCall(existing.linkedId);
      if (call) {
        this.emit(becameUp ? "call.answered" : "call.updated", call, existing.linkedId);
      }
      return;
    }

    if (event === "Hangup") {
      const uniqueId = msg.Uniqueid;
      if (!uniqueId) return;
      const existing = this.channels.get(uniqueId);
      const linkedId = existing?.linkedId ?? msg.Linkedid ?? uniqueId;
      this.channels.delete(uniqueId);

      const remaining = this.findLinkedCall(linkedId);
      if (remaining) {
        this.emit("call.updated", remaining, linkedId);
      } else {
        this.emit(
          "call.ended",
          {
            linkedId,
            cause: msg.Cause ?? "",
            causeTxt: msg["Cause-txt"] ?? "",
            endedAt: new Date().toISOString(),
          },
          linkedId,
        );
        // Trigger near-immediate CDR/CEL reconciliation after linked call ends
        if (this.onCallEnded) {
          setTimeout(() => this.onCallEnded?.(), 650);
        }
      }
      return;
    }

    if (event === "FullyBooted") {
      this.requestFullSnapshot();
    }
  }

  private hasLinkedCall(linkedId: string): boolean {
    for (const ch of this.channels.values()) {
      if (ch.linkedId === linkedId) return true;
    }
    return false;
  }

  private findLinkedCall(linkedId: string): LiveCallDto | null {
    return this.buildLiveCalls().find((c) => c.linkedId === linkedId) ?? null;
  }

  private buildLiveCalls(): LiveCallDto[] {
    const grouped = new Map<string, Array<LiveCallLegDto & { linkedId: string; callerName: string | null }>>();
    for (const ch of this.channels.values()) {
      const list = grouped.get(ch.linkedId) ?? [];
      list.push(ch);
      grouped.set(ch.linkedId, list);
    }

    const calls: LiveCallDto[] = [];
    for (const [linkedId, legs] of grouped.entries()) {
      legs.sort((a, b) => a.startedAt.localeCompare(b.startedAt));
      const primary = legs[0];
      const anyUp = legs.some((l) => l.state === "Up");
      const anyRinging = legs.some((l) => l.state === "Ringing" || l.state === "Ring");
      const answeredAt = legs.find((l) => l.answeredAt)?.answeredAt ?? null;

      calls.push({
        linkedId,
        instanceId: this.instanceId,
        direction: normalizeDirection(primary.context),
        state: anyUp ? "up" : anyRinging ? "ringing" : "dialing",
        callerNumber: primary.callerNum || "unknown",
        callerName: primary.callerName,
        calleeNumber: primary.exten || primary.connectedNum || "unknown",
        startedAt: primary.startedAt,
        answeredAt,
        legs: legs.map((l) => ({
          uniqueId: l.uniqueId,
          channel: l.channel,
          state: l.state,
          callerNum: l.callerNum,
          connectedNum: l.connectedNum,
          exten: l.exten,
          context: l.context,
          application: l.application,
          startedAt: l.startedAt,
          answeredAt: l.answeredAt,
        })),
      });
    }

    return calls.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  }
}
