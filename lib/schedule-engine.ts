import type { RouteDestinationKind } from "./routing-engine.ts";

export interface ScheduleWindowSpec {
  dayOfWeek: number; // 0 = Sun ... 6 = Sat
  startTime: string; // HH:MM (00:00 - 23:59)
  endTime: string; // HH:MM (00:01 - 23:59)
}

export interface ScheduleHolidaySpec {
  name: string;
  date: string; // YYYY-MM-DD in schedule local timezone
  allDay: boolean;
  startTime: string | null;
  endTime: string | null;
}

export interface EvaluableSchedule {
  id: string;
  name: string;
  slug: string;
  timezone: string;
  openDestType: RouteDestinationKind;
  openDestValue: string;
  closedDestType: RouteDestinationKind;
  closedDestValue: string;
  windows: readonly ScheduleWindowSpec[];
  holidays: readonly ScheduleHolidaySpec[];
}

export interface ScheduleEvaluationResult {
  isOpen: boolean;
  state: "OPEN" | "CLOSED" | "HOLIDAY_CLOSED";
  localDate: string; // YYYY-MM-DD
  localTime: string; // HH:MM
  localDayOfWeek: number;
  localDayLabel: string;
  timezone: string;
  matchedHoliday: string | null;
  matchedWindow: ScheduleWindowSpec | null;
  destinationType: RouteDestinationKind;
  destinationValue: string;
  reason: string;
}

export const DAY_LABELS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const AST_DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;
const AST_MONTHS = [
  "jan",
  "feb",
  "mar",
  "apr",
  "may",
  "jun",
  "jul",
  "aug",
  "sep",
  "oct",
  "nov",
  "dec",
] as const;

const HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function parseTimeToMinutes(hhmm: string): number {
  const m = HHMM_RE.exec(hhmm.trim());
  if (!m) throw new Error(`Invalid HH:MM time '${hhmm}'.`);
  return Number(m[1]) * 60 + Number(m[2]);
}

export function isValidHhmm(value: string): boolean {
  return HHMM_RE.test(value.trim());
}

export function isValidIsoDate(value: string): boolean {
  const m = DATE_RE.exec(value.trim());
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const check = new Date(Date.UTC(year, month - 1, day));
  return (
    check.getUTCFullYear() === year &&
    check.getUTCMonth() + 1 === month &&
    check.getUTCDate() === day
  );
}

/**
 * Extracts wall-clock date/time/weekday parts in an IANA timezone (DST-aware via ICU/tzdata).
 */
export function getLocalTimeParts(
  atUtc: Date,
  timezone: string,
): {
  dateStr: string;
  timeStr: string;
  minutesSinceMidnight: number;
  dayOfWeek: number;
} {
  const dtf = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });

  const parts = dtf.formatToParts(atUtc);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  const year = get("year");
  const month = get("month");
  const day = get("day");
  // Node/ICU can emit "24" for midnight in hour12:false in some locales — normalize to "00"
  const rawHour = get("hour");
  const hour = rawHour === "24" ? "00" : rawHour.padStart(2, "0");
  const minute = get("minute").padStart(2, "0");
  const wk = get("weekday").slice(0, 3).toLowerCase();
  const dayIdx = AST_DAYS.indexOf(wk as (typeof AST_DAYS)[number]);

  return {
    dateStr: `${year}-${month}-${day}`,
    timeStr: `${hour}:${minute}`,
    minutesSinceMidnight: Number(hour) * 60 + Number(minute),
    dayOfWeek: dayIdx === -1 ? 0 : dayIdx,
  };
}

/**
 * Evaluates a timezone-aware BusinessSchedule at a specific UTC instant,
 * handling holidays and DST transitions deterministically.
 */
