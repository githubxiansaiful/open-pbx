import type { NextRequest } from "next/server";
import { apiOk } from "@/lib/api-response";
import { requireApiAuth } from "@/server/auth";
import { getOverviewCallMetrics } from "@/server/calls";
import { fetchPbxAgentState } from "@/server/pbx-client";
import { METRIC_DEFINITIONS } from "@/packages/contracts/pbx";

export async function GET(req: NextRequest) {
  const result = await requireApiAuth(req, "overview:read");
  if (!result.ok) {
    return result.response;
  }

  const { auth, requestId } = result;
  const [live, metrics] = await Promise.all([
    fetchPbxAgentState(auth.company.id, auth.role, auth.extensionNumber),
    getOverviewCallMetrics({
      companyId: auth.company.id,
      role: auth.role,
      extensionNumber: auth.extensionNumber,
    }),
  ]);

  const registeredEndpoints = live.snapshot.endpoints.filter(
    (e) => e.state !== "unregistered" && e.state !== "offline",
  ).length;

  return apiOk(
    {
      generatedAt: new Date().toISOString(),
      timezone: auth.company.timezone,
      agentReachable: live.reachable,
      amiStatus: live.snapshot.amiStatus,
      stale: live.snapshot.stale,
      lastSnapshotAt: live.snapshot.lastSnapshotAt,
      activeCallsCount: live.snapshot.liveCalls.length,
      registeredEndpointsCount: registeredEndpoints,
      totalEndpointsCount: live.snapshot.endpoints.length,
      endpoints: live.snapshot.endpoints,
      liveCalls: live.snapshot.liveCalls,
      metrics,
      metricDefinitions: METRIC_DEFINITIONS,
    },
    requestId,
  );
}
