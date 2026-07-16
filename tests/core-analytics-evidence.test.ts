import { describe, expect, it } from "vitest";

import {
  aggregateWeek,
  analyzeDay,
  eventStorageDayKey,
  latestOpenDayBoundary,
  logicalWeekInterval,
  validateUnderstandingEvidence,
  type ActivityRecord,
  type ActivityEvent,
  type AlignmentProfile,
  type UnderstandingEvidence
} from "../src/core";

function activity(
  id: string,
  start: string,
  end: string,
  options: Partial<ActivityRecord> = {}
): ActivityRecord {
  return {
    id,
    title: id,
    source: "timer",
    startedAt: start,
    endedAt: end,
    timezone: "UTC",
    offsetMinutes: 0,
    deviceId: "device",
    trackType: "human_attention",
    actor: "human",
    deleted: false,
    revision: 1,
    updatedAt: end,
    ...options
  };
}

describe("time analysis", () => {
  it("uses interval union for completeness and exposes overlap and gaps", () => {
    const result = analyzeDay(
      {
        dayKey: "2026-07-13",
        startedAt: "2026-07-13T08:00:00.000Z",
        endedAt: "2026-07-13T18:00:00.000Z"
      },
      [
        activity("a", "2026-07-13T08:00:00.000Z", "2026-07-13T10:00:00.000Z"),
        activity("b", "2026-07-13T09:00:00.000Z", "2026-07-13T11:00:00.000Z")
      ]
    );

    expect(result.trackedMinutes).toBe(180);
    expect(result.completeness).toBe(0.3);
    expect(result.overlaps).toHaveLength(1);
    expect(result.gaps).toEqual([
      { start: "2026-07-13T11:00:00.000Z", end: "2026-07-13T18:00:00.000Z" }
    ]);
  });

  it("keeps human attention and three parallel AI runtimes separate", () => {
    const profile: AlignmentProfile = {
      id: "profile",
      label: "Life red dots",
      effectiveFrom: "2026-07-01",
      buckets: [
        {
          id: "red-dot",
          label: "Priority path",
          kind: "red_dot",
          targetKind: "minimum",
          weeklyTargetMinutes: 1_920,
          priority: true,
          active: true
        }
      ]
    };
    const days = [13, 14, 15, 16];
    const boundaries = days.map((day) => ({
      dayKey: `2026-07-${String(day).padStart(2, "0")}`,
      startedAt: `2026-07-${String(day).padStart(2, "0")}T08:00:00.000Z`,
      endedAt: `2026-07-${String(day).padStart(2, "0")}T16:00:00.000Z`
    }));
    const human = days.map((day) =>
      activity(
        `human-${day}`,
        `2026-07-${String(day).padStart(2, "0")}T08:00:00.000Z`,
        `2026-07-${String(day).padStart(2, "0")}T16:00:00.000Z`,
        { bucketId: "red-dot", role: "direct" }
      )
    );
    const agents = [1, 2, 3].map((number) =>
      activity(
        `agent-${number}`,
        "2026-07-13T09:00:00.000Z",
        "2026-07-13T11:00:00.000Z",
        { actor: "agent", trackType: "delegated_ai" }
      )
    );

    const result = aggregateWeek({
      weekKey: "2026-W29",
      activities: [...human, ...agents],
      dayBoundaries: boundaries,
      profile,
      now: "2026-07-17T00:00:00.000Z"
    });

    expect(result.humanAttentionMinutes).toBe(1_920);
    expect(result.delegatedAi).toMatchObject({
      summedRuntimeMinutes: 360,
      wallClockCoverageMinutes: 120,
      peakConcurrency: 3,
      averageConcurrencyWhileActive: 3,
      workstreamCount: 3
    });
    expect(result.evidenceStatus.status).toBe("on_course");
  });

  it("measures overlapping delegated AI without waking-day boundaries and excludes ambient", () => {
    const profile: AlignmentProfile = {
      id: "parallel-profile",
      label: "Parallel work",
      effectiveFrom: "2026-07-01",
      buckets: []
    };
    const result = aggregateWeek({
      weekKey: "2026-W29",
      activities: [
        activity(
          "agent-a",
          "2026-07-13T08:00:00.000Z",
          "2026-07-13T10:00:00.000Z",
          { actor: "agent", trackType: "delegated_ai" }
        ),
        activity(
          "agent-b",
          "2026-07-13T09:00:00.000Z",
          "2026-07-13T11:00:00.000Z",
          { actor: "agent", trackType: "delegated_ai" }
        ),
        activity(
          "ambient-process",
          "2026-07-13T07:00:00.000Z",
          "2026-07-13T12:00:00.000Z",
          { actor: "tool", trackType: "ambient" }
        ),
        activity(
          "human-without-boundary",
          "2026-07-13T08:00:00.000Z",
          "2026-07-13T09:00:00.000Z"
        )
      ],
      dayBoundaries: [],
      profile,
      now: "2026-07-14T00:00:00.000Z"
    });

    expect(result.humanAttentionMinutes).toBe(0);
    expect(result.delegatedAi).toEqual({
      summedRuntimeMinutes: 240,
      wallClockCoverageMinutes: 180,
      peakConcurrency: 2,
      averageConcurrencyWhileActive: 1.33,
      workstreamCount: 2
    });
  });

  it("clips delegated AI to Hong Kong logical-week rollover boundaries", () => {
    const profile: AlignmentProfile = {
      id: "cross-week-profile",
      label: "Cross-week parallel work",
      effectiveFrom: "2026-07-01",
      buckets: []
    };
    const bounds = logicalWeekInterval("2026-W29", "Asia/Hong_Kong", 4);
    const result = aggregateWeek({
      weekKey: "2026-W29",
      activities: [
        activity(
          "crosses-start",
          "2026-07-12T19:00:00.000Z",
          "2026-07-12T21:00:00.000Z",
          { actor: "agent", trackType: "delegated_ai" }
        ),
        activity(
          "crosses-end",
          "2026-07-19T19:00:00.000Z",
          "2026-07-19T21:00:00.000Z",
          { actor: "agent", trackType: "delegated_ai" }
        )
      ],
      dayBoundaries: [],
      profile,
      timeZone: "Asia/Hong_Kong",
      dayRolloverHour: 4,
      now: "2026-07-20T08:00:00.000Z"
    });

    expect(bounds).toEqual({
      start: "2026-07-12T20:00:00.000Z",
      end: "2026-07-19T20:00:00.000Z"
    });
    expect(result.delegatedAi).toMatchObject({
      summedRuntimeMinutes: 120,
      wallClockCoverageMinutes: 120,
      peakConcurrency: 1,
      workstreamCount: 2
    });
  });

  it("uses DST-aware logical-week boundaries", () => {
    const bounds = logicalWeekInterval("2026-W10", "America/New_York", 4);

    expect(bounds).toEqual({
      start: "2026-03-02T09:00:00.000Z",
      end: "2026-03-09T08:00:00.000Z"
    });
    expect(
      (Date.parse(bounds.end) - Date.parse(bounds.start)) / 3_600_000
    ).toBe(167);
  });
});

