import { createEvent, type DayBoundaryPayload } from "./events";
import type { ActivityEvent, ActivityRecord, DayBoundary } from "./types";

export interface TimeInterval {
  start: string;
  end: string;
}

export interface IdentifiedInterval extends TimeInterval {
  id: string;
}

export interface IntervalOverlap extends TimeInterval {
  leftId: string;
  rightId: string;
}

export interface DayAnalysis {
  dayKey: string;
  startedAt?: string;
  endedAt?: string;
  isEnded: boolean;
  wakingMinutes: number;
  trackedMinutes: number;
  completeness: number;
  gaps: TimeInterval[];
  overlaps: IntervalOverlap[];
  available: boolean;
}

function toMilliseconds(instant: string): number {
  const milliseconds = Date.parse(instant);
  if (!Number.isFinite(milliseconds)) {
    throw new RangeError(`Invalid instant: ${instant}`);
  }
  return milliseconds;
}

function toIso(milliseconds: number): string {
  return new Date(milliseconds).toISOString();
}

export function intervalMinutes(interval: TimeInterval): number {
  return Math.max(0, (toMilliseconds(interval.end) - toMilliseconds(interval.start)) / 60_000);
}

export function clipInterval(
  interval: TimeInterval,
  bounds: TimeInterval
): TimeInterval | undefined {
  const start = Math.max(toMilliseconds(interval.start), toMilliseconds(bounds.start));
  const end = Math.min(toMilliseconds(interval.end), toMilliseconds(bounds.end));
  return end > start ? { start: toIso(start), end: toIso(end) } : undefined;
}

export function mergeIntervals(
  intervals: readonly TimeInterval[]
): TimeInterval[] {
  const sorted = intervals
    .map((interval) => ({
      startMs: toMilliseconds(interval.start),
      endMs: toMilliseconds(interval.end)
    }))
    .filter((interval) => interval.endMs > interval.startMs)
    .sort((left, right) => left.startMs - right.startMs || left.endMs - right.endMs);

  const merged: Array<{ startMs: number; endMs: number }> = [];
  for (const interval of sorted) {
    const previous = merged.at(-1);
    if (previous === undefined || interval.startMs > previous.endMs) {
      merged.push({ ...interval });
    } else {
      previous.endMs = Math.max(previous.endMs, interval.endMs);
    }
  }

  return merged.map((interval) => ({
    start: toIso(interval.startMs),
    end: toIso(interval.endMs)
  }));
}

export function unionMinutes(intervals: readonly TimeInterval[]): number {
  return mergeIntervals(intervals).reduce(
    (total, interval) => total + intervalMinutes(interval),
    0
  );
}

export function gapsWithin(
  bounds: TimeInterval,
  intervals: readonly TimeInterval[]
): TimeInterval[] {
  const clipped = intervals
    .map((interval) => clipInterval(interval, bounds))
    .filter((interval): interval is TimeInterval => interval !== undefined);
  const merged = mergeIntervals(clipped);
  const gaps: TimeInterval[] = [];
  let cursor = toMilliseconds(bounds.start);
  const boundsEnd = toMilliseconds(bounds.end);

  for (const interval of merged) {
    const start = toMilliseconds(interval.start);
    if (start > cursor) {
      gaps.push({ start: toIso(cursor), end: toIso(start) });
    }
    cursor = Math.max(cursor, toMilliseconds(interval.end));
  }
  if (cursor < boundsEnd) {
    gaps.push({ start: toIso(cursor), end: toIso(boundsEnd) });
  }
  return gaps;
}

