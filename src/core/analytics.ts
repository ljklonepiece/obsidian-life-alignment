import type {
  ActivityRecord,
  AlignmentBucket,
  AlignmentProfile,
  AlignmentRole,
  DayBoundary,
  Outcome,
  UnderstandingEvidence,
  UnderstandingKind,
  WeeklyEvidenceStatus
} from "./types";
import {
  analyzeDay,
  clipInterval,
  detectOverlaps,
  intervalMinutes,
  isoWeekDays,
  logicalDayKey,
  recordInterval,
  unionMinutes,
  type DayAnalysis,
  type IdentifiedInterval,
  type TimeInterval
} from "./time";

export interface ConcurrencyMetrics {
  summedRuntimeMinutes: number;
  wallClockCoverageMinutes: number;
  peakConcurrency: number;
  averageConcurrencyWhileActive: number;
  workstreamCount: number;
}

export interface BucketAggregation {
  id: string;
  label: string;
  kind: AlignmentBucket["kind"];
  targetKind?: AlignmentBucket["targetKind"];
  weeklyTargetMinutes?: number;
  priority: boolean;
  totalMinutes: number;
  directMinutes: number;
  enablingMinutes: number;
  roleMinutes: Partial<Record<AlignmentRole, number>>;
  measuredMinutes: number;
  targetRatio?: number;
}

export interface WeeklyAggregation {
  weekKey: string;
  days: DayAnalysis[];
  completedDayCount: number;
  wakingMinutes: number;
  humanAttentionMinutes: number;
  captureCompleteness: number;
  gapMinutes: number;
  overlapCount: number;
  conflictCount: number;
  bucketMinutes: Record<string, number>;
  roleMinutes: Record<AlignmentRole | "unclassified", number>;
  buckets: BucketAggregation[];
  delegatedAi: ConcurrencyMetrics;
  outcomeCounts: Record<string, number>;
  understandingCounts: Record<UnderstandingKind, number>;
  evidenceStatus: WeeklyEvidenceStatus;
}

export interface AggregateWeekInput {
  weekKey: string;
  activities: readonly ActivityRecord[];
  dayBoundaries: readonly DayBoundary[];
  profile: AlignmentProfile;
  outcomes?: readonly Outcome[];
  understanding?: readonly UnderstandingEvidence[];
  now?: string;
  minimumCompleteDays?: number;
  completenessThreshold?: number;
  conflictCount?: number;
  timeZone?: string;
  dayRolloverHour?: number;
}

interface AttributedSegment extends TimeInterval {
  record: ActivityRecord;
}

function milliseconds(instant: string): number {
  const result = Date.parse(instant);
  if (!Number.isFinite(result)) {
    throw new RangeError(`Invalid instant: ${instant}`);
  }
  return result;
}

function roundMinutes(value: number): number {
  return Math.round(value * 100) / 100;
}

function clippedRecordSegments(
  activities: readonly ActivityRecord[],
  bounds: readonly TimeInterval[],
  activeUntil: string,
  trackType: ActivityRecord["trackType"]
): Array<{ interval: IdentifiedInterval; record: ActivityRecord }> {
  const segments: Array<{ interval: IdentifiedInterval; record: ActivityRecord }> = [];
  for (const record of activities) {
    if (record.deleted || record.trackType !== trackType) {
      continue;
    }
    const interval = recordInterval(record, activeUntil);
    if (interval === undefined) {
      continue;
    }
    for (const bound of bounds) {
      const clipped = clipInterval(interval, bound);
      if (clipped !== undefined) {
        segments.push({ interval: { ...clipped, id: record.id }, record });
      }
    }
  }
  return segments;
}

/**
 * Attributes each slice of human time once. If manually entered records overlap,
 * the most recently started foreground record wins; overlap is still reported as
 * a data-quality conflict by aggregateWeek.
 */
