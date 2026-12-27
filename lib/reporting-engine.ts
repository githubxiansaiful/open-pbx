import { csvCell } from "./media-utils.ts";

export interface ReportableCallSession {
  id: string;
  linkedId: string;
  direction: "INTERNAL" | "INBOUND" | "OUTBOUND";
  disposition: "ANSWERED" | "MISSED" | "ABANDONED" | "VOICEMAIL" | "FAILED" | "IN_PROGRESS";
  callerNumber: string;
  calleeNumber: string;
  startedAt: Date;
  durationSeconds: number;
  billableSeconds: number;
  legCount: number;
}

export interface DailyCallBucket {
  date: string; // YYYY-MM-DD in company timezone
  total: number;
  answered: number;
  missed: number;
  voicemail: number;
  abandoned: number;
  failed: number;
}

export interface ExtensionReportRow {
  extension: string;
  placed: number;
  received: number;
  answered: number;
  missedOrVoicemail: number;
  totalBillableSeconds: number;
}

export interface CallReportSummary {
  totalCalls: number;
  answeredCalls: number;
  missedCalls: number;
  abandonedCalls: number;
  voicemailCalls: number;
  failedCalls: number;
  inProgressCalls: number;
  answerRatePct: number;
  totalDurationSeconds: number;
  totalBillableSeconds: number;
  avgDurationSeconds: number;
  avgTalkSeconds: number;
  byDirection: {
    INTERNAL: number;
    INBOUND: number;
    OUTBOUND: number;
  };
  dailyTrend: DailyCallBucket[];
  byExtension: ExtensionReportRow[];
}

function formatLocalDate(date: Date, timezone: string): string {
  const dtf = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  return dtf.format(date);
}

/**
 * Deterministic report aggregator over reconciled linked CallSession records.
 * Never double-counts multi-leg CDR rows.
 */
export function buildCallReport(
  sessions: readonly ReportableCallSession[],
  timezone: string,
): CallReportSummary {
  let answeredCalls = 0;
  let missedCalls = 0;
  let abandonedCalls = 0;
  let voicemailCalls = 0;
  let failedCalls = 0;
  let inProgressCalls = 0;
  let totalDurationSeconds = 0;
  let totalBillableSeconds = 0;

  const byDirection = { INTERNAL: 0, INBOUND: 0, OUTBOUND: 0 };
  const dailyMap = new Map<string, DailyCallBucket>();
  const extMap = new Map<string, ExtensionReportRow>();

  const ensureExt = (num: string): ExtensionReportRow => {
    let row = extMap.get(num);
    if (!row) {
      row = {
        extension: num,
        placed: 0,
        received: 0,
        answered: 0,
        missedOrVoicemail: 0,
        totalBillableSeconds: 0,
      };
      extMap.set(num, row);
    }
    return row;
  };

  for (const s of sessions) {
    byDirection[s.direction]++;
    totalDurationSeconds += s.durationSeconds;
    totalBillableSeconds += s.billableSeconds;

    const dayKey = formatLocalDate(s.startedAt, timezone);
    let bucket = dailyMap.get(dayKey);
    if (!bucket) {
      bucket = {
        date: dayKey,
        total: 0,
        answered: 0,
        missed: 0,
        voicemail: 0,
        abandoned: 0,
        failed: 0,
      };
      dailyMap.set(dayKey, bucket);
    }
    bucket.total++;

    if (s.disposition === "ANSWERED") {
      answeredCalls++;
      bucket.answered++;
    } else if (s.disposition === "MISSED") {
      missedCalls++;
      bucket.missed++;
    } else if (s.disposition === "ABANDONED") {
      abandonedCalls++;
      bucket.abandoned++;
    } else if (s.disposition === "VOICEMAIL") {
      voicemailCalls++;
      bucket.voicemail++;
    } else if (s.disposition === "IN_PROGRESS") {
      inProgressCalls++;
    } else {
      failedCalls++;
      bucket.failed++;
    }

    if (/^[1-9]\d{2,5}$/.test(s.callerNumber)) {
      const callerRow = ensureExt(s.callerNumber);
      callerRow.placed++;
      if (s.disposition === "ANSWERED") {
        callerRow.answered++;
        callerRow.totalBillableSeconds += s.billableSeconds;
      }
    }

    if (/^[1-9]\d{2,5}$/.test(s.calleeNumber) && s.calleeNumber !== s.callerNumber) {
      const calleeRow = ensureExt(s.calleeNumber);
      calleeRow.received++;
      if (s.disposition === "ANSWERED") {
        calleeRow.answered++;
        calleeRow.totalBillableSeconds += s.billableSeconds;
      } else if (s.disposition === "MISSED" || s.disposition === "VOICEMAIL") {
        calleeRow.missedOrVoicemail++;
      }
    }
  }

  const totalCalls = sessions.length;
  const answerRatePct =
    totalCalls > 0 ? Math.round((answeredCalls / totalCalls) * 1000) / 10 : 0;
  const avgDurationSeconds =
    totalCalls > 0 ? Math.round(totalDurationSeconds / totalCalls) : 0;
  const avgTalkSeconds =
    answeredCalls > 0 ? Math.round(totalBillableSeconds / answeredCalls) : 0;

  return {
    totalCalls,
    answeredCalls,
    missedCalls,
    abandonedCalls,
    voicemailCalls,
    failedCalls,
    inProgressCalls,
    answerRatePct,
    totalDurationSeconds,
    totalBillableSeconds,
    avgDurationSeconds,
    avgTalkSeconds,
    byDirection,
    dailyTrend: Array.from(dailyMap.values()).sort((a, b) => a.date.localeCompare(b.date)),
    byExtension: Array.from(extMap.values()).sort((a, b) =>
      a.extension.localeCompare(b.extension, undefined, { numeric: true }),
    ),
  };
}

export function serializeCallReportCsv(sessions: readonly ReportableCallSession[]): string {
  const header = [
    "LinkedId",
    "StartedAtUTC",
    "Direction",
    "Disposition",
    "CallerNumber",
    "CalleeNumber",
    "DurationSeconds",
    "BillableSeconds",
    "LegCount",
  ].join(",");

  const lines = sessions.map((s) =>
    [
      csvCell(s.linkedId),
      csvCell(s.startedAt.toISOString()),
      csvCell(s.direction),
      csvCell(s.disposition),
      csvCell(s.callerNumber),
      csvCell(s.calleeNumber),
      csvCell(s.durationSeconds),
      csvCell(s.billableSeconds),
      csvCell(s.legCount),
    ].join(","),
  );

  return [header, ...lines].join("\r\n");
}
