import type { NextRequest } from "next/server";
import { apiError, apiOk } from "@/lib/api-response";
import { getClientIp, isSameOriginRequest, requireApiAuth } from "@/server/auth";
import { writeAuditLog } from "@/server/audit";
import { callAgentConfigApply } from "@/server/pbx-client";

export async function POST(req: NextRequest) {
  const result = await requireApiAuth(req, "pbx:write");
  if (!result.ok) {
    return result.response;
  }

  const { auth, requestId } = result;
  if (!isSameOriginRequest(req)) {
    return apiError("CSRF_ERROR", "Cross-origin mutation blocked.", 403, requestId);
  }

  let simulateFailure = false;
  try {
    const body = (await req.json()) as { simulateFailure?: boolean };
    // Never allow failure simulation in production
    simulateFailure = process.env.NODE_ENV !== "production" && Boolean(body?.simulateFailure);
  } catch {
    // empty body is fine
  }

  try {
    const outcome = await callAgentConfigApply({
      actorUserId: auth.user.id,
      actorEmail: auth.user.email,
      correlationId: requestId,
      simulateFailure,
    });

    const succeeded = outcome.status >= 200 && outcome.status < 300 && outcome.body.ok === true;
    await writeAuditLog({
      companyId: auth.company.id,
      actorUserId: auth.user.id,
      actorEmail: auth.user.email,
      action: "config.apply",
      targetType: "ConfigRevision",
      result: succeeded ? "SUCCESS" : "FAILURE",
      correlationId: requestId,
      ipAddress: getClientIp(req.headers),
      metadata: {
        httpStatus: outcome.status,
        rolledBack: Boolean((outcome.body.data as Record<string, unknown> | undefined)?.rolledBack),
      },
    });

    if (!succeeded) {
      const errObj = outcome.body.error as { message?: string; details?: Record<string, unknown> } | undefined;
      return apiError(
        outcome.status === 409 ? "CONFLICT" : outcome.status === 400 ? "VALIDATION_ERROR" : "INTERNAL_ERROR",
        errObj?.message ?? "Configuration apply failed.",
        outcome.status,
        requestId,
        { ...(errObj?.details ?? {}), result: outcome.body.data },
      );
    }

    return apiOk(outcome.body.data, requestId);
  } catch (err) {
    return apiError(
      "INTERNAL_ERROR",
      err instanceof Error ? err.message : "PBX agent unreachable during config apply.",
      503,
      requestId,
    );
  }
}