function attributeHumanTime(
  activities: readonly ActivityRecord[],
  bounds: readonly TimeInterval[],
  activeUntil: string
): AttributedSegment[] {
  const segments = clippedRecordSegments(
    activities.filter((activity) => activity.actor === "human"),
    bounds,
    activeUntil,
    "human_attention"
  );
  const points = [
    ...new Set(
      segments.flatMap(({ interval }) => [
        milliseconds(interval.start),
        milliseconds(interval.end)
      ])
    )
  ].sort((left, right) => left - right);
  const attributed: AttributedSegment[] = [];

  for (let index = 0; index < points.length - 1; index += 1) {
    const start = points[index];
    const end = points[index + 1];
    if (start === undefined || end === undefined || end <= start) {
      continue;
    }
    const active = segments
      .filter(
        ({ interval }) =>
          milliseconds(interval.start) <= start && milliseconds(interval.end) >= end
      )
      .sort(
        (left, right) =>
          milliseconds(right.record.startedAt) - milliseconds(left.record.startedAt) ||
          right.record.updatedAt.localeCompare(left.record.updatedAt) ||
          right.record.id.localeCompare(left.record.id)
      );
    const winner = active[0];
    if (winner !== undefined) {
      attributed.push({
        start: new Date(start).toISOString(),
        end: new Date(end).toISOString(),
        record: winner.record
      });
    }
  }
  return attributed;
}

export function concurrencyMetrics(
  activities: readonly ActivityRecord[],
  bounds: readonly TimeInterval[],
  activeUntil = new Date().toISOString(),
  trackType: ActivityRecord["trackType"] = "delegated_ai"
): ConcurrencyMetrics {
  const segments = clippedRecordSegments(activities, bounds, activeUntil, trackType);
  const intervals = segments.map(({ interval }) => interval);
  const summedRuntimeMinutes = intervals.reduce(
    (total, interval) => total + intervalMinutes(interval),
    0
  );
  const wallClockCoverageMinutes = unionMinutes(intervals);
  const changes = intervals.flatMap((interval) => [
    { at: milliseconds(interval.start), delta: 1 },
    { at: milliseconds(interval.end), delta: -1 }
  ]);
  changes.sort((left, right) => left.at - right.at || left.delta - right.delta);
  let current = 0;
  let peak = 0;
  for (const change of changes) {
    current += change.delta;
    peak = Math.max(peak, current);
  }

  return {
    summedRuntimeMinutes: roundMinutes(summedRuntimeMinutes),
    wallClockCoverageMinutes: roundMinutes(wallClockCoverageMinutes),
    peakConcurrency: peak,
    averageConcurrencyWhileActive:
      wallClockCoverageMinutes === 0
        ? 0
        : Math.round((summedRuntimeMinutes / wallClockCoverageMinutes) * 100) / 100,
    workstreamCount: new Set(intervals.map((interval) => interval.id)).size
  };
}

function relevantForVerdict(bucket: BucketAggregation): boolean {
  return (
    bucket.weeklyTargetMinutes !== undefined &&
    (bucket.priority ||
      bucket.kind === "foundation" ||
      bucket.targetKind === "maximum")
  );
}

export interface EvidenceEvaluationInput {
  completedDayCount: number;
  captureCompleteness: number;
  minimumCompleteDays: number;
  completenessThreshold: number;
  conflictCount: number;
  overlapCount: number;
  buckets: readonly BucketAggregation[];
}

export function evaluateWeeklyEvidence(
  input: EvidenceEvaluationInput
): WeeklyEvidenceStatus {
  const insufficientReasons: string[] = [];
  if (input.completedDayCount < input.minimumCompleteDays) {
    insufficientReasons.push(
      `Only ${input.completedDayCount} completed days; ${input.minimumCompleteDays} required`
    );
  }
  if (input.captureCompleteness < input.completenessThreshold) {
    insufficientReasons.push(
      `Capture completeness ${(input.captureCompleteness * 100).toFixed(0)}% is below ${(input.completenessThreshold * 100).toFixed(0)}%`
    );
  }
  if (input.conflictCount > 0) {
    insufficientReasons.push(`${input.conflictCount} unresolved event conflicts`);
  }
  if (input.overlapCount > 0) {
    insufficientReasons.push(`${input.overlapCount} overlapping human intervals`);
  }
  if (insufficientReasons.length > 0) {
    return { status: "insufficient_evidence", reasons: insufficientReasons };
  }

  const relevant = input.buckets.filter(relevantForVerdict);
  if (relevant.length === 0) {
    return {
      status: "mixed",
      reasons: ["No priority or foundation targets are configured"]
    };
  }
  const attention = relevant.filter((bucket) => {
    const ratio = bucket.targetRatio ?? 0;
    return bucket.targetKind === "maximum" ? ratio > 1.5 : ratio < 0.5;
  });
  if (attention.length > 0) {
    return {
      status: "needs_attention",
      reasons: attention.map((bucket) =>
        bucket.targetKind === "maximum"
          ? `${bucket.label} exceeded 150% of its maximum`
          : `${bucket.label} was below 50% of its minimum`
      )
    };
  }

  const allOnCourse = relevant.every((bucket) => {
    const ratio = bucket.targetRatio ?? 0;
    return bucket.targetKind === "maximum" ? ratio <= 1 : ratio >= 0.8;
  });
  if (allOnCourse) {
    return {
      status: "on_course",
      reasons: ["Priority and foundation targets are on course"]
    };
  }

  return {
    status: "mixed",
    reasons: ["Some targets are near plan while others need adjustment"]
  };
}

