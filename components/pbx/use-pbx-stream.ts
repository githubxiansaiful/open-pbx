"use client";

import { useEffect, useRef, useState } from "react";
import type {
  AmiConnectionState,
  EndpointStatusDto,
  LiveCallDto,
  PbxAgentStateSnapshot,
  RealtimeEventEnvelope,
} from "@/packages/contracts/pbx";

export interface LivePbxViewState {
  streamConnected: boolean;
  agentReachable: boolean;
  amiStatus: AmiConnectionState;
  stale: boolean;
  lastSyncAt: string | null;
  lastError: string | null;
  endpoints: EndpointStatusDto[];
  liveCalls: LiveCallDto[];
}

export function usePbxStream(
  initial: LivePbxViewState,
  opts: { onCallEnded?: () => void } = {},
): LivePbxViewState {
  const [state, setState] = useState<LivePbxViewState>(initial);
  const onCallEndedRef = useRef(opts.onCallEnded);
  useEffect(() => {
    onCallEndedRef.current = opts.onCallEnded;
  }, [opts.onCallEnded]);

  useEffect(() => {
    let closed = false;
    let source: EventSource | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let attempt = 0;

    const connect = () => {
      if (closed) return;
      source = new EventSource("/api/v1/events/stream");

      source.onopen = () => {
        attempt = 0;
        setState((prev) => ({ ...prev, streamConnected: true }));
      };

      const handleSnapshot = (ev: MessageEvent) => {
        try {
          const env = JSON.parse(ev.data) as RealtimeEventEnvelope<PbxAgentStateSnapshot>;
          const snap = env.payload;
          setState({
            streamConnected: true,
            agentReachable: true,
            amiStatus: snap.amiStatus,
            stale: snap.stale,
            lastSyncAt: env.occurredAt,
            lastError: snap.lastError,
            endpoints: [...snap.endpoints].sort((a, b) =>
              a.endpoint.localeCompare(b.endpoint, undefined, { numeric: true }),
            ),
            liveCalls: snap.liveCalls,
          });
        } catch {
          // ignore malformed payload
        }
      };

      const handleEndpoint = (ev: MessageEvent) => {
        try {
          const env = JSON.parse(ev.data) as RealtimeEventEnvelope<EndpointStatusDto>;
          const ep = env.payload;
          setState((prev) => {
            const next = prev.endpoints.filter((e) => e.endpoint !== ep.endpoint);
            next.push(ep);
            next.sort((a, b) => a.endpoint.localeCompare(b.endpoint, undefined, { numeric: true }));
            return { ...prev, endpoints: next, lastSyncAt: env.occurredAt };
          });
        } catch {
          // ignore
        }
      };

      const handleCallUpsert = (ev: MessageEvent) => {
        try {
          const env = JSON.parse(ev.data) as RealtimeEventEnvelope<LiveCallDto>;
          const call = env.payload;
          setState((prev) => {
            const next = prev.liveCalls.filter((c) => c.linkedId !== call.linkedId);
            next.unshift(call);
            return { ...prev, liveCalls: next, lastSyncAt: env.occurredAt };
          });
        } catch {
          // ignore
        }
      };

      const handleCallEnded = (ev: MessageEvent) => {
        try {
          const env = JSON.parse(ev.data) as RealtimeEventEnvelope<{ linkedId: string }>;
          const endedId = env.payload.linkedId;
          setState((prev) => ({
            ...prev,
            liveCalls: prev.liveCalls.filter((c) => c.linkedId !== endedId),
            lastSyncAt: env.occurredAt,
          }));
          if (onCallEndedRef.current) {
            setTimeout(() => onCallEndedRef.current?.(), 1000);
          }
        } catch {
          // ignore
        }
      };

      const handleHealth = (ev: MessageEvent) => {
        try {
          const env = JSON.parse(ev.data) as RealtimeEventEnvelope<{
            amiStatus?: AmiConnectionState;
            stale?: boolean;
            agentReachable?: boolean;
            lastError?: string | null;
          }>;
          const p = env.payload;
          setState((prev) => ({
            ...prev,
            agentReachable: p.agentReachable ?? prev.agentReachable,
            amiStatus: p.amiStatus ?? prev.amiStatus,
            stale: p.stale ?? prev.stale,
            lastError: p.lastError ?? null,
            lastSyncAt: env.occurredAt,
          }));
        } catch {
          // ignore
        }
      };

      source.addEventListener("snapshot.sync", handleSnapshot);
      source.addEventListener("endpoint.status", handleEndpoint);
      source.addEventListener("call.started", handleCallUpsert);
      source.addEventListener("call.answered", handleCallUpsert);
      source.addEventListener("call.updated", handleCallUpsert);
      source.addEventListener("call.ended", handleCallEnded);
      source.addEventListener("health.updated", handleHealth);

      source.onerror = () => {
        source?.close();
        source = null;
        if (closed) return;
        setState((prev) => ({
          ...prev,
          streamConnected: false,
          stale: true,
        }));
        const delay = Math.min(15000, 1500 * Math.pow(2, attempt));
        attempt++;
        reconnectTimer = setTimeout(connect, delay);
      };
    };

    connect();

    return () => {
      closed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      source?.close();
    };
  }, []);

  return state;
}
