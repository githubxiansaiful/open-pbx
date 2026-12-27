import type { NextRequest } from "next/server";
import { apiOk } from "@/lib/api-response";
import { requireApiAuth } from "@/server/auth";

export async function GET(req: NextRequest) {
  const result = await requireApiAuth(req);
  if (!result.ok) {
    return result.response;
  }
  return apiOk(result.auth, result.requestId);
}