export function detectOverlaps(
  intervals: readonly IdentifiedInterval[]
): IntervalOverlap[] {
  const sorted = intervals
    .map((interval) => ({
      ...interval,
      startMs: toMilliseconds(interval.start),
      endMs: toMilliseconds(interval.end)
    }))
    .filter((interval) => interval.endMs > interval.startMs)
    .sort((left, right) => left.startMs - right.startMs || left.id.localeCompare(right.id));
  const overlaps: IntervalOverlap[] = [];

  for (let leftIndex = 0; leftIndex < sorted.length; leftIndex += 1) {
    const left = sorted[leftIndex];
    if (left === undefined) {
      continue;
    }
    for (let rightIndex = leftIndex + 1; rightIndex < sorted.length; rightIndex += 1) {
      const right = sorted[rightIndex];
      if (right === undefined || right.startMs >= left.endMs) {
        break;
      }
      const start = Math.max(left.startMs, right.startMs);
      const end = Math.min(left.endMs, right.endMs);
      if (end > start) {
        overlaps.push({
          leftId: left.id,
          rightId: right.id,
          start: toIso(start),
          end: toIso(end)
        });
      }
    }
  }

  return overlaps;
}

export function recordInterval(
  record: ActivityRecord,
  activeUntil?: string
): IdentifiedInterval | undefined {
  if (record.deleted) {
    return undefined;
  }
  const end = record.endedAt ?? activeUntil;
  if (end === undefined || toMilliseconds(end) <= toMilliseconds(record.startedAt)) {
    return undefined;
  }
  return { id: record.id, start: record.startedAt, end };
}

function zonedDateParts(
  instant: string,
  timeZone: string
): { year: number; month: number; day: number; hour: number } {
  const date = new Date(instant);
  if (!Number.isFinite(date.getTime())) {
    throw new RangeError(`Invalid instant: ${instant}`);
  }
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23"
  }).formatToParts(date);
  const values = new Map(parts.map((part) => [part.type, part.value]));
  return {
    year: Number(values.get("year")),
    month: Number(values.get("month")),
    day: Number(values.get("day")),
    hour: Number(values.get("hour"))
  };
}

function utcDayKey(year: number, month: number, day: number): string {
  return new Date(Date.UTC(year, month - 1, day)).toISOString().slice(0, 10);
}

/** Assigns early-morning instants to the previous logical waking day. */
export function logicalDayKey(
  instant: string,
  timeZone: string,
  rolloverHour = 0
): string {
  if (!Number.isInteger(rolloverHour) || rolloverHour < 0 || rolloverHour > 23) {
    throw new RangeError("rolloverHour must be an integer from 0 through 23");
  }
  const parts = zonedDateParts(instant, timeZone);
  return utcDayKey(
    parts.year,
    parts.month,
    parts.day - (parts.hour < rolloverHour ? 1 : 0)
  );
}

export function addDays(dayKey: string, days: number): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dayKey) || !Number.isInteger(days)) {
    throw new RangeError("addDays requires a YYYY-MM-DD day and integer offset");
  }
  const date = new Date(`${dayKey}T00:00:00.000Z`);
  if (!Number.isFinite(date.getTime())) {
    throw new RangeError(`Invalid day key: ${dayKey}`);
  }
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function isoWeekKey(dayKey: string): string {
  const date = new Date(`${dayKey}T00:00:00.000Z`);
  if (!Number.isFinite(date.getTime())) {
    throw new RangeError(`Invalid day key: ${dayKey}`);
  }
  const weekday = date.getUTCDay() || 7;
  date.setUTCDate(date.getUTCDate() + 4 - weekday);
  const isoYear = date.getUTCFullYear();
  const first = new Date(Date.UTC(isoYear, 0, 1));
  const week = Math.ceil(((date.getTime() - first.getTime()) / 86_400_000 + 1) / 7);
  return `${isoYear}-W${String(week).padStart(2, "0")}`;
}

export function isoWeekDays(weekKey: string): string[] {
  const match = /^(\d{4})-W(\d{2})$/.exec(weekKey);
  if (match === null) {
    throw new RangeError(`Invalid ISO week key: ${weekKey}`);
  }
  const year = Number(match[1]);
  const week = Number(match[2]);
  if (week < 1 || week > 53) {
    throw new RangeError(`Invalid ISO week key: ${weekKey}`);
  }
  const fourth = new Date(Date.UTC(year, 0, 4));
  const weekday = fourth.getUTCDay() || 7;
  fourth.setUTCDate(fourth.getUTCDate() - weekday + 1 + (week - 1) * 7);
  const monday = fourth.toISOString().slice(0, 10);
  const days = Array.from({ length: 7 }, (_, index) => addDays(monday, index));
  if (days.some((day) => isoWeekKey(day) !== weekKey)) {
    throw new RangeError(`ISO week ${weekKey} does not exist`);
  }
  return days;
}

