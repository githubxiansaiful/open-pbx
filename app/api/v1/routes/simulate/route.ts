import type { NextRequest } from "next/server";
import { prisma } from "@/server/db";
import { apiError, apiOk } from "@/lib/api-response";
import { simulateRouteSchema } from "@/lib/validation";
import { evaluateOutboundRoute } from "@/lib/routing-engine";
import { requireApiAuth } from "@/server/auth";

export async function POST(req: NextRequest) {
  const result = await requireApiAuth(req, "pbx:read");
  if (!result.ok) return result.response;

  const { auth, requestId } = result;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return apiError("VALIDATION_ERROR", "Invalid JSON payload.", 400, requestId);
  }

  const parsed = simulateRouteSchema.safeParse(body);
  if (!parsed.success) {
    return apiError(
      "VALIDATION_ERROR",
      "Provide a valid extensionNumber and numeric dialedNumber.",
      400,
      requestId,
    );
  }

  const [ext, routes] = await Promise.all([
    prisma.extension.findFirst({
      where: { companyId: auth.company.id, number: parsed.data.extensionNumber },
    }),
    prisma.outboundRoute.findMany({
      where: { companyId: auth.company.id },
      include: {
        primaryTrunk: { select: { slug: true, enabled: true } },
        secondaryTrunk: { select: { slug: true, enabled: true } },
      },
      orderBy: [{ priority: "asc" }, { name: "asc" }],
    }),
  ]);

  if (!ext) {
    return apiError(
      "NOT_FOUND",
      `Extension ${parsed.data.extensionNumber} not found.`,
      404,
      requestId,
    );
  }

  const evaluation = evaluateOutboundRoute(
    ext.outboundPermission,
    parsed.data.dialedNumber,
    routes.map((r) => ({
      id: r.id,
      name: r.name,
      priority: r.priority,
      pattern: r.pattern,
      stripDigits: r.stripDigits,
      prependDigits: r.prependDigits,
      requiredPermission: r.requiredPermission,
      callerIdOverride: r.callerIdOverride,
      primaryTrunkSlug: r.primaryTrunk.slug,
      primaryTrunkEnabled: r.primaryTrunk.enabled,
      secondaryTrunkSlug: r.secondaryTrunk?.slug ?? null,
      secondaryTrunkEnabled: r.secondaryTrunk?.enabled ?? false,
      enabled: r.enabled,
    })),
  );

  return apiOk(
    {
      extensionNumber: ext.number,
      extensionPermission: ext.outboundPermission,
      dialedNumber: parsed.data.dialedNumber,
      ...evaluation,
    },
    requestId,
  );
}
