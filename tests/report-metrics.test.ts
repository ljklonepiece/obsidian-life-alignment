import { describe, expect, it } from "vitest";
import {
  deriveWeeklyEvidenceStatus,
  type WeeklyBucketSummary
} from "../src/services/report-metrics";

describe("deriveWeeklyEvidenceStatus", () => {
  it("gates conclusions on completeness and conflicts", () => {
    const status = deriveWeeklyEvidenceStatus({
      completedDays: 3,
      completeness: 0.6,
      unresolvedConflicts: 1,
      buckets: []
    });

    expect(status.status).toBe("insufficient_evidence");
    expect(status.reasons).toHaveLength(3);
  });

  it("reports needs attention for a priority below half target", () => {
    const status = deriveWeeklyEvidenceStatus({
      completedDays: 5,
      completeness: 0.9,
      unresolvedConflicts: 0,
      buckets: [bucket({ directMinutes: 100, totalMinutes: 100 })]
    });

    expect(status.status).toBe("needs_attention");
  });

  it("reports on course at eighty percent without inventing a score", () => {
    const status = deriveWeeklyEvidenceStatus({
      completedDays: 5,
      completeness: 0.9,
      unresolvedConflicts: 0,
      buckets: [bucket({ directMinutes: 240, totalMinutes: 240 })]
    });

    expect(status.status).toBe("on_course");
    expect(status).not.toHaveProperty("score");
  });
});

function bucket(overrides: Partial<WeeklyBucketSummary>): WeeklyBucketSummary {
  return {
    bucketId: "path-1",
    label: "Frontier technology",
    kind: "red_dot",
    priority: true,
    targetKind: "minimum",
    targetMinutes: 300,
    directMinutes: 0,
    enablingMinutes: 0,
    foundationMinutes: 0,
    obligationMinutes: 0,
    driftMinutes: 0,
    totalMinutes: 0,
    ...overrides
  };
}
