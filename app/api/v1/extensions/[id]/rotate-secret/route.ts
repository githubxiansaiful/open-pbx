import type { NextRequest } from "next/server";
import { prisma } from "@/server/db";
import { apiError, apiOk } from "@/lib/api-response";
import { encryptSecret, generateSipSecret } from "@/lib/crypto";
import { rotateExtensionSecretSchema } from "@/lib/validation";
import { getClientIp, isSameOriginRequest, requireApiAuth } from "@/server/auth";
import { writeAuditLog } from "@/server/audit";
import { callAgentConfigApply } from "@/server/pbx-client";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type CredentialSyncStatus =
  | "APPLIED"
  | "PENDING_APPLY"
  | "APPLY_ROLLED_BACK"
  | "EXTENSION_DISABLED";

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

  let rawBody: unknown = {};
  try {
    const text = await req.text();
    if (text.trim()) {
      rawBody = JSON.parse(text);
    }
  } catch {
    return apiError("VALIDATION_ERROR", "Invalid JSON payload.", 400, requestId);
  }

  const parsed = rotateExtensionSecretSchema.safeParse(rawBody);
  if (!parsed.success) {
    return apiError(
      "VALIDATION_ERROR",
      "Invalid credential rotation options.",
      400,
      requestId,
      { fieldErrors: parsed.error.flatten().fieldErrors },
    );
  }

  const { scope, applyNow } = parsed.data;

  const existing = await prisma.extension.findFirst({
    where: { id, companyId: auth.company.id },
  });
  if (!existing) {
    return apiError("NOT_FOUND", "Extension not found.", 404, requestId);
  }

  if (scope === "webrtc" && !existing.webrtcEnabled) {
    return apiError(
      "VALIDATION_ERROR",
      `WebRTC is disabled on extension ${existing.number}. Enable WebRTC before rotating its WebRTC credential.`,
      400,
      requestId,
    );
  }

  const newSecret = generateSipSecret(20);
  const updated = await prisma.extension.update({
    where: { id: existing.id },
    data:
      scope === "webrtc"
        ? {
            webrtcSecretEncrypted: encryptSecret(newSecret),
            webrtcSecretVersion: { increment: 1 },
            version: { increment: 1 },
          }
        : {
            sipSecretEncrypted: encryptSecret(newSecret),
            secretVersion: { increment: 1 },
            version: { increment: 1 },
          },
  });

  let syncStatus: CredentialSyncStatus = "PENDING_APPLY";
  let appliedToAsterisk = false;
  let appliedRevisionNumber: number | null = null;
  let verifiedAuths: string[] = [];
  let applyError: string | null = null;

  if (!updated.enabled) {
    syncStatus = "EXTENSION_DISABLED";
    applyError =
      "Extension is currently disabled. Enable it and apply configuration to activate this credential in Asterisk.";
  } else if (applyNow) {
    try {
      const outcome = await callAgentConfigApply({
        actorUserId: auth.user.id,
        actorEmail: auth.user.email,
        correlationId: requestId,
      });

      const outcomeData = (outcome.body.data ?? {}) as {
        rolledBack?: boolean;
        revision?: { revisionNumber?: number };
        verifiedAuths?: string[];
      };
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
          triggeredBy: "extensions.rotate_secret",
          extensionNumber: updated.number,
          scope,
          httpStatus: outcome.status,
          rolledBack: Boolean(outcomeData.rolledBack),
          revisionNumber: outcomeData.revision?.revisionNumber ?? null,
        },
      });

      if (succeeded) {
        appliedToAsterisk = true;
        syncStatus = "APPLIED";
        appliedRevisionNumber = outcomeData.revision?.revisionNumber ?? null;
        verifiedAuths = Array.isArray(outcomeData.verifiedAuths) ? outcomeData.verifiedAuths : [];
      } else {
        const errObj = outcome.body.error as { message?: string } | undefined;
        syncStatus = outcomeData.rolledBack || outcome.status === 422 ? "APPLY_ROLLED_BACK" : "PENDING_APPLY";
        applyError =
          errObj?.message ??
          "Credential saved in database, but Asterisk apply failed and was rolled back.";
      }
    } catch (err) {
      syncStatus = "PENDING_APPLY";
      applyError =
        err instanceof Error
          ? `Credential saved in database, but PBX agent could not apply to Asterisk: ${err.message}`
          : "Credential saved in database, but PBX agent is unreachable. Click Apply to Asterisk once the agent is online.";
    }
  }

  const credentialRevision =
    scope === "webrtc" ? updated.webrtcSecretVersion : updated.secretVersion;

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
      scope,
      credentialRevision,
      syncStatus,
      appliedToAsterisk,
      appliedRevisionNumber,
    },
  });

  const targetUsername =
    scope === "webrtc" ? `${updated.sipUsername}-webrtc` : updated.sipUsername;

  return apiOk(
    {
      id: updated.id,
      number: updated.number,
      scope,
      secretVersion: updated.secretVersion,
      webrtcSecretVersion: updated.webrtcSecretVersion,
      version: updated.version,
      syncStatus,
      appliedToAsterisk,
      appliedRevisionNumber,
      verifiedAuths,
      applyError,
      oneTimeCredentials: {
        scope,
        sipUsername: targetUsername,
        sipSecret: newSecret,
        sipPort: Number(process.env.ASTERISK_SIP_PORT ?? "5062"),
      },
    },
    requestId,
  );
}
