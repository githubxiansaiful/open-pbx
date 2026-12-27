import crypto from "node:crypto";
import { NextResponse } from "next/server";

export type ApiErrorCode =
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "VALIDATION_ERROR"
  | "PAYLOAD_TOO_LARGE"
  | "UNSUPPORTED_MEDIA_TYPE"
  | "NOT_FOUND"
  | "CONFLICT"
  | "RATE_LIMITED"
  | "CSRF_ERROR"
  | "INTERNAL_ERROR";

export function makeRequestId(headers?: Headers): string {
  const incoming = headers?.get("x-request-id")?.trim();
  if (incoming && incoming.length <= 64 && /^[a-zA-Z0-9._-]+$/.test(incoming)) {
    return incoming;
  }
  return crypto.randomUUID();
}

export function apiOk<T>(data: T, requestId: string, status = 200) {
  return NextResponse.json(
    {
      ok: true,
      requestId,
      data,
    },
    {
      status,
      headers: {
        "x-request-id": requestId,
        "cache-control": "no-store",
      },
    },
  );
}

export function apiError(
  code: ApiErrorCode,
  message: string,
  status: number,
  requestId: string,
  details?: Record<string, unknown>,
  extraHeaders?: Record<string, string>,
) {
  return NextResponse.json(
    {
      ok: false,
      requestId,
      error: {
        code,
        message,
        ...(details ? { details } : {}),
      },
    },
    {
      status,
      headers: {
        "x-request-id": requestId,
        "cache-control": "no-store",
        ...extraHeaders,
      },
    },
  );
}
