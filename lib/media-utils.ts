import crypto from "node:crypto";

export interface ParsedVoicemailTxt {
  mailbox: string;
  callerIdRaw: string | null;
  callerNumber: string;
  callerName: string | null;
  origTimeEpoch: number;
  asteriskMsgId: string;
  durationSeconds: number;
}

export interface ParsedHttpByteRange {
  start: number;
  end: number;
  chunkLength: number;
}

export interface ParsedRecordingFileName {
  recordedAt: Date;
  callerNumber: string;
  calleeNumber: string;
  linkedId: string | null;
}

export function generateOpaqueMediaId(prefix: "vm" | "rec"): string {
  return `${prefix}_${crypto.randomBytes(12).toString("hex")}`;
}

/**
 * Parses Asterisk app_voicemail msgXXXX.txt INI file safely.
 */
export function parseAsteriskVoicemailTxt(
  rawText: string,
  fallbackMailbox: string,
  fallbackMsgNum: string,
): ParsedVoicemailTxt {
  const fields: Record<string, string> = {};
  for (const line of rawText.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith(";") || trimmed.startsWith("[")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    fields[trimmed.slice(0, eq).trim().toLowerCase()] = trimmed.slice(eq + 1).trim();
  }

  const mailbox = fields["origmailbox"] || fallbackMailbox;
  const callerIdRaw = fields["callerid"] || null;
  let callerName: string | null = null;
  let callerNumber = "unknown";

  if (callerIdRaw) {
    const angle = callerIdRaw.match(/^(?:"([^"]*)")?\s*<([^>]+)>/);
    if (angle) {
      callerName = angle[1]?.trim() || null;
      callerNumber = angle[2]?.trim() || "unknown";
    } else {
      callerNumber = callerIdRaw.replace(/"/g, "").trim() || "unknown";
    }
  }

  const parsedEpoch = Number(fields["origtime"] ?? "0");
  const origTimeEpoch =
    Number.isFinite(parsedEpoch) && parsedEpoch > 0
      ? parsedEpoch
      : Math.floor(Date.now() / 1000);

  const parsedDur = Number(fields["duration"] ?? "0");
  const durationSeconds = Number.isFinite(parsedDur) && parsedDur >= 0 ? Math.round(parsedDur) : 0;

  const asteriskMsgId = fields["msg_id"] || `${origTimeEpoch}-${fallbackMsgNum}`;

  return {
    mailbox,
    callerIdRaw,
    callerNumber,
    callerName,
    origTimeEpoch,
    asteriskMsgId,
    durationSeconds,
  };
}

/**
 * Parses deterministic GTA PBX MixMonitor filename:
 * rec-20261228T023000Z-101-102-gta-pbx-lab-1798398801.0.wav
 */
export function parseRecordingFileName(
  fileName: string,
  fallbackDate: Date,
): ParsedRecordingFileName {
  const m = fileName.match(
    /^rec-(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z-([^-]*)-([^-]*)-(.+)\.wav$/i,
  );
  if (!m) {
    return {
      recordedAt: fallbackDate,
      callerNumber: "unknown",
      calleeNumber: "unknown",
      linkedId: null,
    };
  }
  const iso = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z`;
  const parsedDate = new Date(iso);
  return {
    recordedAt: Number.isNaN(parsedDate.getTime()) ? fallbackDate : parsedDate,
    callerNumber: m[7] || "unknown",
    calleeNumber: m[8] || "unknown",
    linkedId: m[9] || null,
  };
}

/**
 * Reads exact duration in seconds from a PCM WAV header (returns 0 if invalid).
 */
export function readWavDurationSeconds(buf: Buffer): number {
  if (buf.length < 44) return 0;
  if (buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WAVE") {
    return 0;
  }
  let offset = 12;
  let byteRate = 0;
  let dataSize = 0;
  while (offset + 8 <= buf.length) {
    const id = buf.toString("ascii", offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    const bodyStart = offset + 8;
    if (bodyStart + size > buf.length) break;
    if (id === "fmt " && size >= 16) {
      byteRate = buf.readUInt32LE(bodyStart + 8);
    } else if (id === "data") {
      dataSize = size;
      break;
    }
    offset = bodyStart + size + (size % 2);
  }
  if (byteRate <= 0 || dataSize <= 0) return 0;
  return Math.max(1, Math.round(dataSize / byteRate));
}

/**
 * Strict RFC 9110 single-byte-range parser.
 * Returns:
 *  - `null` if no Range header was sent (serve full 200 OK)
 *  - `"UNSATISFIABLE"` if Range header is malformed or out of bounds (serve 416)
 *  - `{ start, end, chunkLength }` for valid `206 Partial Content`
 */
export function parseHttpRangeHeader(
  rangeHeader: string | null,
  totalBytes: number,
): ParsedHttpByteRange | "UNSATISFIABLE" | null {
  if (!rangeHeader) return null;
  if (totalBytes <= 0) return "UNSATISFIABLE";

  const trimmed = rangeHeader.trim();
  if (!trimmed.toLowerCase().startsWith("bytes=")) {
    return "UNSATISFIABLE";
  }

  const spec = trimmed.slice(6).trim();
  // Reject multi-range requests cleanly
  if (spec.includes(",")) {
    return "UNSATISFIABLE";
  }

  const dash = spec.indexOf("-");
  if (dash === -1) return "UNSATISFIABLE";

  const startStr = spec.slice(0, dash).trim();
  const endStr = spec.slice(dash + 1).trim();

  let start: number;
  let end: number;

  if (startStr === "" && endStr !== "") {
    // Suffix byte range: bytes=-500
    const suffixLen = Number(endStr);
    if (!Number.isInteger(suffixLen) || suffixLen <= 0) return "UNSATISFIABLE";
    start = Math.max(0, totalBytes - suffixLen);
    end = totalBytes - 1;
  } else {
    if (!/^\d+$/.test(startStr)) return "UNSATISFIABLE";
    start = Number(startStr);
    if (endStr === "") {
      end = totalBytes - 1;
    } else {
      if (!/^\d+$/.test(endStr)) return "UNSATISFIABLE";
      end = Math.min(Number(endStr), totalBytes - 1);
    }
  }

  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= totalBytes || start > end) {
    return "UNSATISFIABLE";
  }

  return {
    start,
    end,
    chunkLength: end - start + 1,
  };
}

/**
 * Escapes CSV fields safely and neutralizes spreadsheet formula injection (=, +, -, @).
 */
export function csvCell(value: string | number | boolean | null | undefined): string {
  const raw = value === null || value === undefined ? "" : String(value);
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}