describe("understanding evidence", () => {
  const explainable: UnderstandingEvidence = {
    id: "explain",
    outcomeId: "outcome",
    title: "Union of intervals",
    kind: "explainable",
    occurredAt: "2026-07-01T09:00:00.000Z",
    sourceRevealedAfterResponse: true,
    recallResponse: "I can merge overlapping ranges before summing them."
  };

  it("requires recall before revealing the source", () => {
    const result = validateUnderstandingEvidence(
      { ...explainable, recallResponse: "", sourceRevealedAfterResponse: false },
      []
    );
    expect(result.valid).toBe(false);
    expect(result.issues.map((item) => item.code)).toEqual([
      "recall_required",
      "source_revealed_too_early"
    ]);
  });

  it("allows retained only after a new recall check at least seven days later", () => {
    const sixDays = validateUnderstandingEvidence(
      {
        ...explainable,
        id: "retain-early",
        kind: "retained",
        occurredAt: "2026-07-07T09:00:00.000Z"
      },
      [explainable]
    );
    const sevenDays = validateUnderstandingEvidence(
      {
        ...explainable,
        id: "retain-valid",
        kind: "retained",
        occurredAt: "2026-07-08T09:00:00.000Z"
      },
      [explainable]
    );

    expect(sixDays.issues.some((item) => item.code === "retention_not_eligible")).toBe(true);
    expect(sevenDays.valid).toBe(true);
  });
});

