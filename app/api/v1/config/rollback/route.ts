import type { NextRequest } from "next/server";
import { apiError, apiOk } from "@/lib/api-response";
import { rollbackConfigSchema } from "@/lib/validation";
import { getClientIp, isSameOriginRequest, requireApiAuth } from "@/server/auth";
import { writeAuditLog } from "@/server/audit";
import { callAgentConfigRollback } from "@/server/pbx-client";

export async function POST(req: NextRequest) {
  const result = await requireApiAuth(req, "pbx:write");
  if (!result.ok) {
    return result.response;
  }

  const { auth, requestId } = result;
  if (!isSameOriginRequest(req)) {
    return apiError("CSRF_ERROR", "Cross-origin mutation blocked.", 403, requestId);
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return apiError("VALIDATION_ERROR", "Invalid JSON payload.", 400, requestId);
  }

  const parsed = rollbackConfigSchema.safeParse(body);
  if (!parsed.success) {
    return apiError(
      "VALIDATION_ERROR",
      "A valid targetRevisionId UUID is required.",
      400,
      requestId,
    );
  }

  try {
    const outcome = await callAgentConfigRollback({
      targetRevisionId: parsed.data.targetRevisionId,
      actorUserId: auth.user.id,
      actorEmail: auth.user.email,
      correlationId: requestId,
    });

    const succeeded = outcome.status >= 200 && outcome.status < 300 && outcome.body.ok === true;
    await writeAuditLog({
      companyId: auth.company.id,
      actorUserId: auth.user.id,
      actorEmail: auth.user.email,
      action: "config.rollback",
      targetType: "ConfigRevision",
      targetId: parsed.data.targetRevisionId,
      result: succeeded ? "SUCCESS" : "FAILURE",
      correlationId: requestId,
      ipAddress: getClientIp(req.headers),
    });

    if (!succeeded) {
      const errObj = outcome.body.error as { message?: string } | undefined;
      return apiError(
        outcome.status === 404 ? "NOT_FOUND" : outcome.status === 409 ? "CONFLICT" : "INTERNAL_ERROR",
        errObj?.message ?? "Rollback failed.",
        outcome.status,
        requestId,
      );
    }

    return apiOk(outcome.body.data, requestId);
  } catch (err) {
    return apiError(
      "INTERNAL_ERROR",
      err instanceof Error ? err.message : "PBX agent unreachable during rollback.",
      503,
      requestId,
    );
  }
}
