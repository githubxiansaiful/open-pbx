import type { NextRequest } from "next/server";
import { apiError, apiOk } from "@/lib/api-response";
import { hasAnyPermission } from "@/lib/rbac";
import { requireApiAuth } from "@/server/auth";
import { fetchPbxAgentState } from "@/server/pbx-client";

export async function GET(req: NextRequest) {
  const result = await requireApiAuth(req);
  if (!result.ok) {
    return result.response;
  }

  const { auth, requestId } = result;
  if (!hasAnyPermission(auth.role, ["calls:read:all", "calls:read:own"])) {
    return apiError(
      "FORBIDDEN",
      "You do not have permission to view live calls.",
      403,
      requestId,
    );
  }

  const live = await fetchPbxAgentState(auth.company.id, auth.role, auth.extensionNumber);

  return apiOk(
    {
      fetchedAt: new Date().toISOString(),
      timezone: auth.company.timezone,
      agentReachable: live.reachable,
      ...live.snapshot,
    },
    requestId,
  );
}
