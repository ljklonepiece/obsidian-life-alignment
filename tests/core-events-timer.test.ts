import { describe, expect, it } from "vitest";

import {
  foldEvents,
  startHumanActivity,
  type ActivityEvent,
  type ActivityRecord
} from "../src/core";

function record(
  id: string,
  startedAt: string,
  endedAt?: string,
  trackType: ActivityRecord["trackType"] = "human_attention"
): ActivityRecord {
  return {
    id,
    title: id,
    source: "timer",
    startedAt,
    ...(endedAt === undefined ? {} : { endedAt }),
    timezone: "UTC",
    offsetMinutes: 0,
    deviceId: "device-a",
    trackType,
    actor: trackType === "delegated_ai" ? "agent" : "human",
    deleted: false,
    revision: 0,
    updatedAt: startedAt
  };
}

describe("event folding", () => {
  it("folds deterministically and surfaces concurrent base-revision edits", () => {
    const start: ActivityEvent = {
      schemaVersion: 1,
      eventId: "start",
      occurredAt: "2026-07-13T08:00:00.000Z",
      observedAt: "2026-07-13T08:00:00.000Z",
      deviceId: "a",
      actor: "human",
      trackType: "human_attention",
      kind: "activity.started",
      correlation: { activityId: "activity" },
      payload: {
        activity: {
          title: "Deep work",
          source: "timer",
          startedAt: "2026-07-13T08:00:00.000Z",
          timezone: "UTC",
          offsetMinutes: 0
        }
      }
    };
    const firstEnd: ActivityEvent = {
      ...start,
      eventId: "end-a",
      occurredAt: "2026-07-13T10:00:00.000Z",
      observedAt: "2026-07-13T10:00:00.000Z",
      kind: "activity.ended",
      payload: { endedAt: "2026-07-13T10:00:00.000Z", baseRevision: 0 }
    };
    const concurrentEnd: ActivityEvent = {
      ...firstEnd,
      eventId: "end-b",
      deviceId: "b",
      payload: { endedAt: "2026-07-13T11:00:00.000Z", baseRevision: 0 }
    };

    const folded = foldEvents([concurrentEnd, start, firstEnd, start]);

    expect(folded.activities[0]).toMatchObject({
      id: "activity",
      endedAt: "2026-07-13T10:00:00.000Z",
      revision: 1
    });
    expect(folded.conflicts).toHaveLength(1);
    expect(folded.conflicts[0]?.kind).toBe("revision_conflict");
    expect(folded.duplicateEventIds).toEqual(["start"]);
  });
});

describe("human timer", () => {
  it("switches foreground attention without stopping concurrent delegated AI", () => {
    const ids = ["new-activity", "end-event", "start-event"];
    const transition = startHumanActivity(
      [
        record("human-old", "2026-07-13T08:00:00.000Z"),
        record("agent-run", "2026-07-13T08:30:00.000Z", undefined, "delegated_ai")
      ],
      { title: "Review agent output", at: "2026-07-13T09:00:00.000Z" },
      { deviceId: "device-a", timeZone: "UTC", id: () => ids.shift() ?? "extra" }
    );

    expect(transition.stoppedActivityIds).toEqual(["human-old"]);
    expect(transition.activityId).toBe("end-event");
    expect(transition.events).toHaveLength(2);
    expect(transition.events[0]).toMatchObject({
      kind: "activity.ended",
      correlation: { activityId: "human-old" }
    });
    expect(transition.events[1]).toMatchObject({
      kind: "activity.started",
      correlation: { activityId: "end-event" }
    });
    expect(
      transition.events.some((event) => event.correlation?.activityId === "agent-run")
    ).toBe(false);
  });
});

describe("activity revision clearing", () => {
  it("removes optional fields explicitly instead of losing undefined in JSON", () => {
    const started: ActivityEvent = {
      schemaVersion: 1,
      eventId: "clear-start",
      occurredAt: "2026-07-13T08:00:00.000Z",
      observedAt: "2026-07-13T08:00:00.000Z",
      deviceId: "device-a",
      actor: "human",
      trackType: "human_attention",
      kind: "activity.started",
      correlation: { activityId: "clear-activity" },
      payload: {
        activity: {
          title: "Classified work",
          source: "manual",
          startedAt: "2026-07-13T08:00:00.000Z",
          endedAt: "2026-07-13T09:00:00.000Z",
          timezone: "UTC",
          offsetMinutes: 0,
          bucketId: "old-bucket",
          role: "direct",
          notes: "old note"
        }
      }
    };
    const revised: ActivityEvent = {
      ...started,
      eventId: "clear-revision",
      occurredAt: "2026-07-13T10:00:00.000Z",
      observedAt: "2026-07-13T10:00:00.000Z",
      kind: "activity.revised",
      payload: {
        changes: { title: "Unclassified work" },
        clearFields: ["bucketId", "role", "notes"],
        baseRevision: 0
      }
    };

    const folded = foldEvents([started, revised]);
    const result = folded.activities[0];

    expect(result).toMatchObject({ title: "Unclassified work", revision: 1 });
    expect(result).not.toHaveProperty("bucketId");
    expect(result).not.toHaveProperty("role");
    expect(result).not.toHaveProperty("notes");
    expect(folded.conflicts).toHaveLength(0);
  });
});
