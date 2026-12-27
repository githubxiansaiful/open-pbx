import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { prisma } from "@/server/db";
import { apiOk } from "@/lib/api-response";
import { hasPermission } from "@/lib/rbac";
import { buildCallReport, serializeCallReportCsv } from "@/lib/reporting-engine";
import { getClientIp, requireApiAuth } from "@/server/auth";
import { writeAuditLog } from "@/server/audit";

export async function GET(req: NextRequest) {
  const result = await requireApiAuth(req, "reports:read");
  if (!result.ok) return result.response;

  const { auth, requestId } = result;
  const canReadAll = hasPermission(auth.role, "calls:read:all");

  const sp = req.nextUrl.searchParams;
  const fromParam = sp.get("from")?.trim() || null;
  const toParam = sp.get("to")?.trim() || null;
  const daysParam = Number(sp.get("days") ?? "30");
  const clampedDays = Number.isFinite(daysParam) && daysParam >= 1 && daysParam <= 365 ? daysParam : 30;
  const directionParam = sp.get("direction")?.trim().toUpperCase() || null;
  const extensionParam = sp.get("extension")?.trim() || null;
  const format = sp.get("format")?.trim().toLowerCase() || "json";

  const fromDate = fromParam ? new Date(fromParam) : new Date(Date.now() - clampedDays * 86_400_000);
  const toDate = toParam ? new Date(toParam) : new Date();
  const validFrom = Number.isNaN(fromDate.getTime())
    ? new Date(Date.now() - clampedDays * 86_400_000)
    : fromDate;
  const validTo = Number.isNaN(toDate.getTime()) ? new Date() : toDate;

  const allowedDir =
    directionParam === "INTERNAL" || directionParam === "INBOUND" || directionParam === "OUTBOUND"
      ? directionParam
      : undefined;

  const scopedExt = !canReadAll
    ? auth.extensionNumber
    : extensionParam && /^[1-9]\d{2,5}$/.test(extensionParam)
      ? extensionParam
      : null;

  const sessions =
    !canReadAll && !auth.extensionNumber
      ? []
      : await prisma.callSession.findMany({
          where: {
            companyId: auth.company.id,
            startedAt: { gte: validFrom, lte: validTo },
            ...(allowedDir ? { direction: allowedDir } : {}),
            ...(scopedExt
              ? {
                  OR: [{ callerNumber: scopedExt }, { calleeNumber: scopedExt }],
                }
              : {}),
          },
          orderBy: { startedAt: "desc" },
          take: 5000,
        });

  if (format === "csv") {
    await writeAuditLog({
      companyId: auth.company.id,
      actorUserId: auth.user.id,
      actorEmail: auth.user.email,
      action: "reports.calls.export",
      targetType: "CallReport",
      result: "SUCCESS",
      correlationId: requestId,
      ipAddress: getClientIp(req.headers),
      metadata: {
        rowCount: sessions.length,
        from: validFrom.toISOString(),
        to: validTo.toISOString(),
        direction: allowedDir ?? "ALL",
      },
    });

    const csv = serializeCallReportCsv(sessions);
    return new NextResponse(csv, {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="gta-pbx-call-report-${validTo.toISOString().slice(0, 10)}.csv"`,
        "Cache-Control": "private, no-store",
        "X-Request-Id": requestId,
      },
    });
  }

  const summary = buildCallReport(sessions, auth.company.timezone);

  return apiOk(
    {
      timezone: auth.company.timezone,
      from: validFrom.toISOString(),
      to: validTo.toISOString(),
      direction: allowedDir ?? "ALL",
      extension: scopedExt,
      summary,
      recentSessions: sessions.slice(0, 50).map((s) => ({
        id: s.id,
        linkedId: s.linkedId,
        direction: s.direction,
        disposition: s.disposition,
        callerNumber: s.callerNumber,
        calleeNumber: s.calleeNumber,
        startedAt: s.startedAt.toISOString(),
        durationSeconds: s.durationSeconds,
        billableSeconds: s.billableSeconds,
        legCount: s.legCount,
      })),
    },
    requestId,
  );
}
