import type { NextRequest } from "next/server";
import { apiOk } from "@/lib/api-response";
import { hasPermission } from "@/lib/rbac";
import { requireApiAuth } from "@/server/auth";
import { collectSystemHealth } from "@/server/health";

export async function GET(req: NextRequest) {
  const result = await requireApiAuth(req, "health:read:basic");
  if (!result.ok) {
    return result.response;
  }

  const includeDetails = hasPermission(result.auth.role, "health:read");
  const record = req.nextUrl.searchParams.get("record") === "true" && includeDetails;

  const report = await collectSystemHealth({
    companyId: result.auth.company.id,
    timezone: result.auth.company.timezone,
    includeDetails,
    persistSnapshot: record,
  });

  return apiOk(report, result.requestId);
}
