import type { NextRequest } from "next/server";
import { prisma } from "@/server/db";
import { apiError, apiOk } from "@/lib/api-response";
import { updateExtensionSchema } from "@/lib/validation";
import { encryptSecret, generateVoicemailPin } from "@/lib/crypto";
import { getClientIp, isSameOriginRequest, requireApiAuth } from "@/server/auth";
import { writeAuditLog } from "@/server/audit";
import { fetchPbxAgentState } from "@/server/pbx-client";
import { findDestinationDependents } from "@/server/route-graph";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function PATCH(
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

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return apiError("VALIDATION_ERROR", "Invalid JSON payload.", 400, requestId);
  }

  const parsed = updateExtensionSchema.safeParse(body);
  if (!parsed.success) {
    return apiError(
      "VALIDATION_ERROR",
      "Invalid extension update fields.",
      400,
      requestId,
      { fieldErrors: parsed.error.flatten().fieldErrors },
    );
  }

  const existing = await prisma.extension.findFirst({
    where: { id, companyId: auth.company.id },
  });
  if (!existing) {
    return apiError("NOT_FOUND", "Extension not found.", 404, requestId);
  }

  const { version, voicemailPin, ...rest } = parsed.data;
  const nextVoicemailEnabled = rest.voicemailEnabled ?? existing.voicemailEnabled;

  let nextPinEncrypted = existing.voicemailPinEncrypted;
  if (voicemailPin && voicemailPin.trim()) {
    nextPinEncrypted = encryptSecret(voicemailPin.trim());
  } else if (nextVoicemailEnabled && !nextPinEncrypted) {
    nextPinEncrypted = encryptSecret(generateVoicemailPin(4));
  }

  const updatedCount = await prisma.extension.updateMany({
    where: { id, companyId: auth.company.id, version },
    data: {
      ...rest,
      voicemailPinEncrypted: nextPinEncrypted,
      version: { increment: 1 },
    },
  });

  if (updatedCount.count === 0) {
    return apiError(
      "CONFLICT",
      "Extension was modified by another administrator. Refresh and try again.",
      409,
      requestId,
    );
  }

  const fresh = await prisma.extension.findUniqueOrThrow({ where: { id } });

  await writeAuditLog({
    companyId: auth.company.id,
    actorUserId: auth.user.id,
    actorEmail: auth.user.email,
    action: "extensions.update",
    targetType: "Extension",
    targetId: fresh.id,
    result: "SUCCESS",
    correlationId: requestId,
    ipAddress: getClientIp(req.headers),
      metadata: {
        number: fresh.number,
        displayName: fresh.displayName,
        voicemailEnabled: fresh.voicemailEnabled,
        webrtcEnabled: fresh.webrtcEnabled,
        outboundPermission: fresh.outboundPermission,
        enabled: fresh.enabled,
        version: fresh.version,
      },
    });

    return apiOk(
      {
        id: fresh.id,
        instanceId: fresh.instanceId,
        number: fresh.number,
        displayName: fresh.displayName,
        callerIdName: fresh.callerIdName,
        callerIdNumber: fresh.callerIdNumber,
        sipUsername: fresh.sipUsername,
        secretVersion: fresh.secretVersion,
        webrtcSecretVersion: fresh.webrtcSecretVersion,
        webrtcEnabled: fresh.webrtcEnabled,
        voicemailEnabled: fresh.voicemailEnabled,
        hasVoicemailPin: Boolean(fresh.voicemailPinEncrypted),
        outboundPermission: fresh.outboundPermission,
        maxContacts: fresh.maxContacts,
        enabled: fresh.enabled,
        version: fresh.version,
        updatedAt: fresh.updatedAt.toISOString(),
      },
      requestId,
    );
}

export async function DELETE(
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

  // Dependency Check 1: referenced by any user Membership.extensionNumber
  const assignedUsers = await prisma.membership.findMany({
    where: {
      companyId: auth.company.id,
      extensionNumber: existing.number,
    },
    include: { user: { select: { email: true } } },
  });

  if (assignedUsers.length > 0) {
    await writeAuditLog({
      companyId: auth.company.id,
      actorUserId: auth.user.id,
      actorEmail: auth.user.email,
      action: "extensions.delete",
      targetType: "Extension",
      targetId: existing.id,
      result: "DENIED",
      correlationId: requestId,
      ipAddress: getClientIp(req.headers),
      metadata: {
        number: existing.number,
        reason: "referenced_by_user_membership",
        assignedCount: assignedUsers.length,
      },
    });
    return apiError(
      "CONFLICT",
      `Cannot delete extension ${existing.number}: it is assigned to ${assignedUsers.map((m) => m.user.email).join(", ")}. Unassign it first.`,
      409,
      requestId,
    );
  }

  // Dependency Check 2: referenced by Inbound Routes, IVRs, Ring Groups, Queues, or Schedules
  const routeRefs = await findDestinationDependents(auth.company.id, "EXTENSION", existing.number);
  if (routeRefs.length > 0) {
    return apiError(
      "CONFLICT",
      `Cannot delete extension ${existing.number}: still referenced by ${routeRefs.join(", ")}.`,
      409,
      requestId,
    );
  }

  // Dependency Check 3: active live calls on Asterisk
  const live = await fetchPbxAgentState(auth.company.id, auth.role, auth.extensionNumber);
  const inActiveCall = live.snapshot.liveCalls.some(
    (c) => c.callerNumber === existing.number || c.calleeNumber === existing.number,
  );
  if (inActiveCall) {
    return apiError(
      "CONFLICT",
      `Cannot delete extension ${existing.number} while it has an active call in progress.`,
      409,
      requestId,
    );
  }

  // Dependency Check 3: keep at least one enabled extension on the instance
  const otherEnabled = await prisma.extension.count({
    where: {
      companyId: auth.company.id,
      id: { not: existing.id },
      enabled: true,
    },
  });
  if (otherEnabled === 0) {
    return apiError(
      "CONFLICT",
      "Cannot delete the last enabled extension on this PBX instance.",
      409,
      requestId,
    );
  }

  await prisma.extension.delete({ where: { id: existing.id } });

  await writeAuditLog({
    companyId: auth.company.id,
    actorUserId: auth.user.id,
    actorEmail: auth.user.email,
    action: "extensions.delete",
    targetType: "Extension",
    targetId: existing.id,
    result: "SUCCESS",
    correlationId: requestId,
    ipAddress: getClientIp(req.headers),
    metadata: { number: existing.number },
  });

  return apiOk({ deleted: true, number: existing.number }, requestId);
}
