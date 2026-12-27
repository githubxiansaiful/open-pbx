import "server-only";
import type { Prisma } from "@prisma/client";
import { prisma } from "./db";

const SENSITIVE_KEY_PATTERN = /(password|secret|token|cookie|authorization|apikey|hash|pin)/i;

export function redactMetadata(value: unknown, depth = 0): unknown {
  if (depth > 5 || value === null || value === undefined) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactMetadata(item, depth + 1));
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_PATTERN.test(k)) {
        out[k] = "[REDACTED]";
      } else {
        out[k] = redactMetadata(v, depth + 1);
      }
    }
    return out;
  }
  return value;
}

export interface AuditInput {
  companyId: string;
  actorUserId?: string | null;
  actorEmail?: string | null;
  action: string;
  targetType: string;
  targetId?: string | null;
  result: "SUCCESS" | "FAILURE" | "DENIED";
  correlationId: string;
  ipAddress?: string | null;
  metadata?: Record<string, unknown>;
}

export async function writeAuditLog(input: AuditInput): Promise<void> {
  try {
    await prisma.auditLog.create({
      data: {
        companyId: input.companyId,
        actorUserId: input.actorUserId ?? null,
        actorEmail: input.actorEmail ?? null,
        action: input.action,
        targetType: input.targetType,
        targetId: input.targetId ?? null,
        result: input.result,
        correlationId: input.correlationId,
        ipAddress: input.ipAddress ?? null,
        metadata: input.metadata
          ? (redactMetadata(input.metadata) as Prisma.InputJsonValue)
          : undefined,
      },
    });
  } catch (err) {
    console.error("[audit] Failed to persist audit log entry:", err);
  }
}
