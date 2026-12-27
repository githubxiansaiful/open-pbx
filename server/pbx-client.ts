import "server-only";
import type {
  LiveCallDto,
  PbxAgentStateSnapshot,
} from "@/packages/contracts/pbx";
import type { RoleName } from "@/lib/rbac";

export interface PbxAgentHealthDto {
  reachable: boolean;
  latencyMs: number;
  amiStatus: "connected" | "reconnecting" | "disconnected";
  stale: boolean;
  endpointCount: number;
  activeCallCount: number;
  reconnectAttempts: number;
  lastConnectedAt: string | null;
  lastSnapshotAt: string | null;
  lastError: string | null;
  uptimeSeconds: number | null;
  checkpoint: {
    lastCdrRowId: string;
    lastProcessedAt: string | null;
    status: string;
  } | null;
}

export function getPbxAgentConfig() {
  return {
    url: (process.env.PBX_AGENT_URL ?? "http://127.0.0.1:4000").replace(/\/+$/, ""),
    token: (process.env.PBX_AGENT_TOKEN ?? "").trim(),
    instanceId: (process.env.PBX_INSTANCE_ID ?? "gta-pbx-lab").trim(),
  };
}

export function filterLiveCallsForRole(
  calls: readonly LiveCallDto[],
  role: RoleName,
  extensionNumber: string | null,
): LiveCallDto[] {
  if (role !== "AGENT") {
    return [...calls];
  }
  if (!extensionNumber) {
    return [];
  }
  return calls.filter(
    (c) =>
      c.callerNumber === extensionNumber ||
      c.calleeNumber === extensionNumber ||
      c.legs.some((l) => l.callerNum === extensionNumber || l.connectedNum === extensionNumber),
  );
}

export async function fetchPbxAgentHealth(): Promise<PbxAgentHealthDto> {
  const { url, token } = getPbxAgentConfig();
  const start = Date.now();
  try {
    const res = await fetch(`${url}/internal/health`, {
      headers: { Authorization: `Bearer ${token}` },
      cache: "no-store",
      signal: AbortSignal.timeout(2500),
    });
    const latencyMs = Date.now() - start;
    if (!res.ok) {
      return {
        reachable: false,
        latencyMs,
        amiStatus: "disconnected",
        stale: true,
        endpointCount: 0,
        activeCallCount: 0,
        reconnectAttempts: 0,
        lastConnectedAt: null,
        lastSnapshotAt: null,
        lastError: `pbx-agent returned HTTP ${res.status}`,
        uptimeSeconds: null,
        checkpoint: null,
      };
    }

    const body = (await res.json()) as {
      amiStatus?: "connected" | "reconnecting" | "disconnected";
      stale?: boolean;
      endpointCount?: number;
      activeCallCount?: number;
      reconnectAttempts?: number;
      lastConnectedAt?: string | null;
      lastSnapshotAt?: string | null;
      lastError?: string | null;
      uptimeSeconds?: number;
      checkpoint?: PbxAgentHealthDto["checkpoint"];
    };

    return {
      reachable: true,
      latencyMs,
      amiStatus: body.amiStatus ?? "disconnected",
      stale: Boolean(body.stale),
      endpointCount: body.endpointCount ?? 0,
      activeCallCount: body.activeCallCount ?? 0,
      reconnectAttempts: body.reconnectAttempts ?? 0,
      lastConnectedAt: body.lastConnectedAt ?? null,
      lastSnapshotAt: body.lastSnapshotAt ?? null,
      lastError: body.lastError ?? null,
      uptimeSeconds: body.uptimeSeconds ?? null,
      checkpoint: body.checkpoint ?? null,
    };
  } catch (err) {
    return {
      reachable: false,
      latencyMs: Date.now() - start,
      amiStatus: "disconnected",
      stale: true,
      endpointCount: 0,
      activeCallCount: 0,
      reconnectAttempts: 0,
      lastConnectedAt: null,
      lastSnapshotAt: null,
      lastError: err instanceof Error ? err.message : "pbx-agent unreachable",
      uptimeSeconds: null,
      checkpoint: null,
    };
  }
}

