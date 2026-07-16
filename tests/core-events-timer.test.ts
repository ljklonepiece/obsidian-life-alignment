import { describe, expect, it } from "vitest";

import {
  activeParallelActivities,
  foldEvents,
  startHumanActivity,
  startParallelActivity,
  stopHumanActivity,
  stopParallelActivity,
  type ActivityEvent,
  type ActivityRecord
} from "../src/core";

function actorForTrack(
  trackType: ActivityRecord["trackType"]
): ActivityRecord["actor"] {
  if (trackType === "delegated_ai") return "agent";
  if (trackType === "ambient") return "tool";
  return "human";
}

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
    actor: actorForTrack(trackType),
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
describe("parallel timer lifecycle", () => {
  it("starts, folds, and stops concurrent tracks without coupling them to human attention", () => {
    const humanEventIds = ["human-start-event"];
    const humanStart = startHumanActivity(
      [],
      {
        title: "Foreground focus",
        at: "2026-07-13T08:00:00.000Z",
        activityId: "human-focus"
      },
      {
        deviceId: "device-a",
        timeZone: "UTC",
        id: () => humanEventIds.shift() ?? "unexpected-human-start-id"
      }
    );
    const humanRecords = foldEvents(humanStart.events).activities;

    const agentOneIds = ["agent-one", "agent-one-start-event"];
    const agentOne = startParallelActivity(
      humanRecords,
      {
        title: "Agent one",
        trackType: "delegated_ai",
        startedAt: "2026-07-13T08:10:00.000Z"
      },
      {
        deviceId: "device-a",
        timeZone: "UTC",
        now: () => new Date("2026-07-13T08:11:00.000Z"),
        id: () => agentOneIds.shift() ?? "unexpected-agent-one-id"
      }
    );
    const recordsAfterAgentOne = foldEvents([
      ...humanStart.events,
      ...agentOne.events
    ]).activities;

    const agentTwoIds = ["agent-two", "agent-two-start-event"];
    const agentTwo = startParallelActivity(
      recordsAfterAgentOne,
      {
        title: "Agent two",
        trackType: "delegated_ai",
        startedAt: "2026-07-13T08:30:00.000Z"
      },
      {
        deviceId: "device-a",
        timeZone: "UTC",
        now: () => new Date("2026-07-13T08:31:00.000Z"),
        id: () => agentTwoIds.shift() ?? "unexpected-agent-two-id"
      }
    );
    const recordsAfterAgentTwo = foldEvents([
      ...humanStart.events,
      ...agentOne.events,
      ...agentTwo.events
    ]).activities;

    const ambientIds = ["ambient-one", "ambient-one-start-event"];
    const ambient = startParallelActivity(
      recordsAfterAgentTwo,
      {
        title: "Ambient build watcher",
        trackType: "ambient",
        startedAt: "2026-07-13T08:20:00.000Z"
      },
      {
        deviceId: "device-a",
        timeZone: "UTC",
        now: () => new Date("2026-07-13T08:21:00.000Z"),
        id: () => ambientIds.shift() ?? "unexpected-ambient-id"
      }
    );

    for (const transition of [agentOne, agentTwo, ambient]) {
      expect(transition.stoppedActivityIds).toEqual([]);
      expect(transition.events).toHaveLength(1);
      expect(transition.events[0]?.kind).toBe("activity.started");
    }
    expect(agentOne.events[0]).toMatchObject({
      eventId: "agent-one-start-event",
      actor: "agent",
      trackType: "delegated_ai",
      correlation: {
        activityId: "agent-one",
        workstreamId: "agent-one"
      }
    });
    expect(agentTwo.events[0]).toMatchObject({
      eventId: "agent-two-start-event",
      actor: "agent",
      trackType: "delegated_ai",
      correlation: {
        activityId: "agent-two",
        workstreamId: "agent-two"
      }
    });
    expect(ambient.events[0]).toMatchObject({
      eventId: "ambient-one-start-event",
      actor: "tool",
      trackType: "ambient",
      correlation: {
        activityId: "ambient-one",
        workstreamId: "ambient-one"
      }
    });

    const startEvents = [
      ...humanStart.events,
      ...agentOne.events,
      ...agentTwo.events,
      ...ambient.events
    ];
    const foldedStarts = foldEvents([...startEvents].reverse());
    expect(foldedStarts.conflicts).toEqual([]);
    expect(foldedStarts.duplicateEventIds).toEqual([]);
    expect(foldedStarts.activities).toHaveLength(4);
    expect(activeParallelActivities(foldedStarts.activities).map(({ id }) => id)).toEqual([
      "agent-one",
      "ambient-one",
      "agent-two"
    ]);
    expect(
      foldedStarts.activities.find(({ id }) => id === "human-focus")?.endedAt
    ).toBeUndefined();

    const agentStopIds = ["agent-one-end-event"];
    const agentStop = stopParallelActivity(
      foldedStarts.activities,
      "agent-one",
      {
        deviceId: "device-a",
        timeZone: "UTC",
        id: () => agentStopIds.shift() ?? "unexpected-agent-stop-id"
      },
      "2026-07-13T09:00:00.000Z"
    );
    expect(agentStop.stoppedActivityIds).toEqual(["agent-one"]);
    expect(agentStop.events).toHaveLength(1);
    expect(agentStop.events[0]).toMatchObject({
      eventId: "agent-one-end-event",
      actor: "agent",
      trackType: "delegated_ai",
      correlation: {
        activityId: "agent-one",
        workstreamId: "agent-one"
      },
      payload: {
        endedAt: "2026-07-13T09:00:00.000Z",
        baseRevision: 0
      }
    });

    const eventsAfterAgentStop = [...startEvents, ...agentStop.events];
    const foldedAgentStop = foldEvents([
      ...agentStop.events,
      ...[...startEvents].reverse()
    ]);
    expect(foldedAgentStop.conflicts).toEqual([]);
    expect(foldedAgentStop.duplicateEventIds).toEqual([]);
    expect(
      foldedAgentStop.activities.find(({ id }) => id === "agent-one")
    ).toMatchObject({
      endedAt: "2026-07-13T09:00:00.000Z",
      revision: 1
    });
    expect(
      activeParallelActivities(foldedAgentStop.activities).map(({ id }) => id)
    ).toEqual(["ambient-one", "agent-two"]);
    expect(
      foldedAgentStop.activities.find(({ id }) => id === "human-focus")?.endedAt
    ).toBeUndefined();

    const humanSwitchIds = ["human-focus-end-event", "human-next-start-event"];
    const humanSwitch = startHumanActivity(
      foldedAgentStop.activities,
      {
        title: "Review outputs",
        at: "2026-07-13T09:15:00.000Z",
        activityId: "human-next"
      },
      {
        deviceId: "device-a",
        timeZone: "UTC",
        id: () => humanSwitchIds.shift() ?? "unexpected-human-switch-id"
      }
    );
    expect(humanSwitch.stoppedActivityIds).toEqual(["human-focus"]);
    expect(
      humanSwitch.events.some(({ correlation }) =>
        correlation?.activityId === "agent-two" ||
        correlation?.activityId === "ambient-one"
      )
    ).toBe(false);

    const eventsAfterSwitch = [...eventsAfterAgentStop, ...humanSwitch.events];
    const foldedSwitch = foldEvents([...eventsAfterSwitch].reverse());
    expect(foldedSwitch.conflicts).toEqual([]);
    expect(foldedSwitch.duplicateEventIds).toEqual([]);
    expect(activeParallelActivities(foldedSwitch.activities).map(({ id }) => id)).toEqual([
      "ambient-one",
      "agent-two"
    ]);

    const humanStopIds = ["human-next-end-event"];
    const humanStop = stopHumanActivity(
      foldedSwitch.activities,
      {
        deviceId: "device-a",
        timeZone: "UTC",
        id: () => humanStopIds.shift() ?? "unexpected-human-stop-id"
      },
      "2026-07-13T09:30:00.000Z"
    );
    expect(humanStop.stoppedActivityIds).toEqual(["human-next"]);
    expect(humanStop.events).toHaveLength(1);
    expect(humanStop.events[0]?.correlation?.activityId).toBe("human-next");

    const foldedHumanStop = foldEvents([
      ...humanStop.events,
      ...[...eventsAfterSwitch].reverse()
    ]);
    expect(foldedHumanStop.conflicts).toEqual([]);
    expect(foldedHumanStop.duplicateEventIds).toEqual([]);
    expect(
      activeParallelActivities(foldedHumanStop.activities).map(({ id }) => id)
    ).toEqual(["ambient-one", "agent-two"]);
  });

  it("rejects invalid IDs, inactive targets, and invalid stop times", () => {
    const records = [
      record("human-focus", "2026-07-13T08:00:00.000Z"),
      record("agent-active", "2026-07-13T09:00:00.000Z", undefined, "delegated_ai"),
      record(
        "agent-ended",
        "2026-07-13T07:00:00.000Z",
        "2026-07-13T08:00:00.000Z",
        "delegated_ai"
      )
    ];
    const environment = {
      deviceId: "device-a",
      timeZone: "UTC",
      id: () => "unused-stop-event"
    };

    expect(() =>
      stopParallelActivity(records, "", environment, "2026-07-13T10:00:00.000Z")
    ).toThrow("ID is required");
    expect(() =>
      stopParallelActivity(
        records,
        "missing",
        environment,
        "2026-07-13T10:00:00.000Z"
      )
    ).toThrow("No active parallel activity");
    expect(() =>
      stopParallelActivity(
        records,
        "human-focus",
        environment,
        "2026-07-13T10:00:00.000Z"
      )
    ).toThrow("No active parallel activity");
    expect(() =>
      stopParallelActivity(
        records,
        "agent-ended",
        environment,
        "2026-07-13T10:00:00.000Z"
      )
    ).toThrow("No active parallel activity");
    expect(() =>
      stopParallelActivity(
        records,
        "agent-active",
        environment,
        "2026-07-13T08:59:59.000Z"
      )
    ).toThrow(RangeError);
    expect(() =>
      stopParallelActivity(records, "agent-active", environment, "not-a-timestamp")
    ).toThrow(RangeError);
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
