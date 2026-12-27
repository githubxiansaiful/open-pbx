import type { NextRequest } from "next/server";
import { prisma } from "@/server/db";
import { apiError, apiOk } from "@/lib/api-response";
import { updateIvrSchema } from "@/lib/validation";
import { getClientIp, isSameOriginRequest, requireApiAuth } from "@/server/auth";
import { writeAuditLog } from "@/server/audit";
import { findDestinationDependents, validateProposedRouteGraph } from "@/server/route-graph";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const result = await requireApiAuth(req, "pbx:write");
  if (!result.ok) return result.response;

  const { auth, requestId } = result;
  if (!isSameOriginRequest(req)) {
    return apiError("CSRF_ERROR", "Cross-origin mutation blocked.", 403, requestId);
  }

  const { id } = await context.params;
  if (!UUID_RE.test(id)) {
    return apiError("VALIDATION_ERROR", "Invalid IVR identifier.", 400, requestId);
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return apiError("VALIDATION_ERROR", "Invalid JSON payload.", 400, requestId);
  }

  const parsed = updateIvrSchema.safeParse(body);
  if (!parsed.success) {
    return apiError("VALIDATION_ERROR", "Invalid IVR update fields.", 400, requestId, {
      fieldErrors: parsed.error.flatten().fieldErrors,
    });
  }

  const existing = await prisma.ivrMenu.findFirst({
    where: { id, companyId: auth.company.id },
    include: { options: true },
  });
  if (!existing) {
    return apiError("NOT_FOUND", "IVR menu not found.", 404, requestId);
  }
  if (existing.version !== parsed.data.version) {
    return apiError("CONFLICT", "IVR menu was modified concurrently. Refresh and retry.", 409, requestId);
  }

  const data = parsed.data;
  const nextOptions = data.options ?? existing.options;
  const dupDigits = new Set<string>();
  for (const o of nextOptions) {
    if (dupDigits.has(o.digit)) {
      return apiError("VALIDATION_ERROR", `Duplicate DTMF digit '${o.digit}'.`, 400, requestId);
    }
    dupDigits.add(o.digit);
  }

  const nextInvalidType = data.invalidDestType ?? existing.invalidDestType;
  const nextInvalidVal =
    nextInvalidType === "HANGUP" ? "hangup" : data.invalidDestValue ?? existing.invalidDestValue;
  const nextTimeoutType = data.timeoutDestType ?? existing.timeoutDestType;
  const nextTimeoutVal =
    nextTimeoutType === "HANGUP" ? "hangup" : data.timeoutDestValue ?? existing.timeoutDestValue;

  const graphCheck = await validateProposedRouteGraph(auth.company.id, (g) => ({
    ...g,
    ivrMenus: g.ivrMenus.map((m) =>
      m.id === id
        ? {
            id,
            name: data.name ?? existing.name,
            slug: existing.slug,
            greetingAssetId:
              data.greetingAssetId !== undefined ? data.greetingAssetId : existing.greetingAssetId,
            invalidDestType: nextInvalidType,
            invalidDestValue: nextInvalidVal,
            timeoutDestType: nextTimeoutType,
            timeoutDestValue: nextTimeoutVal,
            options: nextOptions.map((o) => ({
              digit: o.digit,
              destinationType: o.destinationType,
              destinationValue: o.destinationType === "HANGUP" ? "hangup" : o.destinationValue,
            })),
            enabled: data.enabled ?? existing.enabled,
          }
        : m,
    ),
  }));

  if (!graphCheck.valid) {
    return apiError("VALIDATION_ERROR", graphCheck.errors[0], 400, requestId, {
      errors: graphCheck.errors,
    });
  }

  const updated = await prisma.$transaction(async (tx) => {
    if (data.options !== undefined) {
      await tx.ivrOption.deleteMany({ where: { ivrMenuId: id } });
      if (data.options.length > 0) {
        await tx.ivrOption.createMany({
          data: data.options.map((o) => ({
            ivrMenuId: id,
            digit: o.digit,
            label: o.label,
            destinationType: o.destinationType,
            destinationValue: o.destinationType === "HANGUP" ? "hangup" : o.destinationValue,
          })),
        });
      }
    }

    return tx.ivrMenu.update({
      where: { id },
      data: {
        name: data.name ?? existing.name,
        greetingAssetId:
          data.greetingAssetId !== undefined ? data.greetingAssetId : existing.greetingAssetId,
        builtInPrompt:
          data.builtInPrompt !== undefined ? data.builtInPrompt : existing.builtInPrompt,
        timeoutSeconds: data.timeoutSeconds ?? existing.timeoutSeconds,
        maxRetries: data.maxRetries ?? existing.maxRetries,
        invalidDestType: nextInvalidType,
        invalidDestValue: nextInvalidVal,
        timeoutDestType: nextTimeoutType,
        timeoutDestValue: nextTimeoutVal,
        enabled: data.enabled ?? existing.enabled,
        version: { increment: 1 },
      },
      include: {
        greetingAsset: { select: { name: true } },
        options: { orderBy: { digit: "asc" } },
      },
    });
  });

  await writeAuditLog({
    companyId: auth.company.id,
    actorUserId: auth.user.id,
    actorEmail: auth.user.email,
    action: "ivrs.update",
    targetType: "IvrMenu",
    targetId: updated.id,
    result: "SUCCESS",
    correlationId: requestId,
    ipAddress: getClientIp(req.headers),
    metadata: { slug: updated.slug, version: updated.version, optionCount: updated.options.length },
  });

  return apiOk(
    {
      id: updated.id,
      name: updated.name,
      slug: updated.slug,
      greetingAssetId: updated.greetingAssetId,
      greetingAssetName: updated.greetingAsset?.name ?? null,
      builtInPrompt: updated.builtInPrompt,
      timeoutSeconds: updated.timeoutSeconds,
      maxRetries: updated.maxRetries,
      invalidDestType: updated.invalidDestType,
      invalidDestValue: updated.invalidDestValue,
      timeoutDestType: updated.timeoutDestType,
      timeoutDestValue: updated.timeoutDestValue,
      enabled: updated.enabled,
      version: updated.version,
      options: updated.options,
      updatedAt: updated.updatedAt.toISOString(),
    },
    requestId,
  );
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const result = await requireApiAuth(req, "pbx:write");
  if (!result.ok) return result.response;

  const { auth, requestId } = result;
  if (!isSameOriginRequest(req)) {
    return apiError("CSRF_ERROR", "Cross-origin mutation blocked.", 403, requestId);
  }

  const { id } = await context.params;
  if (!UUID_RE.test(id)) {
    return apiError("VALIDATION_ERROR", "Invalid IVR identifier.", 400, requestId);
  }

  const existing = await prisma.ivrMenu.findFirst({
    where: { id, companyId: auth.company.id },
  });
  if (!existing) {
    return apiError("NOT_FOUND", "IVR menu not found.", 404, requestId);
  }

  const refs = await findDestinationDependents(auth.company.id, "IVR", existing.slug);
  if (refs.length > 0) {
    return apiError(
      "CONFLICT",
      `Cannot delete IVR '${existing.name}': still referenced by ${refs.join(", ")}.`,
      409,
      requestId,
    );
  }

  await prisma.ivrMenu.delete({ where: { id } });

  await writeAuditLog({
    companyId: auth.company.id,
    actorUserId: auth.user.id,
    actorEmail: auth.user.email,
    action: "ivrs.delete",
    targetType: "IvrMenu",
    targetId: existing.id,
    result: "SUCCESS",
    correlationId: requestId,
    ipAddress: getClientIp(req.headers),
    metadata: { slug: existing.slug },
  });

  return apiOk({ deleted: true, slug: existing.slug }, requestId);
}
