import crypto from "node:crypto";
import type { NextRequest } from "next/server";
import { requireApiAuth } from "@/server/auth";
import { filterLiveCallsForRole, getPbxAgentConfig } from "@/server/pbx-client";
import type {
  EndpointStatusDto,
  LiveCallDto,
  PbxAgentStateSnapshot,
  RealtimeEventEnvelope,
} from "@/packages/contracts/pbx";

function filterEnvelopeForUser(
  env: RealtimeEventEnvelope,
  companyId: string,
  role: "ADMIN" | "MANAGER" | "AGENT" | "AUDITOR",
  extensionNumber: string | null,
): RealtimeEventEnvelope | null {
  if (env.companyId !== companyId) {
    return null;
  }

  if (role !== "AGENT") {
    return env;
  }

  if (env.type === "snapshot.sync") {
    const snap = env.payload as PbxAgentStateSnapshot;
    return {
      ...env,
      payload: {
        ...snap,
        endpoints: extensionNumber
          ? snap.endpoints.filter((e) => e.endpoint === extensionNumber)
          : [],
        liveCalls: filterLiveCallsForRole(snap.liveCalls, role, extensionNumber),
      },
    };
  }

  if (env.type === "endpoint.status") {
    const ep = env.payload as EndpointStatusDto;
    if (!extensionNumber || ep.endpoint !== extensionNumber) return null;
    return env;
  }

  if (env.type === "call.started" || env.type === "call.answered" || env.type === "call.updated") {
    const call = env.payload as LiveCallDto;
    const allowed = filterLiveCallsForRole([call], role, extensionNumber);
    return allowed.length > 0 ? env : null;
  }

  return env;
}

export async function GET(req: NextRequest) {
  const authResult = await requireApiAuth(req, "overview:read");
  if (!authResult.ok) {
    return authResult.response;
  }

  const { auth, requestId } = authResult;
  const { url, token, instanceId } = getPbxAgentConfig();
  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const sendEvent = (env: RealtimeEventEnvelope) => {
        try {
          controller.enqueue(
            encoder.encode(
              `id: ${env.eventId}\nevent: ${env.type}\ndata: ${JSON.stringify(env)}\n\n`,
            ),
          );
        } catch {
          // stream already closed
        }
      };

      const abort = new AbortController();
      req.signal.addEventListener("abort", () => abort.abort());

      const heartbeat = setInterval(() => {
        try {
          controller.enqueue(encoder.encode(`: heartbeat ${new Date().toISOString()}\n\n`));
        } catch {
          clearInterval(heartbeat);
        }
      }, 15000);

      try {
        const upstream = await fetch(`${url}/internal/events`, {
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: "text/event-stream",
          },
          cache: "no-store",
          signal: abort.signal,
        });

        if (!upstream.ok || !upstream.body) {
          sendEvent({
            version: 1,
            eventId: crypto.randomUUID(),
            instanceId,
            companyId: auth.company.id,
            type: "health.updated",
            occurredAt: new Date().toISOString(),
            correlationId: requestId,
            payload: {
              amiStatus: "disconnected",
              stale: true,
              agentReachable: false,
              lastError: `PBX agent stream unavailable (HTTP ${upstream.status})`,
            },
          });
          clearInterval(heartbeat);
          controller.close();
          return;
        }

        const reader = upstream.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });

          while (buffer.includes("\n\n")) {
            const rawFrame = buffer.slice(0, buffer.indexOf("\n\n"));
            buffer = buffer.slice(buffer.indexOf("\n\n") + 2);

            if (!rawFrame.trim() || rawFrame.startsWith(":")) {
              continue;
            }

            const dataLine = rawFrame
              .split("\n")
              .find((l) => l.startsWith("data:"));
            if (!dataLine) continue;

            try {
              const parsed = JSON.parse(dataLine.slice(5).trim()) as RealtimeEventEnvelope;
              const filtered = filterEnvelopeForUser(
                parsed,
                auth.company.id,
                auth.role,
                auth.extensionNumber,
              );
              if (filtered) {
                sendEvent(filtered);
              }
            } catch {
              // skip malformed event frame
            }
          }
        }
      } catch (err) {
        if (!abort.signal.aborted) {
          sendEvent({
            version: 1,
            eventId: crypto.randomUUID(),
            instanceId,
            companyId: auth.company.id,
            type: "health.updated",
            occurredAt: new Date().toISOString(),
            correlationId: requestId,
            payload: {
              amiStatus: "disconnected",
              stale: true,
              agentReachable: false,
              lastError: err instanceof Error ? err.message : "PBX agent stream disconnected",
            },
          });
        }
      } finally {
        clearInterval(heartbeat);
        try {
          controller.close();
        } catch {
          // already closed
        }
      }
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
      "x-request-id": requestId,
    },
  });
}
