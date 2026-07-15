import type {
  BucketKind,
  TargetKind,
  WeeklyEvidenceStatus
} from "../core/types";

export interface WeeklyBucketSummary {
  bucketId: string;
  label: string;
  kind: BucketKind;
  priority: boolean;
  targetKind?: TargetKind;
  targetMinutes?: number;
  directMinutes: number;
  enablingMinutes: number;
  foundationMinutes: number;
  obligationMinutes: number;
  driftMinutes: number;
  totalMinutes: number;
}

export interface WeeklyEvidenceInput {
  completedDays: number;
  completeness: number;
  unresolvedConflicts: number;
  buckets: readonly WeeklyBucketSummary[];
  minimumCompleteDays?: number;
  completenessThreshold?: number;
}

export function deriveWeeklyEvidenceStatus(
  input: WeeklyEvidenceInput
): WeeklyEvidenceStatus {
  const minimumCompleteDays = input.minimumCompleteDays ?? 4;
  const completenessThreshold = input.completenessThreshold ?? 0.7;
  const insufficientReasons: string[] = [];

  if (input.completedDays < minimumCompleteDays) {
    insufficientReasons.push(
      `Only ${input.completedDays} completed day${input.completedDays === 1 ? "" : "s"}; at least ${minimumCompleteDays} are needed.`
    );
  }
  if (input.completeness < completenessThreshold) {
    insufficientReasons.push(
      `Capture completeness is ${formatPercent(input.completeness)}; at least ${formatPercent(completenessThreshold)} is needed.`
    );
  }
  if (input.unresolvedConflicts > 0) {
    insufficientReasons.push(
      `${input.unresolvedConflicts} unresolved conflict${input.unresolvedConflicts === 1 ? "" : "s"} may change the conclusion.`
    );
  }
  if (insufficientReasons.length > 0) {
    return { status: "insufficient_evidence", reasons: insufficientReasons };
  }

  const targets = input.buckets.filter(hasUsableTarget);
  const needsAttentionReasons: string[] = [];
  for (const bucket of targets) {
    const actual = targetActualMinutes(bucket);
    const target = bucket.targetMinutes;
    if (bucket.targetKind === "maximum") {
      if (actual > target * 1.5) {
        needsAttentionReasons.push(
          `${bucket.label} reached ${formatDuration(actual)}, above 150% of its ${formatDuration(target)} cap.`
        );
      }
    } else if ((bucket.priority || bucket.kind === "foundation") && actual < target * 0.5) {
      needsAttentionReasons.push(
        `${bucket.label} reached ${formatDuration(actual)}, below half of its ${formatDuration(target)} minimum.`
      );
    }
  }
  if (needsAttentionReasons.length > 0) {
    return { status: "needs_attention", reasons: needsAttentionReasons };
  }

  const relevantMinimums = targets.filter(
    (bucket) =>
      bucket.targetKind !== "maximum" &&
      (bucket.priority || bucket.kind === "foundation")
  );
  const maximums = targets.filter((bucket) => bucket.targetKind === "maximum");
  const minimumsOnCourse = relevantMinimums.every(
    (bucket) => targetActualMinutes(bucket) >= (bucket.targetMinutes) * 0.8
  );
  const maximumsOnCourse = maximums.every(
    (bucket) => targetActualMinutes(bucket) <= (bucket.targetMinutes)
  );
  if (minimumsOnCourse && maximumsOnCourse) {
    return {
      status: "on_course",
      reasons: ["Priority and foundation targets are on course, and capped time stayed within its limit."]
    };
  }

  return {
    status: "mixed",
    reasons: ["Some targets are on course while others have room for adjustment."]
  };
}

export function targetActualMinutes(bucket: WeeklyBucketSummary): number {
  if (bucket.kind === "red_dot") {
    return bucket.directMinutes;
  }
  if (bucket.kind === "foundation") {
    return bucket.foundationMinutes;
  }
  if (bucket.targetKind === "maximum") {
    return bucket.driftMinutes > 0 ? bucket.driftMinutes : bucket.totalMinutes;
  }
  return bucket.totalMinutes;
}

export function suggestWeeklyExperiments(input: {
  completeness: number;
  completenessThreshold?: number;
  unclassifiedActivities: number;
  unresolvedConflicts: number;
  buckets: readonly WeeklyBucketSummary[];
}): string[] {
  const suggestions: string[] = [];
  const threshold = input.completenessThreshold ?? 0.7;

  if (input.unresolvedConflicts > 0) {
    suggestions.push(
      "Resolve timeline conflicts before drawing a stronger conclusion from this week."
    );
  }
  if (input.completeness < threshold) {
    suggestions.push(
      "Try a start-of-day and end-of-day capture ritual for three days, then compare completeness."
    );
  }
  if (input.unclassifiedActivities > 0) {
    suggestions.push(
      "Classify the largest unclassified blocks first to improve the signal with minimal review effort."
    );
  }

  const targetMisses = input.buckets
    .filter(hasUsableTarget)
    .map((bucket) => ({
      bucket,
      delta: targetDeltaMinutes(bucket)
    }))
    .filter(({ delta }) => delta > 0)
    .sort((left, right) => right.delta - left.delta);
  for (const { bucket } of targetMisses) {
    if (bucket.targetKind === "maximum") {
      suggestions.push(
        `Reclaim one bounded block from ${bucket.label} and test redirecting it toward a priority or foundation.`
      );
    } else {
      suggestions.push(
        `Protect one focused block for ${bucket.label} and observe whether it produces meaningful progress.`
      );
    }
  }

  if (suggestions.length === 0) {
    suggestions.push(
      "Keep the current allocation for one more week and check whether the outcome evidence remains consistent."
    );
  }
  return suggestions.slice(0, 2);
}

export function formatDuration(minutes: number): string {
  const safeMinutes = Math.max(0, Math.round(minutes));
  const hours = Math.floor(safeMinutes / 60);
  const remainder = safeMinutes % 60;
  if (hours === 0) {
    return `${remainder}m`;
  }
  return remainder === 0 ? `${hours}h` : `${hours}h ${remainder}m`;
}

function hasUsableTarget(
  bucket: WeeklyBucketSummary
): bucket is WeeklyBucketSummary & { targetMinutes: number } {
  return (
    bucket.targetMinutes !== undefined &&
    Number.isFinite(bucket.targetMinutes) &&
    bucket.targetMinutes >= 0
  );
}

function targetDeltaMinutes(bucket: WeeklyBucketSummary & { targetMinutes: number }): number {
  const actual = targetActualMinutes(bucket);
  return bucket.targetKind === "maximum"
    ? Math.max(0, actual - bucket.targetMinutes)
    : Math.max(0, bucket.targetMinutes - actual);
}

function formatPercent(value: number): string {
  return `${Math.round(value * 100)}%`;
}