function zeroUnderstandingCounts(): Record<UnderstandingKind, number> {
  return {
    consumed: 0,
    recognized: 0,
    explainable: 0,
    independently_applied: 0,
    retained: 0,
    transferred: 0
  };
}

function occurredInWeek(
  occurredAt: string,
  weekDays: ReadonlySet<string>,
  timeZone: string,
  dayRolloverHour: number
): boolean {
  return weekDays.has(logicalDayKey(occurredAt, timeZone, dayRolloverHour));
}

export function aggregateWeek(input: AggregateWeekInput): WeeklyAggregation {
  const now = input.now ?? new Date().toISOString();
  const weekDayList = isoWeekDays(input.weekKey);
  const weekDaySet = new Set(weekDayList);
  const timeZone = input.timeZone ?? "UTC";
  const dayRolloverHour = input.dayRolloverHour ?? 0;
  const boundaries = input.dayBoundaries.filter((boundary) =>
    weekDaySet.has(boundary.dayKey)
  );
  const days = boundaries
    .map((boundary) => analyzeDay(boundary, input.activities, now))
    .sort((left, right) => left.dayKey.localeCompare(right.dayKey));
  const stableWakingBounds = days
    .filter(
      (day): day is DayAnalysis & { startedAt: string } =>
        day.available && day.startedAt !== undefined
    )
    .map((day) => ({ start: day.startedAt, end: day.endedAt ?? now }));

  const attributed = attributeHumanTime(input.activities, stableWakingBounds, now);
  const humanAttentionMinutes = attributed.reduce(
    (total, segment) => total + intervalMinutes(segment),
    0
  );
  const bucketMinutes: Record<string, number> = {};
  const roleMinutes: Record<AlignmentRole | "unclassified", number> = {
    direct: 0,
    enabling: 0,
    foundation: 0,
    obligation: 0,
    drift: 0,
    unclassified: 0
  };
  const rolesByBucket: Record<string, Partial<Record<AlignmentRole, number>>> = {};
  for (const segment of attributed) {
    const minutes = intervalMinutes(segment);
    const bucketId = segment.record.bucketId ?? "unclassified";
    const role = segment.record.role ?? "unclassified";
    bucketMinutes[bucketId] = (bucketMinutes[bucketId] ?? 0) + minutes;
    roleMinutes[role] += minutes;
    if (role !== "unclassified") {
      const bucketRoles = rolesByBucket[bucketId] ?? {};
      bucketRoles[role] = (bucketRoles[role] ?? 0) + minutes;
      rolesByBucket[bucketId] = bucketRoles;
    }
  }

  const buckets: BucketAggregation[] = input.profile.buckets
    .filter((bucket) => bucket.active)
    .map((bucket) => {
      const totalMinutes = bucketMinutes[bucket.id] ?? 0;
      const bucketRoleMinutes = rolesByBucket[bucket.id] ?? {};
      const directMinutes = bucketRoleMinutes.direct ?? 0;
      const enablingMinutes = bucketRoleMinutes.enabling ?? 0;
      const foundationMinutes = bucketRoleMinutes.foundation ?? 0;
      const measuredMinutes = bucket.kind === "red_dot"
        ? directMinutes
        : bucket.kind === "foundation" ? foundationMinutes : totalMinutes;
      const target = bucket.weeklyTargetMinutes;
      return {
        id: bucket.id,
        label: bucket.label,
        kind: bucket.kind,
        ...(bucket.targetKind === undefined ? {} : { targetKind: bucket.targetKind }),
        ...(target === undefined ? {} : { weeklyTargetMinutes: target }),
        priority: bucket.priority,
        totalMinutes: roundMinutes(totalMinutes),
        directMinutes: roundMinutes(directMinutes),
        enablingMinutes: roundMinutes(enablingMinutes),
        roleMinutes: Object.fromEntries(
          Object.entries(bucketRoleMinutes).map(([role, minutes]) => [
            role,
            roundMinutes(minutes)
          ])
        ),
        measuredMinutes: roundMinutes(measuredMinutes),
        ...(target === undefined
          ? {}
          : {
              targetRatio:
                target === 0 ? (measuredMinutes === 0 ? 0 : Number.POSITIVE_INFINITY) : measuredMinutes / target
            })
      };
    });

  const completedDays = days.filter((day) => day.available && day.isEnded);
  const wakingMinutes = completedDays.reduce((total, day) => total + day.wakingMinutes, 0);
  const trackedMinutes = completedDays.reduce((total, day) => total + day.trackedMinutes, 0);
  const captureCompleteness =
    wakingMinutes === 0 ? 0 : Math.min(1, trackedMinutes / wakingMinutes);
  const overlapIntervals = stableWakingBounds.flatMap((bound) => {
    const intervals = input.activities
      .filter(
        (activity) =>
          !activity.deleted &&
          activity.actor === "human" &&
          activity.trackType === "human_attention"
      )
      .map((activity) => recordInterval(activity, now))
      .filter((interval): interval is IdentifiedInterval => interval !== undefined)
      .map((interval) => {
        const clipped = clipInterval(interval, bound);
        return clipped === undefined ? undefined : { ...clipped, id: interval.id };
      })
      .filter((interval): interval is IdentifiedInterval => interval !== undefined);
    return detectOverlaps(intervals);
  });
  const conflictCount = input.conflictCount ?? 0;
  const evidenceStatus = evaluateWeeklyEvidence({
    completedDayCount: completedDays.length,
    captureCompleteness,
    minimumCompleteDays: input.minimumCompleteDays ?? 4,
    completenessThreshold: input.completenessThreshold ?? 0.7,
    conflictCount,
    overlapCount: overlapIntervals.length,
    buckets
  });

  const allWeekBounds: TimeInterval[] = (() => {
    const starts = boundaries
      .map((boundary) => boundary.startedAt)
      .filter((instant): instant is string => instant !== undefined);
    const ends = boundaries.map((boundary) => boundary.endedAt ?? now);
    if (starts.length === 0 || ends.length === 0) {
      return [];
    }
    return [
      {
        start: starts.sort()[0],
        end: ends.sort().at(-1) as string
      }
    ];
  })();
  const outcomeCounts: Record<string, number> = {};
  for (const outcome of input.outcomes ?? []) {
    if (occurredInWeek(outcome.occurredAt, weekDaySet, timeZone, dayRolloverHour)) {
      outcomeCounts[outcome.state] = (outcomeCounts[outcome.state] ?? 0) + 1;
    }
  }
  const understandingCounts = zeroUnderstandingCounts();
  for (const evidence of input.understanding ?? []) {
    if (occurredInWeek(evidence.occurredAt, weekDaySet, timeZone, dayRolloverHour)) {
      understandingCounts[evidence.kind] += 1;
    }
  }

  for (const key of Object.keys(bucketMinutes)) {
    bucketMinutes[key] = roundMinutes(bucketMinutes[key] ?? 0);
  }
  for (const role of Object.keys(roleMinutes) as Array<keyof typeof roleMinutes>) {
    roleMinutes[role] = roundMinutes(roleMinutes[role]);
  }

  return {
    weekKey: input.weekKey,
    days,
    completedDayCount: completedDays.length,
    wakingMinutes: roundMinutes(wakingMinutes),
    humanAttentionMinutes: roundMinutes(humanAttentionMinutes),
    captureCompleteness,
    gapMinutes: roundMinutes(
      days.reduce(
        (total, day) =>
          total + day.gaps.reduce((dayTotal, gap) => dayTotal + intervalMinutes(gap), 0),
        0
      )
    ),
    overlapCount: overlapIntervals.length,
    conflictCount,
    bucketMinutes,
    roleMinutes,
    buckets,
    delegatedAi: concurrencyMetrics(
      input.activities,
      allWeekBounds,
      now,
      "delegated_ai"
    ),
    outcomeCounts,
    understandingCounts,
    evidenceStatus
  };
}
