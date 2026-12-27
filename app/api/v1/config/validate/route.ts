import type { NextRequest } from "next/server";
import { apiError, apiOk } from "@/lib/api-response";
import { isSameOriginRequest, requireApiAuth } from "@/server/auth";
import { callAgentConfigValidate } from "@/server/pbx-client";

export async function POST(req: NextRequest) {
  const result = await requireApiAuth(req, "pbx:write");
  if (!result.ok) {
    return result.response;
  }

  if (!isSameOriginRequest(req)) {
    return apiError("CSRF_ERROR", "Cross-origin request blocked.", 403, result.requestId);
  }

  const validation = await callAgentConfigValidate();
  if (!validation.reachable || !validation.data) {
    return apiError(
      "INTERNAL_ERROR",
      validation.error ?? "PBX agent is unreachable for config validation.",
      503,
      result.requestId,
    );
  }

  return apiOk(validation.data, result.requestId);
}
