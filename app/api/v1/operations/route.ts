import type { NextRequest } from "next/server";
import { prisma } from "@/server/db";
import { apiError, apiOk } from "@/lib/api-response";
import { updateOpsPolicySchema } from "@/lib/validation";
import { getClientIp, isSameOriginRequest, requireApiAuth } from "@/server/auth";
import { writeAuditLog } from "@/server/audit";
import { syncAndLoadOperationsSnapshot } from "@/server/operations";

export async function GET(req: NextRequest) {
  const result = await requireApiAuth(req, "ops:read");
  if (!result.ok) return result.response;

  const snapshot = await syncAndLoadOperationsSnapshot(result.auth.company.id);
  return apiOk(snapshot, result.requestId);
}

export async function PATCH(req: NextRequest) {
  const result = await requireApiAuth(req, "ops:write");
  if (!result.ok) return result.response;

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

  const parsed = updateOpsPolicySchema.safeParse(body);
  if (!parsed.success) {
    return apiError("VALIDATION_ERROR", "Invalid operational guardrail values.", 400, requestId, {
      fieldErrors: parsed.error.flatten().fieldErrors,
    });
  }

  const { version, ...updates } = parsed.data;
  const count = await prisma.company.updateMany({
    where: { id: auth.company.id, version },
    data: { ...updates, version: { increment: 1 } },
  });

  if (count.count === 0) {
    return apiError(
      "CONFLICT",
      "Operational policy was modified concurrently. Refresh and retry.",
      409,
      requestId,
    );
  }

  const fresh = await prisma.company.findUniqueOrThrow({
    where: { id: auth.company.id },
    select: {
      storageQuotaMb: true,
      maxConcurrentOutbound: true,
      maxOutboundPerHour: true,
      blockInternationalDefault: true,
      version: true,
    },
  });

  await writeAuditLog({
    companyId: auth.company.id,
    actorUserId: auth.user.id,
    actorEmail: auth.user.email,
    action: "ops.policy.update",
    targetType: "Company",
    targetId: auth.company.id,
    result: "SUCCESS",
    correlationId: requestId,
    ipAddress: getClientIp(req.headers),
    metadata: fresh,
  });

  return apiOk(fresh, requestId);
}
