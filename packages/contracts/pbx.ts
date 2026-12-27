export type EndpointPresenceState =
  | "available"
  | "ringing"
  | "busy"
  | "offline"
  | "unregistered";

export type AmiConnectionState = "connected" | "reconnecting" | "disconnected";

export type CallDirectionValue = "INTERNAL" | "INBOUND" | "OUTBOUND";

export type CallDispositionValue =
  | "ANSWERED"
  | "MISSED"
  | "ABANDONED"
  | "VOICEMAIL"
  | "FAILED"
  | "IN_PROGRESS";

export interface EndpointStatusDto {
  endpoint: string;
  state: EndpointPresenceState;
  deviceState: string;
  contactStatus: string | null;
  contactUri: string | null;
  rttMs: number | null;
  activeChannels: number;
  updatedAt: string;
}

export interface LiveCallLegDto {
  uniqueId: string;
  channel: string;
  state: string;
  callerNum: string;
  connectedNum: string;
  exten: string;
  context: string;
  application: string;
  startedAt: string;
  answeredAt: string | null;
}

export interface LiveCallDto {
  linkedId: string;
  instanceId: string;
  direction: CallDirectionValue;
  state: "dialing" | "ringing" | "up";
  callerNumber: string;
  callerName: string | null;
  calleeNumber: string;
  startedAt: string;
  answeredAt: string | null;
  legs: LiveCallLegDto[];
}

export interface PbxAgentStateSnapshot {
  instanceId: string;
  companyId: string;
  amiStatus: AmiConnectionState;
  stale: boolean;
  lastConnectedAt: string | null;
  lastSnapshotAt: string | null;
  lastEventAt: string | null;
  reconnectAttempts: number;
  lastError: string | null;
  endpoints: EndpointStatusDto[];
  liveCalls: LiveCallDto[];
  checkpoint: {
    lastCdrRowId: string;
    lastProcessedAt: string | null;
    status: string;
  } | null;
}

export type RealtimeEventType =
  | "snapshot.sync"
  | "endpoint.status"
  | "call.started"
  | "call.answered"
  | "call.updated"
  | "call.ended"
  | "config.apply"
  | "health.updated";

export interface RealtimeEventEnvelope<T = unknown> {
  version: 1;
  eventId: string;
  instanceId: string;
  companyId: string;
  type: RealtimeEventType;
  occurredAt: string;
  correlationId: string;
  payload: T;
}

export const METRIC_DEFINITIONS = {
  linkedCalls:
    "Unique customer calls grouped by Asterisk LinkedID (multiple channel legs for one call count once).",
  answered:
    "Linked calls bridged to a human endpoint or explicitly answered feature/application.",
  voicemail:
    "Linked calls that went unanswered/busy at the target endpoint and routed to VoiceMail.",
  missed:
    "Linked calls where the target endpoint did not answer (NO ANSWER, BUSY) without reaching voicemail or answer.",
  abandoned:
    "Linked calls where the caller disconnected while ringing/waiting before answer or voicemail.",
  failed:
    "Linked calls rejected by dialplan policy, invalid destination, or signaling failure.",
} as const;

export interface RawCdrLegInput {
  id: bigint;
  uniqueid: string;
  linkedid: string;
  src: string;
  dst: string;
  clid: string | null;
  dcontext: string | null;
  channel: string;
  dstchannel: string | null;
  lastapp: string | null;
  disposition: string;
  duration: number;
  billsec: number;
  call_start: Date;
  call_answer: Date | null;
  call_end: Date | null;
}

export function normalizeDirection(dcontext: string | null | undefined): CallDirectionValue {
  const ctx = (dcontext ?? "").toLowerCase();
  if (ctx.includes("inbound") || ctx.includes("from-trunk") || ctx.includes("from-pstn")) {
    return "INBOUND";
  }
  if (ctx.includes("outbound") || ctx.includes("to-trunk") || ctx.includes("from-internal-outbound")) {
    return "OUTBOUND";
  }
  return "INTERNAL";
}

/**
 * Classifies an entire linked call (grouped by linkedid across all its CDR legs)
 * into a single canonical business disposition so multi-leg calls are never double-counted.
 */
