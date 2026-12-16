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
