import type { NextRequest } from "next/server";
import { prisma } from "@/server/db";
import { apiError, apiOk } from "@/lib/api-response";
import { createIvrSchema } from "@/lib/validation";
import { getClientIp, isSameOriginRequest, requireApiAuth } from "@/server/auth";
import { writeAuditLog } from "@/server/audit";
import { validateProposedRouteGraph } from "@/server/route-graph";

export async function GET(req: NextRequest) {
  const result = await requireApiAuth(req, "pbx:read");
  if (!result.ok) return result.response;

  const menus = await prisma.ivrMenu.findMany({
    where: { companyId: result.auth.company.id },
    include: {
      greetingAsset: { select: { id: true, name: true, storageKey: true, durationMs: true } },
      options: { orderBy: { digit: "asc" } },
    },
    orderBy: { name: "asc" },
  });

  return apiOk(
    {
      ivrs: menus.map((m) => ({
        id: m.id,
        name: m.name,
        slug: m.slug,
        greetingAssetId: m.greetingAssetId,
        greetingAssetName: m.greetingAsset?.name ?? null,
        builtInPrompt: m.builtInPrompt,
        timeoutSeconds: m.timeoutSeconds,
        maxRetries: m.maxRetries,
        invalidDestType: m.invalidDestType,
        invalidDestValue: m.invalidDestValue,
        timeoutDestType: m.timeoutDestType,
        timeoutDestValue: m.timeoutDestValue,
        enabled: m.enabled,
        version: m.version,
        options: m.options.map((o) => ({
          id: o.id,
          digit: o.digit,
          label: o.label,
          destinationType: o.destinationType,
          destinationValue: o.destinationValue,
        })),
        updatedAt: m.updatedAt.toISOString(),
      })),
    },
    result.requestId,
  );
}

export async function POST(req: NextRequest) {
  const result = await requireApiAuth(req, "pbx:write");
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

  const parsed = createIvrSchema.safeParse(body);
  if (!parsed.success) {
    return apiError("VALIDATION_ERROR", "Invalid IVR menu fields.", 400, requestId, {
      fieldErrors: parsed.error.flatten().fieldErrors,
    });
  }

  const data = parsed.data;
  const dupDigits = new Set<string>();
  for (const opt of data.options) {
    if (dupDigits.has(opt.digit)) {
      return apiError("VALIDATION_ERROR", `Duplicate DTMF digit '${opt.digit}'.`, 400, requestId);
    }
    dupDigits.add(opt.digit);
  }

  const existingSlug = await prisma.ivrMenu.findFirst({
    where: { companyId: auth.company.id, slug: data.slug },
    select: { id: true },
  });
  if (existingSlug) {
    return apiError("CONFLICT", `IVR slug '${data.slug}' already exists.`, 409, requestId);
  }

  const proposed = {
    id: "proposed",
    name: data.name,
    slug: data.slug,
    greetingAssetId: data.greetingAssetId ?? null,
    invalidDestType: data.invalidDestType,
    invalidDestValue: data.invalidDestType === "HANGUP" ? "hangup" : data.invalidDestValue,
    timeoutDestType: data.timeoutDestType,
    timeoutDestValue: data.timeoutDestType === "HANGUP" ? "hangup" : data.timeoutDestValue,
    options: data.options.map((o) => ({
      digit: o.digit,
      destinationType: o.destinationType,
      destinationValue: o.destinationType === "HANGUP" ? "hangup" : o.destinationValue,
    })),
    enabled: data.enabled,
  };

  const graphCheck = await validateProposedRouteGraph(auth.company.id, (g) => ({
    ...g,
    ivrMenus: [...g.ivrMenus, proposed],
  }));
  if (!graphCheck.valid) {
    return apiError("VALIDATION_ERROR", graphCheck.errors[0], 400, requestId, {
      errors: graphCheck.errors,
    });
  }

  const created = await prisma.ivrMenu.create({
    data: {
      companyId: auth.company.id,
      instanceId: (process.env.PBX_INSTANCE_ID ?? "gta-pbx-lab").trim(),
      name: data.name,
      slug: data.slug,
      greetingAssetId: data.greetingAssetId ?? null,
      builtInPrompt: data.builtInPrompt ?? "beep",
      timeoutSeconds: data.timeoutSeconds,
      maxRetries: data.maxRetries,
      invalidDestType: proposed.invalidDestType,
      invalidDestValue: proposed.invalidDestValue,
      timeoutDestType: proposed.timeoutDestType,
      timeoutDestValue: proposed.timeoutDestValue,
      enabled: data.enabled,
      options: {
        create: data.options.map((o) => ({
          digit: o.digit,
          label: o.label,
          destinationType: o.destinationType,
          destinationValue: o.destinationType === "HANGUP" ? "hangup" : o.destinationValue,
        })),
      },
    },
    include: {
      greetingAsset: { select: { name: true } },
      options: { orderBy: { digit: "asc" } },
    },
  });

  await writeAuditLog({
    companyId: auth.company.id,
    actorUserId: auth.user.id,
    actorEmail: auth.user.email,
    action: "ivrs.create",
    targetType: "IvrMenu",
    targetId: created.id,
    result: "SUCCESS",
    correlationId: requestId,
    ipAddress: getClientIp(req.headers),
    metadata: { slug: created.slug, optionCount: created.options.length },
  });

  return apiOk(
    {
      id: created.id,
      name: created.name,
      slug: created.slug,
      greetingAssetId: created.greetingAssetId,
      greetingAssetName: created.greetingAsset?.name ?? null,
      builtInPrompt: created.builtInPrompt,
      timeoutSeconds: created.timeoutSeconds,
      maxRetries: created.maxRetries,
      invalidDestType: created.invalidDestType,
      invalidDestValue: created.invalidDestValue,
      timeoutDestType: created.timeoutDestType,
      timeoutDestValue: created.timeoutDestValue,
      enabled: created.enabled,
      version: created.version,
      options: created.options,
      updatedAt: created.updatedAt.toISOString(),
    },
    requestId,
    201,
  );
}