export async function fetchPbxAgentState(
  companyId: string,
  role: RoleName,
  extensionNumber: string | null,
): Promise<{ reachable: boolean; snapshot: PbxAgentStateSnapshot }> {
  const { url, token, instanceId } = getPbxAgentConfig();

  const offlineFallback: PbxAgentStateSnapshot = {
    instanceId,
    companyId,
    amiStatus: "disconnected",
    stale: true,
    lastConnectedAt: null,
    lastSnapshotAt: null,
    lastEventAt: null,
    reconnectAttempts: 0,
    lastError: "PBX agent service is unreachable.",
    endpoints: [],
    liveCalls: [],
    checkpoint: null,
  };

  try {
    const res = await fetch(`${url}/internal/state`, {
      headers: { Authorization: `Bearer ${token}` },
      cache: "no-store",
      signal: AbortSignal.timeout(2500),
    });

    if (!res.ok) {
      return {
        reachable: false,
        snapshot: {
          ...offlineFallback,
          lastError: `PBX agent returned HTTP ${res.status}`,
        },
      };
    }

    const body = (await res.json()) as { ok?: boolean; data?: PbxAgentStateSnapshot };
    if (!body.ok || !body.data) {
      return { reachable: false, snapshot: offlineFallback };
    }

    const endpoints =
      role === "AGENT"
        ? extensionNumber
          ? body.data.endpoints.filter((e) => e.endpoint === extensionNumber)
          : []
        : body.data.endpoints;

    return {
      reachable: true,
      snapshot: {
        ...body.data,
        endpoints,
        liveCalls: filterLiveCallsForRole(body.data.liveCalls, role, extensionNumber),
      },
    };
  } catch (err) {
    return {
      reachable: false,
      snapshot: {
        ...offlineFallback,
        lastError: err instanceof Error ? err.message : "PBX agent unreachable",
      },
    };
  }
}

export interface AgentConfigValidationDto {
  valid: boolean;
  errors: string[];
  desiredHash: string | null;
  appliedHash: string | null;
  appliedRevisionNumber: number | null;
  hasPendingChanges: boolean;
  enabledExtensions: string[];
  manifest: Record<string, string>;
  extensionCount: number;
}

export async function callAgentConfigValidate(): Promise<{
  reachable: boolean;
  data: AgentConfigValidationDto | null;
  error?: string;
}> {
  const { url, token } = getPbxAgentConfig();
  try {
    const res = await fetch(`${url}/internal/config/validate`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: "{}",
      cache: "no-store",
      signal: AbortSignal.timeout(5000),
    });
    const body = (await res.json()) as {
      ok?: boolean;
      data?: AgentConfigValidationDto;
      error?: { message?: string };
    };
    if (!res.ok || !body.ok || !body.data) {
      return { reachable: true, data: null, error: body.error?.message ?? `HTTP ${res.status}` };
    }
    return { reachable: true, data: body.data };
  } catch (err) {
    return {
      reachable: false,
      data: null,
      error: err instanceof Error ? err.message : "PBX agent unreachable",
    };
  }
}

export async function callAgentConfigApply(params: {
  actorUserId: string;
  actorEmail: string;
  correlationId: string;
  simulateFailure?: boolean;
}) {
  const { url, token } = getPbxAgentConfig();
  const res = await fetch(`${url}/internal/config/apply`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(params),
    cache: "no-store",
    signal: AbortSignal.timeout(20000),
  });
  const body = (await res.json()) as Record<string, unknown>;
  return { status: res.status, body };
}

export async function callAgentConfigRollback(params: {
  targetRevisionId: string;
  actorUserId: string;
  actorEmail: string;
  correlationId: string;
}) {
  const { url, token } = getPbxAgentConfig();
  const res = await fetch(`${url}/internal/config/rollback`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(params),
    cache: "no-store",
    signal: AbortSignal.timeout(20000),
  });
  const body = (await res.json()) as Record<string, unknown>;
  return { status: res.status, body };
}