describe("role-correct target evidence", () => {
  it("does not let obligation time satisfy a foundation target", () => {
    const profile: AlignmentProfile = {
      id: "foundation-profile",
      label: "Foundations",
      effectiveFrom: "2026-07-01T00:00:00.000Z",
      buckets: [{
        id: "family",
        label: "Family",
        kind: "foundation",
        targetKind: "minimum",
        weeklyTargetMinutes: 900,
        priority: true,
        active: true
      }]
    };
    const days = [13, 14, 15, 16];
    const boundaries = days.map((day) => ({
      dayKey: `2026-07-${String(day).padStart(2, "0")}`,
      startedAt: `2026-07-${String(day).padStart(2, "0")}T08:00:00.000Z`,
      endedAt: `2026-07-${String(day).padStart(2, "0")}T16:00:00.000Z`
    }));
    const activities = days.flatMap((day) => [
      activity(
        `foundation-${day}`,
        `2026-07-${String(day).padStart(2, "0")}T08:00:00.000Z`,
        `2026-07-${String(day).padStart(2, "0")}T10:00:00.000Z`,
        { bucketId: "family", role: "foundation" }
      ),
      activity(
        `obligation-${day}`,
        `2026-07-${String(day).padStart(2, "0")}T10:00:00.000Z`,
        `2026-07-${String(day).padStart(2, "0")}T16:00:00.000Z`,
        { bucketId: "family", role: "obligation" }
      )
    ]);

    const result = aggregateWeek({
      weekKey: "2026-W29",
      activities,
      dayBoundaries: boundaries,
      profile,
      now: "2026-07-17T00:00:00.000Z"
    });

    expect(result.buckets[0]).toMatchObject({
      totalMinutes: 1_920,
      measuredMinutes: 480,
      roleMinutes: { foundation: 480, obligation: 1_440 }
    });
    expect(result.evidenceStatus.status).toBe("mixed");
  });
});

describe("logical waking-day integration", () => {
  it("counts outcomes and understanding by Hong Kong logical day at an ISO-week boundary", () => {
    const profile: AlignmentProfile = {
      id: "logical-week-profile",
      label: "Logical week",
      effectiveFrom: "2026-07-01T00:00:00.000Z",
      buckets: []
    };
    const result = aggregateWeek({
      weekKey: "2026-W29",
      activities: [],
      dayBoundaries: [],
      profile,
      timeZone: "Asia/Hong_Kong",
      dayRolloverHour: 4,
      outcomes: [
        {
          id: "monday-outcome",
          activityId: "monday-activity",
          title: "After rollover",
          state: "unassessed",
          artifactRefs: [],
          evidenceRefs: [],
          occurredAt: "2026-07-12T20:30:00.000Z"
        },
        {
          id: "sunday-outcome",
          activityId: "sunday-activity",
          title: "Before rollover",
          state: "unassessed",
          artifactRefs: [],
          evidenceRefs: [],
          occurredAt: "2026-07-12T19:30:00.000Z"
        }
      ],
      understanding: [
        {
          id: "monday-understanding",
          activityId: "monday-activity",
          title: "After rollover",
          kind: "consumed",
          occurredAt: "2026-07-12T20:30:00.000Z",
          sourceRevealedAfterResponse: false
        },
        {
          id: "sunday-understanding",
          activityId: "sunday-activity",
          title: "Before rollover",
          kind: "consumed",
          occurredAt: "2026-07-12T19:30:00.000Z",
          sourceRevealedAfterResponse: false
        }
      ],
      now: "2026-07-13T00:00:00.000Z"
    });

    expect(result.outcomeCounts).toEqual({ unassessed: 1 });
    expect(result.understandingCounts.consumed).toBe(1);
  });

  it("files early-morning events to the prior logical day and closes the latest open day", () => {
    const event: ActivityEvent = {
      schemaVersion: 1,
      eventId: "early-event",
      occurredAt: "2026-07-15T19:30:00.000Z",
      observedAt: "2026-07-15T19:30:00.000Z",
      deviceId: "device",
      actor: "human",
      trackType: "human_attention",
      kind: "activity.started",
      correlation: { activityId: "early-activity" },
      payload: {}
    };

    expect(eventStorageDayKey(event, "Asia/Hong_Kong", 4)).toBe("2026-07-15");
    expect(
      latestOpenDayBoundary(
        [
          { dayKey: "2026-07-14", startedAt: "2026-07-14T22:00:00.000Z" },
          { dayKey: "2026-07-15", startedAt: "2026-07-15T08:00:00.000Z" }
        ],
        "2026-07-16T01:00:00.000Z"
      )?.dayKey
    ).toBe("2026-07-15");
  });
});