interface ZonedDateTimeParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

function zonedDateTimePartsAt(
  milliseconds: number,
  timeZone: string
): ZonedDateTimeParts {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23"
  }).formatToParts(new Date(milliseconds));
  const values = new Map(parts.map((part) => [part.type, part.value]));
  return {
    year: Number(values.get("year")),
    month: Number(values.get("month")),
    day: Number(values.get("day")),
    hour: Number(values.get("hour")),
    minute: Number(values.get("minute")),
    second: Number(values.get("second"))
  };
}

function wallClockMilliseconds(parts: ZonedDateTimeParts): number {
  return Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second
  );
}

function zonedDayHourToInstant(
  dayKey: string,
  hour: number,
  timeZone: string
): string {
  const [year, month, day] = dayKey.split("-").map(Number);
  const targetParts: ZonedDateTimeParts = {
    year,
    month,
    day,
    hour,
    minute: 0,
    second: 0
  };
  const targetWallClock = wallClockMilliseconds(targetParts);

  // Sampling both sides of the requested wall time captures every offset that
  // can participate in a nearby DST transition. Exact matches cover ordinary
  // and repeated times; choosing the earliest match resolves a repeated time.
  const offsets = new Set<number>();
  for (let hours = -48; hours <= 48; hours += 6) {
    const sample = targetWallClock + hours * 3_600_000;
    offsets.add(wallClockMilliseconds(zonedDateTimePartsAt(sample, timeZone)) - sample);
  }
  const candidates = [...offsets]
    .map((offset) => targetWallClock - offset)
    .sort((left, right) => left - right);
  const exact = candidates.find((candidate) => {
    const parts = zonedDateTimePartsAt(candidate, timeZone);
    return (
      parts.year === targetParts.year &&
      parts.month === targetParts.month &&
      parts.day === targetParts.day &&
      parts.hour === targetParts.hour &&
      parts.minute === 0 &&
      parts.second === 0
    );
  });
  if (exact !== undefined) {
    return toIso(exact);
  }

  // A requested rollover can fall inside a skipped DST interval. Match the
  // platform's compatible behavior by advancing to the first representable
  // local wall time after the gap instead of silently using the previous hour.
  const shifted = candidates
    .map((candidate) => ({
      candidate,
      localWallClock: wallClockMilliseconds(zonedDateTimePartsAt(candidate, timeZone))
    }))
    .filter(({ localWallClock }) => localWallClock > targetWallClock)
    .sort(
      (left, right) =>
        left.localWallClock - right.localWallClock || left.candidate - right.candidate
    )[0];
  if (shifted !== undefined) {
    return toIso(shifted.candidate);
  }
  throw new RangeError(
    `Could not resolve ${dayKey} ${String(hour).padStart(2, "0")}:00 in ${timeZone}`
  );
}

/**
 * Returns the absolute interval from Monday's logical-day rollover through the
 * following Monday's rollover. Its duration may differ from 168 hours across
 * daylight-saving transitions.
 */
export function logicalWeekInterval(
  weekKey: string,
  timeZone: string,
  rolloverHour = 0
): TimeInterval {
  if (!Number.isInteger(rolloverHour) || rolloverHour < 0 || rolloverHour > 23) {
    throw new RangeError("rolloverHour must be an integer from 0 through 23");
  }
  const monday = isoWeekDays(weekKey)[0];
  const nextMonday = addDays(monday, 7);
  return {
    start: zonedDayHourToInstant(monday, rolloverHour, timeZone),
    end: zonedDayHourToInstant(nextMonday, rolloverHour, timeZone)
  };
}