export function classifyLinkedCall(
  legs: readonly RawCdrLegInput[],
  celEventTypes: readonly string[] = [],
): {
  disposition: CallDispositionValue;
  direction: CallDirectionValue;
  callerNumber: string;
  callerName: string | null;
  calleeNumber: string;
  startedAt: Date;
  answeredAt: Date | null;
  endedAt: Date | null;
  durationSeconds: number;
  billableSeconds: number;
} {
  const sorted = [...legs].sort((a, b) => a.call_start.getTime() - b.call_start.getTime());
  const first = sorted[0];

  const hasBridge = celEventTypes.includes("BRIDGE_ENTER");
  const hasVoicemailApp = sorted.some((l) => (l.lastapp ?? "").toLowerCase() === "voicemail");
  const hasPlaybackBlock = sorted.some(
    (l) => (l.lastapp ?? "").toLowerCase() === "playback" && l.billsec === 0,
  );
  const hasDialAnswered = sorted.some(
    (l) =>
      (l.lastapp ?? "").toLowerCase() === "dial" &&
      l.disposition.toUpperCase() === "ANSWERED",
  );
  const hasAnyAnswered = sorted.some((l) => l.disposition.toUpperCase() === "ANSWERED");
  const hasBusy = sorted.some((l) => l.disposition.toUpperCase() === "BUSY");
  const hasNoAnswer = sorted.some((l) => l.disposition.toUpperCase() === "NO ANSWER");
  const hasFailed = sorted.some((l) => l.disposition.toUpperCase() === "FAILED");
  const isFeatureCode = (first.dst ?? "").startsWith("*");

  let disposition: CallDispositionValue;
  if (hasBridge || hasDialAnswered) {
    disposition = "ANSWERED";
  } else if (hasVoicemailApp || (hasBusy && hasAnyAnswered && !hasBridge)) {
    // Busy/No-Answer leg followed by answered Voicemail leg under the same linkedid
    disposition = "VOICEMAIL";
  } else if (isFeatureCode && hasAnyAnswered) {
    // Direct feature code such as *97 voicemail retrieval or *43 echo test
    disposition = "ANSWERED";
  } else if (hasPlaybackBlock) {
    disposition = "FAILED";
  } else if (hasNoAnswer && !hasBusy) {
    // Caller hung up before timeout or rang out without voicemail
    const maxDur = Math.max(...sorted.map((l) => l.duration));
    disposition = maxDur < 18 ? "ABANDONED" : "MISSED";
  } else if (hasBusy) {
    disposition = "MISSED";
  } else if (hasFailed) {
    disposition = "FAILED";
  } else if (hasAnyAnswered) {
    disposition = "ANSWERED";
  } else {
    disposition = "MISSED";
  }

  const startedAt = sorted[0].call_start;
  const answeredCandidates = sorted
    .map((l) => l.call_answer)
    .filter((d): d is Date => d !== null);
  const answeredAt =
    answeredCandidates.length > 0
      ? new Date(Math.min(...answeredCandidates.map((d) => d.getTime())))
      : null;

  const endedCandidates = sorted
    .map((l) => l.call_end)
    .filter((d): d is Date => d !== null);
  const endedAt =
    endedCandidates.length > 0
      ? new Date(Math.max(...endedCandidates.map((d) => d.getTime())))
      : null;

  const durationSeconds = endedAt
    ? Math.max(0, Math.round((endedAt.getTime() - startedAt.getTime()) / 1000))
    : Math.max(...sorted.map((l) => l.duration), 0);

  const billableSeconds = Math.max(...sorted.map((l) => l.billsec), 0);

  // Extract display name from CallerID like `"Lab User 101" <101>`
  let callerName: string | null = null;
  const clidMatch = (first.clid ?? "").match(/^"([^"]+)"/);
  if (clidMatch) {
    callerName = clidMatch[1].trim() || null;
  }

  return {
    disposition,
    direction: normalizeDirection(first.dcontext),
    callerNumber: first.src || "unknown",
    callerName,
    calleeNumber: first.dst || "unknown",
    startedAt,
    answeredAt,
    endedAt,
    durationSeconds,
    billableSeconds,
  };
}

export function mapDeviceStateToPresence(
  deviceState: string | null | undefined,
  contactStatus: string | null | undefined,
): EndpointPresenceState {
  const ds = (deviceState ?? "").toUpperCase().replace(/\s+/g, "_");
  const cs = (contactStatus ?? "").toLowerCase();

  if (ds === "NOT_INUSE" || ds === "ONLINE") {
    if (cs === "unavail" || cs === "removed" || cs === "nonqualified" || cs === "unreachable") {
      return "unregistered";
    }
    return "available";
  }
  if (ds.includes("RINGING") || ds.includes("RINGINUSE")) {
    return "ringing";
  }
  if (ds === "INUSE" || ds === "BUSY" || ds === "ONHOLD" || ds.includes("IN_USE")) {
    return "busy";
  }
  if (cs === "avail" || cs === "reachable" || cs === "created") {
    return "available";
  }
  if (ds === "UNAVAILABLE" || ds === "UNKNOWN") {
    return cs ? "offline" : "unregistered";
  }
  return "unregistered";
}
