import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { apiError, apiOk } from "@/lib/api-response";
import { hasAnyPermission } from "@/lib/rbac";
import { requireApiAuth } from "@/server/auth";
import { listCallHistory } from "@/server/calls";

function csvEscape(value: string | number | null | undefined): string {
  const str = String(value ?? "");
  if (/[",\r\n]/.test(str)) {
    return `"${str.replaceAll('"', '""')}"`;
  }
  return str;
}

export async function GET(req: NextRequest) {
  const result = await requireApiAuth(req);
  if (!result.ok) {
    return result.response;
  }

  const { auth, requestId } = result;
  if (!hasAnyPermission(auth.role, ["calls:read:all", "calls:read:own"])) {
    return apiError(
      "FORBIDDEN",
      "You do not have permission to view call history.",
      403,
      requestId,
    );
  }

  const limitParam = Number(req.nextUrl.searchParams.get("limit") ?? "25");
  const limit = Number.isFinite(limitParam) ? Math.min(Math.max(Math.trunc(limitParam), 1), 100) : 25;
  const cursor = req.nextUrl.searchParams.get("cursor")?.trim() || undefined;
  const disposition = req.nextUrl.searchParams.get("disposition")?.trim().toUpperCase() || undefined;
  const direction = req.nextUrl.searchParams.get("direction")?.trim().toUpperCase() || undefined;
  const q = req.nextUrl.searchParams.get("q")?.trim().slice(0, 100) || undefined;
  const format = req.nextUrl.searchParams.get("format")?.trim().toLowerCase();

  const data = await listCallHistory({
    companyId: auth.company.id,
    role: auth.role,
    extensionNumber: auth.extensionNumber,
    limit: format === "csv" ? 500 : limit,
    cursor: format === "csv" ? undefined : cursor,
    disposition,
    direction,
    q,
  });

  if (format === "csv") {
    const header = [
      "linked_id",
      "started_at_utc",
      "answered_at_utc",
      "ended_at_utc",
      "direction",
      "disposition",
      "caller_number",
      "caller_name",
      "callee_number",
      "duration_seconds",
      "billable_seconds",
      "leg_count",
    ].join(",");

    const lines = data.items.map((row) =>
      [
        row.linkedId,
        row.startedAt,
        row.answeredAt,
        row.endedAt,
        row.direction,
        row.disposition,
        row.callerNumber,
        row.callerName,
        row.calleeNumber,
        row.durationSeconds,
        row.billableSeconds,
        row.legCount,
      ]
        .map(csvEscape)
        .join(","),
    );

    return new NextResponse([header, ...lines].join("\r\n"), {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="gta-pbx-call-history.csv"',
        "x-request-id": requestId,
        "cache-control": "no-store",
      },
    });
  }

  return apiOk(
    {
      timezone: auth.company.timezone,
      items: data.items,
      nextCursor: data.nextCursor,
    },
    requestId,
  );
}
