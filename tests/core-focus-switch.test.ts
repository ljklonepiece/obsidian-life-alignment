import { describe, expect, it } from "vitest";

import {
  activeParallelActivities,
  foldEvents,
  startHumanActivity,
  startParallelActivity
} from "../src/core";

function idSequence(...values: string[]): () => string {
  let index = 0;
  return () => values[index++] ?? `unexpected-id-${String(index)}`;
}

describe("parallel workstream focus switching", () => {
  it("moves one human-attention focus A to B to A while both agents stay open", () => {
    const agentA = startParallelActivity(
      [],
      {
        title: "Agent A",
        trackType: "delegated_ai",
        startedAt: "2026-07-16T08:00:00.000Z"
      },
      {
        deviceId: "device-a",
        timeZone: "UTC",
        now: () => new Date("2026-07-16T08:00:01.000Z"),
        id: idSequence("agent-a", "agent-a-start")
      }
    );
    const agentB = startParallelActivity(
      foldEvents(agentA.events).activities,
      {
        title: "Agent B",
        trackType: "delegated_ai",
        startedAt: "2026-07-16T08:02:00.000Z"
      },
      {
        deviceId: "device-a",
        timeZone: "UTC",
        now: () => new Date("2026-07-16T08:02:01.000Z"),
        id: idSequence("agent-b", "agent-b-start")
      }
    );
    const workstreamEvents = [...agentA.events, ...agentB.events];

    const focusA = startHumanActivity(
      foldEvents(workstreamEvents).activities,
      {
        title: "Agent A",
        at: "2026-07-16T08:05:00.000Z",
        activityId: "focus-a-1",
        workstreamId: "agent-a",
        aiAssisted: true
      },
      {
        deviceId: "device-a",
        timeZone: "UTC",
        id: idSequence("focus-a-1-start")
      }
    );
    const afterFocusA = [...workstreamEvents, ...focusA.events];

    const focusB = startHumanActivity(
      foldEvents(afterFocusA).activities,
      {
        title: "Agent B",
        at: "2026-07-16T08:10:00.000Z",
        activityId: "focus-b-1",
        workstreamId: "agent-b",
        aiAssisted: true
      },
      {
        deviceId: "device-a",
        timeZone: "UTC",
        id: idSequence("focus-a-1-end", "focus-b-1-start")
      }
    );
    expect(focusB.events[0]).toMatchObject({
      kind: "activity.ended",
      correlation: {
        activityId: "focus-a-1",
        workstreamId: "agent-a"
      }
    });
    expect(focusB.events[1]).toMatchObject({
      kind: "activity.started",
      correlation: {
        activityId: "focus-b-1",
        workstreamId: "agent-b"
      }
    });
    const afterFocusB = [...afterFocusA, ...focusB.events];

    const focusAAgain = startHumanActivity(
      foldEvents(afterFocusB).activities,
      {
        title: "Agent A",
        at: "2026-07-16T08:15:00.000Z",
        activityId: "focus-a-2",
        workstreamId: "agent-a",
        aiAssisted: true
      },
      {
        deviceId: "device-a",
        timeZone: "UTC",
        id: idSequence("focus-b-1-end", "focus-a-2-start")
      }
    );

    const folded = foldEvents([
      ...focusAAgain.events,
      ...[...afterFocusB].reverse()
    ]);
    expect(folded.conflicts).toEqual([]);
    expect(
      activeParallelActivities(folded.activities).map(({ id }) => id)
    ).toEqual(["agent-a", "agent-b"]);

    const focusAFirst = folded.activities.find(({ id }) => id === "focus-a-1");
    const focusBRecord = folded.activities.find(({ id }) => id === "focus-b-1");
    const focusASecond = folded.activities.find(({ id }) => id === "focus-a-2");
    expect(focusAFirst).toMatchObject({
      workstreamId: "agent-a",
      endedAt: "2026-07-16T08:10:00.000Z"
    });
    expect(focusBRecord).toMatchObject({
      workstreamId: "agent-b",
      endedAt: "2026-07-16T08:15:00.000Z"
    });
    expect(focusASecond).toMatchObject({
      workstreamId: "agent-a"
    });
    expect(focusASecond).not.toHaveProperty("endedAt");
    expect(
      folded.activities.filter(
        (activity) =>
          activity.actor === "human" &&
          activity.trackType === "human_attention" &&
          activity.endedAt === undefined
      ).map(({ id }) => id)
    ).toEqual(["focus-a-2"]);
  });
});
