import { describe, expect, it } from "vitest";

import {
  activeHumanActivities,
  activeParallelActivities,
  deleteActivityRecording,
  foldEvents,
  startHumanActivity,
  startParallelActivity,
  stopParallelActivity
} from "../src/core";

function idSequence(...values: string[]): () => string {
  let index = 0;
  return () => values[index++] ?? `unexpected-id-${String(index)}`;
}

describe("workstream recording deletion", () => {
  it("deletes an active delegated workstream and ends but preserves linked focus", () => {
    const workstream = startParallelActivity(
      [],
      {
        title: "Agent A",
        trackType: "delegated_ai",
        startedAt: "2026-07-17T08:00:00.000Z"
      },
      {
        deviceId: "device-a",
        timeZone: "UTC",
        now: () => new Date("2026-07-17T08:00:00.000Z"),
        id: idSequence("agent-a", "agent-a-start")
      }
    );
    const focus = startHumanActivity(
      foldEvents(workstream.events).activities,
      {
        title: "Agent A",
        at: "2026-07-17T08:05:00.000Z",
        activityId: "focus-a",
        workstreamId: "agent-a",
        aiAssisted: true
      },
      {
        deviceId: "device-a",
        timeZone: "UTC",
        id: idSequence("focus-a-start")
      }
    );
    const beforeDelete = [...workstream.events, ...focus.events];
    const deletion = deleteActivityRecording(
      foldEvents(beforeDelete).activities,
      "agent-a",
      {
        deviceId: "device-a",
        timeZone: "UTC",
        id: idSequence("focus-a-end", "agent-a-delete")
      },
      "2026-07-17T08:10:00.000Z"
    );

    expect(deletion.stoppedActivityIds).toEqual(["focus-a"]);
    expect(deletion.events).toHaveLength(2);
    expect(deletion.events[0]).toMatchObject({
      kind: "activity.ended",
      actor: "human",
      trackType: "human_attention",
      correlation: { activityId: "focus-a", workstreamId: "agent-a" }
    });
    expect(deletion.events[1]).toMatchObject({
      kind: "activity.deleted",
      actor: "agent",
      trackType: "delegated_ai",
      correlation: { activityId: "agent-a", workstreamId: "agent-a" },
      payload: { baseRevision: 0 }
    });

    const folded = foldEvents([
      ...deletion.events,
      ...[...beforeDelete].reverse()
    ]);
    expect(folded.conflicts).toEqual([]);
    expect(activeParallelActivities(folded.activities)).toEqual([]);
    expect(activeHumanActivities(folded.activities)).toEqual([]);
    expect(folded.activities.find(({ id }) => id === "agent-a")).toMatchObject({
      deleted: true,
      revision: 1
    });
    expect(folded.activities.find(({ id }) => id === "focus-a")).toMatchObject({
      deleted: false,
      workstreamId: "agent-a",
      endedAt: "2026-07-17T08:10:00.000Z"
    });
  });

  it("deletes a completed workstream using its latest revision", () => {
    const workstream = startParallelActivity(
      [],
      {
        title: "Agent B",
        trackType: "delegated_ai",
        startedAt: "2026-07-17T09:00:00.000Z"
      },
      {
        deviceId: "device-a",
        timeZone: "UTC",
        id: idSequence("agent-b", "agent-b-start")
      }
    );
    const stopped = stopParallelActivity(
      foldEvents(workstream.events).activities,
      "agent-b",
      {
        deviceId: "device-a",
        timeZone: "UTC",
        id: idSequence("agent-b-end")
      },
      "2026-07-17T09:30:00.000Z"
    );
    const recorded = [...workstream.events, ...stopped.events];
    const deletion = deleteActivityRecording(
      foldEvents(recorded).activities,
      "agent-b",
      {
        deviceId: "device-a",
        timeZone: "UTC",
        id: idSequence("agent-b-delete")
      },
      "2026-07-17T10:00:00.000Z"
    );

    expect(deletion.stoppedActivityIds).toEqual([]);
    expect(deletion.events).toHaveLength(1);
    expect(deletion.events[0]).toMatchObject({
      kind: "activity.deleted",
      actor: "agent",
      trackType: "delegated_ai",
      correlation: { activityId: "agent-b", workstreamId: "agent-b" },
      payload: { baseRevision: 1 }
    });

    const folded = foldEvents([...recorded, ...deletion.events].reverse());
    expect(folded.conflicts).toEqual([]);
    expect(folded.activities.find(({ id }) => id === "agent-b")).toMatchObject({
      endedAt: "2026-07-17T09:30:00.000Z",
      deleted: true,
      revision: 2
    });
  });

  it("rejects missing IDs, deleted records, and deletion before the latest update", () => {
    const workstream = startParallelActivity(
      [],
      {
        title: "Agent C",
        trackType: "delegated_ai",
        startedAt: "2026-07-17T11:00:00.000Z"
      },
      {
        deviceId: "device-a",
        timeZone: "UTC",
        id: idSequence("agent-c", "agent-c-start")
      }
    );
    const records = foldEvents(workstream.events).activities;
    const environment = { deviceId: "device-a", timeZone: "UTC" };

    expect(() =>
      deleteActivityRecording(records, "", environment)
    ).toThrow("ID is required");
    expect(() =>
      deleteActivityRecording(records, "missing", environment)
    ).toThrow("No activity exists");
    expect(() =>
      deleteActivityRecording(
        records,
        "agent-c",
        environment,
        "2026-07-17T10:59:59.000Z"
      )
    ).toThrow(RangeError);

    const deletedRecord = { ...records[0], deleted: true };
    expect(() =>
      deleteActivityRecording([deletedRecord], "agent-c", environment)
    ).toThrow("No activity exists");
  });
});
