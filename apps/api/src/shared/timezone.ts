import { DEFAULT_SUMMARY_TIMEZONE } from '@qrew/contracts';

const formatters = new Map<string, Intl.DateTimeFormat>();

function getFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    formatters.set(timeZone, formatter);
  }
  return formatter;
}

function getZoneParts(date: Date, timeZone: string) {
  const parts = getFormatter(timeZone).formatToParts(date);
  const values: Record<string, number> = {};
  for (const part of parts) {
    if (part.type !== 'literal') {
      values[part.type] = Number(part.value);
    }
  }
  return {
    year: values.year ?? 0,
    month: values.month ?? 1,
    day: values.day ?? 1,
    hour: values.hour ?? 0,
    minute: values.minute ?? 0,
    second: values.second ?? 0,
  };
}

function getZoneOffsetMs(utcMs: number, timeZone: string): number {
  const parts = getZoneParts(new Date(utcMs), timeZone);
  const zonedAsUtc = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
  );
  return zonedAsUtc - utcMs;
}

function zonedMidnightToUtc(year: number, month: number, day: number, timeZone: string): Date {
  const approxUtc = Date.UTC(year, month - 1, day, 0, 0, 0);
  const firstGuess = approxUtc - getZoneOffsetMs(approxUtc, timeZone);
  const refined = approxUtc - getZoneOffsetMs(firstGuess, timeZone);
  return new Date(refined);
}

/**
 * Returns `[start, end)` UTC bounds for "today" in the given IANA time zone
 * (defaulting to `Asia/Dhaka`), suitable for indexed range scans on `timestamptz` columns.
 */
export function getDayBoundsUtc(
  now: Date = new Date(),
  timeZone: string = DEFAULT_SUMMARY_TIMEZONE,
): { readonly timeZone: string; readonly start: Date; readonly end: Date } {
  const { year, month, day } = getZoneParts(now, timeZone);
  const nextDay = new Date(Date.UTC(year, month - 1, day + 1));
  return {
    timeZone,
    start: zonedMidnightToUtc(year, month, day, timeZone),
    end: zonedMidnightToUtc(
      nextDay.getUTCFullYear(),
      nextDay.getUTCMonth() + 1,
      nextDay.getUTCDate(),
      timeZone,
    ),
  };
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function parseDateString(dateStr: string): { year: number; month: number; day: number } {
  const match = DATE_RE.exec(dateStr);
  if (!match) {
    throw new RangeError(`Invalid YYYY-MM-DD date string: ${dateStr}`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() + 1 !== month ||
    check.getUTCDate() !== day
  ) {
    throw new RangeError(`Invalid calendar date: ${dateStr}`);
  }
  return { year, month, day };
}

function formatUtcDate(date: Date): string {
  const y = String(date.getUTCFullYear()).padStart(4, '0');
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Returns the local calendar date (`YYYY-MM-DD`) in the given IANA time zone
 * (defaulting to `Asia/Dhaka`).
 */
export function getTodayDateString(
  now: Date = new Date(),
  timeZone: string = DEFAULT_SUMMARY_TIMEZONE,
): string {
  const { year, month, day } = getZoneParts(now, timeZone);
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/**
 * Adds `days` calendar days to a `YYYY-MM-DD` string using pure UTC calendar math,
 * independent of the server's local time zone.
 */
export function addCalendarDays(dateStr: string, days: number): string {
  const { year, month, day } = parseDateString(dateStr);
  return formatUtcDate(new Date(Date.UTC(year, month - 1, day + days)));
}

/**
 * Enumerates every `YYYY-MM-DD` calendar date in `[from, to]` inclusive.
 */
export function enumerateDateRange(from: string, to: string): string[] {
  if (from > to) {
    return [];
  }
  const start = parseDateString(from);
  const end = parseDateString(to);
  const endMs = Date.UTC(end.year, end.month - 1, end.day);
  const dates: string[] = [];
  for (
    let cursor = Date.UTC(start.year, start.month - 1, start.day);
    cursor <= endMs;
    cursor += 86_400_000
  ) {
    dates.push(formatUtcDate(new Date(cursor)));
  }
  return dates;
}

/**
 * Returns `[start, end)` UTC bounds for an inclusive local calendar range `[fromDate, toDate]`
 * in the given IANA time zone (defaulting to `Asia/Dhaka`).
 */
export function getDateRangeBoundsUtc(
  fromDate: string,
  toDate: string,
  timeZone: string = DEFAULT_SUMMARY_TIMEZONE,
): { readonly timeZone: string; readonly start: Date; readonly end: Date } {
  const from = parseDateString(fromDate);
  const to = parseDateString(toDate);
  const dayAfterTo = new Date(Date.UTC(to.year, to.month - 1, to.day + 1));
  return {
    timeZone,
    start: zonedMidnightToUtc(from.year, from.month, from.day, timeZone),
    end: zonedMidnightToUtc(
      dayAfterTo.getUTCFullYear(),
      dayAfterTo.getUTCMonth() + 1,
      dayAfterTo.getUTCDate(),
      timeZone,
    ),
  };
}
