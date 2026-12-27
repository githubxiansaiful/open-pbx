import type { NextRequest } from "next/server";
import { prisma } from "@/server/db";
import { apiError, apiOk } from "@/lib/api-response";
import { createBackupSchema } from "@/lib/validation";
import { getClientIp, isSameOriginRequest, requireApiAuth } from "@/server/auth";
import { createEncryptedBackup } from "@/server/operations";

export async function GET(req: NextRequest) {
  const result = await requireApiAuth(req, "ops:read");
  if (!result.ok) return result.response;

  const backups = await prisma.backupRecord.findMany({
    where: { companyId: result.auth.company.id },
    orderBy: { createdAt: "desc" },
    take: 30,
  });

  return apiOk(
    {
      backups: backups.map((b) => ({
        id: b.id,
        backupKey: b.backupKey,
        status: b.status,
        encrypted: b.encrypted,
        sizeBytes: Number(b.sizeBytes),
        sha256: b.sha256,
        includedScopes: b.includedScopes,
        restoreVerified: b.restoreVerified,
        actorEmail: b.actorEmail,
        notes: b.notes,
        createdAt: b.createdAt.toISOString(),
      })),
    },
    result.requestId,
  );
}

export async function POST(req: NextRequest) {
  const result = await requireApiAuth(req, "ops:write");
  if (!result.ok) return result.response;

  const { auth, requestId } = result;
  if (!isSameOriginRequest(req)) {
    return apiError("CSRF_ERROR", "Cross-origin mutation blocked.", 403, requestId);
  }

  let notes: string | undefined;
  try {
    const raw = await req.json();
    const parsed = createBackupSchema.safeParse(raw);
    if (parsed.success) notes = parsed.data.notes;
  } catch {
    // empty body allowed
  }

  try {
    const created = await createEncryptedBackup({
      companyId: auth.company.id,
      actorUserId: auth.user.id,
      actorEmail: auth.user.email,
      correlationId: requestId,
      ipAddress: getClientIp(req.headers),
      notes,
    });
    return apiOk(created, requestId, 201);
  } catch (err) {
    return apiError(
      "INTERNAL_ERROR",
      err instanceof Error ? err.message : "Failed to create encrypted backup.",
      500,
      requestId,
    );
  }
}