export function evaluateBusinessSchedule(
  schedule: EvaluableSchedule,
  atUtc: Date,
): ScheduleEvaluationResult {
  const local = getLocalTimeParts(atUtc, schedule.timezone);
  const dayLabel = DAY_LABELS[local.dayOfWeek] ?? "Sun";

  // 1. Holidays override regular business hours
  for (const h of schedule.holidays) {
    if (h.date !== local.dateStr) continue;
    if (h.allDay) {
      return {
        isOpen: false,
        state: "HOLIDAY_CLOSED",
        localDate: local.dateStr,
        localTime: local.timeStr,
        localDayOfWeek: local.dayOfWeek,
        localDayLabel: dayLabel,
        timezone: schedule.timezone,
        matchedHoliday: h.name,
        matchedWindow: null,
        destinationType: schedule.closedDestType,
        destinationValue: schedule.closedDestValue,
        reason: `Closed for all-day holiday '${h.name}' (${h.date}) in ${schedule.timezone}.`,
      };
    }

    if (h.startTime && h.endTime) {
      const startMin = parseTimeToMinutes(h.startTime);
      const endMin = parseTimeToMinutes(h.endTime);
      if (local.minutesSinceMidnight >= startMin && local.minutesSinceMidnight <= endMin) {
        return {
          isOpen: false,
          state: "HOLIDAY_CLOSED",
          localDate: local.dateStr,
          localTime: local.timeStr,
          localDayOfWeek: local.dayOfWeek,
          localDayLabel: dayLabel,
          timezone: schedule.timezone,
          matchedHoliday: h.name,
          matchedWindow: null,
          destinationType: schedule.closedDestType,
          destinationValue: schedule.closedDestValue,
          reason: `Closed for holiday window '${h.name}' (${h.startTime}-${h.endTime}) in ${schedule.timezone}.`,
        };
      }
    }
  }

  // 2. Check weekly business-hour windows
  for (const w of schedule.windows) {
    if (w.dayOfWeek !== local.dayOfWeek) continue;
    const startMin = parseTimeToMinutes(w.startTime);
    const endMin = parseTimeToMinutes(w.endTime);
    if (local.minutesSinceMidnight >= startMin && local.minutesSinceMidnight <= endMin) {
      return {
        isOpen: true,
        state: "OPEN",
        localDate: local.dateStr,
        localTime: local.timeStr,
        localDayOfWeek: local.dayOfWeek,
        localDayLabel: dayLabel,
        timezone: schedule.timezone,
        matchedHoliday: null,
        matchedWindow: w,
        destinationType: schedule.openDestType,
        destinationValue: schedule.openDestValue,
        reason: `Open (${dayLabel} ${w.startTime}-${w.endTime}, local ${local.timeStr} ${schedule.timezone}).`,
      };
    }
  }

  return {
    isOpen: false,
    state: "CLOSED",
    localDate: local.dateStr,
    localTime: local.timeStr,
    localDayOfWeek: local.dayOfWeek,
    localDayLabel: dayLabel,
    timezone: schedule.timezone,
    matchedHoliday: null,
    matchedWindow: null,
    destinationType: schedule.closedDestType,
    destinationValue: schedule.closedDestValue,
    reason: `Closed (outside business hours at ${dayLabel} ${local.timeStr} ${schedule.timezone}).`,
  };
}

/**
 * Formats an Asterisk GotoIfTime(...) condition string for a weekly window in an IANA timezone.
 */
export function formatWindowGotoIfTime(window: ScheduleWindowSpec, timezone: string): string {
  const astDay = AST_DAYS[window.dayOfWeek] ?? "mon";
  return `${window.startTime}-${window.endTime},${astDay},*,*,${timezone}`;
}

/**
 * Formats an Asterisk GotoIfTime(...) condition string for a holiday date in an IANA timezone.
 */
export function formatHolidayGotoIfTime(holiday: ScheduleHolidaySpec, timezone: string): string {
  const m = DATE_RE.exec(holiday.date);
  if (!m) throw new Error(`Invalid holiday date '${holiday.date}'.`);
  const monthIdx = Number(m[2]) - 1;
  const day = Number(m[3]);
  const astMonth = AST_MONTHS[monthIdx] ?? "jan";
  const timeRange =
    holiday.allDay || !holiday.startTime || !holiday.endTime
      ? "*"
      : `${holiday.startTime}-${holiday.endTime}`;
  return `${timeRange},*,${day},${astMonth},${timezone}`;
}
