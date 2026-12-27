import type { NextRequest } from "next/server";
import { prisma } from "@/server/db";
import { apiError, apiOk } from "@/lib/api-response";
import { encryptSecret, generateSipSecret } from "@/lib/crypto";
import { getClientIp, isSameOriginRequest, requireApiAuth } from "@/server/auth";
import { writeAuditLog } from "@/server/audit";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const result = await requireApiAuth(req, "pbx:write");
  if (!result.ok) {
    return result.response;
  }

  const { auth, requestId } = result;
  if (!isSameOriginRequest(req)) {
    return apiError("CSRF_ERROR", "Cross-origin mutation blocked.", 403, requestId);
  }

  const { id } = await context.params;
  if (!UUID_RE.test(id)) {
    return apiError("VALIDATION_ERROR", "Invalid extension identifier.", 400, requestId);
  }

  const existing = await prisma.extension.findFirst({
    where: { id, companyId: auth.company.id },
  });
  if (!existing) {
    return apiError("NOT_FOUND", "Extension not found.", 404, requestId);
  }

  const newSecret = generateSipSecret(20);
  const updated = await prisma.extension.update({
    where: { id: existing.id },
    data: {
      sipSecretEncrypted: encryptSecret(newSecret),
      secretVersion: { increment: 1 },
      version: { increment: 1 },
    },
  });

  await writeAuditLog({
    companyId: auth.company.id,
    actorUserId: auth.user.id,
    actorEmail: auth.user.email,
    action: "extensions.rotate_secret",
    targetType: "Extension",
    targetId: updated.id,
    result: "SUCCESS",
    correlationId: requestId,
    ipAddress: getClientIp(req.headers),
    metadata: {
      number: updated.number,
      secretVersion: updated.secretVersion,
    },
  });

  return apiOk(
    {
      id: updated.id,
      number: updated.number,
      secretVersion: updated.secretVersion,
      version: updated.version,
      oneTimeCredentials: {
        sipUsername: updated.sipUsername,
        sipSecret: newSecret,
        sipPort: Number(process.env.ASTERISK_SIP_PORT ?? "5062"),
      },
    },
    requestId,
  );
}
