import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { formatPrometheusMetrics } from "@/lib/ops-engine";
import { requireApiAuth } from "@/server/auth";
import { syncAndLoadOperationsSnapshot } from "@/server/operations";

export async function GET(req: NextRequest) {
  const result = await requireApiAuth(req, "ops:read");
  if (!result.ok) return result.response;

  const snapshot = await syncAndLoadOperationsSnapshot(result.auth.company.id);
  const body = formatPrometheusMetrics(snapshot.metrics);

  return new NextResponse(body, {
    status: 200,
    headers: {
      "Content-Type": "text/plain; version=0.0.4; charset=utf-8",
      "Cache-Control": "private, no-store",
      "X-Request-Id": result.requestId,
    },
  });
}