export function analyzeDay(
  boundary: DayBoundary,
  activities: readonly ActivityRecord[],
  activeUntil = new Date().toISOString()
): DayAnalysis {
  if (boundary.startedAt === undefined) {
    return {
      dayKey: boundary.dayKey,
      ...(boundary.endedAt === undefined ? {} : { endedAt: boundary.endedAt }),
      isEnded: boundary.endedAt !== undefined,
      wakingMinutes: 0,
      trackedMinutes: 0,
      completeness: 0,
      gaps: [],
      overlaps: [],
      available: false
    };
  }
  const effectiveEnd = boundary.endedAt ?? activeUntil;
  if (toMilliseconds(effectiveEnd) <= toMilliseconds(boundary.startedAt)) {
    return {
      dayKey: boundary.dayKey,
      startedAt: boundary.startedAt,
      ...(boundary.endedAt === undefined ? {} : { endedAt: boundary.endedAt }),
      isEnded: boundary.endedAt !== undefined,
      wakingMinutes: 0,
      trackedMinutes: 0,
      completeness: 0,
      gaps: [],
      overlaps: [],
      available: false
    };
  }

  const bounds = { start: boundary.startedAt, end: effectiveEnd };
  const intervals = activities
    .filter(
      (activity) =>
        activity.actor === "human" && activity.trackType === "human_attention"
    )
    .map((activity) => recordInterval(activity, activeUntil))
    .filter((interval): interval is IdentifiedInterval => interval !== undefined)
    .map((interval) => {
      const clipped = clipInterval(interval, bounds);
      return clipped === undefined ? undefined : { ...clipped, id: interval.id };
    })
    .filter((interval): interval is IdentifiedInterval => interval !== undefined);
  const wakingMinutes = intervalMinutes(bounds);
  const trackedMinutes = unionMinutes(intervals);

  return {
    dayKey: boundary.dayKey,
    startedAt: boundary.startedAt,
    ...(boundary.endedAt === undefined ? {} : { endedAt: boundary.endedAt }),
    isEnded: boundary.endedAt !== undefined,
    wakingMinutes,
    trackedMinutes,
    completeness: wakingMinutes === 0 ? 0 : Math.min(1, trackedMinutes / wakingMinutes),
    gaps: gapsWithin(bounds, intervals),
    overlaps: detectOverlaps(intervals),
    available: true
  };
}


export function latestOpenDayBoundary(
  boundaries: readonly DayBoundary[],
  endedAt: string
): DayBoundary | undefined {
  const endedAtMilliseconds = Date.parse(endedAt);
  if (!Number.isFinite(endedAtMilliseconds)) throw new RangeError(`Invalid instant: ${endedAt}`);
  return [...boundaries]
    .filter(
      (boundary) =>
        boundary.startedAt !== undefined &&
        boundary.endedAt === undefined &&
        Date.parse(boundary.startedAt) <= endedAtMilliseconds
    )
    .sort((left, right) =>
      (left.startedAt ?? "").localeCompare(right.startedAt ?? "")
    )
    .at(-1);
}

export function eventStorageDayKey(
  event: ActivityEvent,
  timeZone: string,
  rolloverHour = 0
): string {
  const payload = event.payload;
  if (
    (event.kind === "day.started" || event.kind === "day.ended") &&
    typeof payload === "object" &&
    payload !== null &&
    "dayKey" in payload &&
    typeof payload.dayKey === "string"
  ) return payload.dayKey;
  return logicalDayKey(event.occurredAt, timeZone, rolloverHour);
}

export interface CreateDayBoundaryInput {
  deviceId: string;
  occurredAt: string;
  dayKey?: string;
  timeZone: string;
  rolloverHour?: number;
  eventId?: string;
}

export function createDayBoundaryEvent(
  kind: "day.started" | "day.ended",
  input: CreateDayBoundaryInput
): ActivityEvent<DayBoundaryPayload> {
  const dayKey =
    input.dayKey ??
    logicalDayKey(input.occurredAt, input.timeZone, input.rolloverHour ?? 0);
  return createEvent({
    deviceId: input.deviceId,
    actor: "human",
    trackType: "human_attention",
    kind,
    occurredAt: input.occurredAt,
    observedAt: input.occurredAt,
    ...(input.eventId === undefined ? {} : { eventId: input.eventId }),
    payload: { dayKey }
  });
}
