import { describe, expect, it } from "vitest";
import type { ActivityEvent } from "../src/core/types";
import {
  EventMigrationRegistry,
  EventStore
} from "../src/data/event-store";
import { MemoryVaultAdapter } from "./data-test-utils";

const RECORDS = "05-Journals/06-time-alignment/records";

describe("EventStore", () => {
  it("serializes concurrent appends into a per-day, per-device JSONL shard", async () => {
    const adapter = new MemoryVaultAdapter();
    const store = new EventStore(adapter, {
      recordsFolder: RECORDS,
      deviceId: "phone/hk"
    });
    const first = event({ eventId: "event-1", occurredAt: "2026-07-15T08:00:00+08:00" });
    const second = event({ eventId: "event-2", occurredAt: "2026-07-15T09:00:00+08:00" });

    const paths = await Promise.all([store.append(first), store.append(second)]);

    expect(paths).toEqual([
      `${RECORDS}/2026/07/2026-07-15--phone_hk.jsonl`,
      `${RECORDS}/2026/07/2026-07-15--phone_hk.jsonl`
    ]);
    const stored = adapter.files.get(paths[0]) ?? "";
    expect(stored.trim().split("\n").map((line): unknown => JSON.parse(line) as unknown)).toEqual([
      first,
      second
    ]);
    expect(adapter.appendCalls).toHaveLength(1);
  });

  it("loads all device shards deterministically and retains malformed lines as diagnostics", async () => {
    const adapter = new MemoryVaultAdapter();
    const folder = `${RECORDS}/2026/07`;
    const later = event({
      eventId: "later",
      deviceId: "laptop",
      occurredAt: "2026-07-15T10:00:00+08:00"
    });
    const earlier = event({
      eventId: "earlier",
      occurredAt: "2026-07-15T09:00:00+08:00"
    });
    adapter.seedFile(
      `${folder}/2026-07-15--laptop.jsonl`,
      `${JSON.stringify(later)}\n{not-json}\n`
    );
    adapter.seedFile(
      `${folder}/2026-07-15--phone_hk.jsonl`,
      `${JSON.stringify(earlier)}\n`
    );
    const store = new EventStore(adapter, {
      recordsFolder: RECORDS,
      deviceId: "phone/hk"
    });

    const loaded = await store.loadDay("2026-07-15");

    expect(loaded.events.map(({ eventId }) => eventId)).toEqual(["earlier", "later"]);
    expect(loaded.diagnostics).toMatchObject([
      {
        kind: "malformed_json",
        lineNumber: 2,
        rawLine: "{not-json}"
      }
    ]);
    expect(loaded.files).toHaveLength(2);
  });

  it("uses explicit migrations and diagnoses unsupported schemas", async () => {
    const adapter = new MemoryVaultAdapter();
    const path = `${RECORDS}/2026/07/2026-07-15--phone.jsonl`;
    const oldEvent = {
      ...event({ eventId: "old", deviceId: "phone" }),
      schemaVersion: 0
    };
    delete (oldEvent as Partial<ActivityEvent>).observedAt;
    const futureEvent = {
      ...event({ eventId: "future", deviceId: "phone" }),
      schemaVersion: 9
    };
    adapter.seedFile(
      path,
      `${JSON.stringify(oldEvent)}\n${JSON.stringify(futureEvent)}\n`
    );
    const migrations = new EventMigrationRegistry(1, [
      {
        fromVersion: 0,
        toVersion: 1,
        migrate: (value) => ({
          ...value,
          schemaVersion: 1,
          observedAt: value.occurredAt
        })
      }
    ]);
    const store = new EventStore(adapter, {
      recordsFolder: RECORDS,
      deviceId: "phone",
      migrations
    });

    const loaded = await store.loadDay("2026-07-15");

    expect(loaded.events).toHaveLength(1);
    expect(loaded.events[0]?.eventId).toBe("old");
    expect(loaded.events[0]?.schemaVersion).toBe(1);
    expect(loaded.diagnostics).toMatchObject([
      { kind: "unsupported_schema", schemaVersion: 9 }
    ]);
  });

  it("loads an inclusive range across month folders", async () => {
    const adapter = new MemoryVaultAdapter();
    const july = event({
      eventId: "july",
      occurredAt: "2026-07-31T22:00:00+08:00"
    });
    const august = event({
      eventId: "august",
      occurredAt: "2026-08-01T08:00:00+08:00"
    });
    const outside = event({
      eventId: "outside",
      occurredAt: "2026-08-02T08:00:00+08:00"
    });
    adapter.seedFile(
      `${RECORDS}/2026/07/2026-07-31--phone_hk.jsonl`,
      `${JSON.stringify(july)}\n`
    );
    adapter.seedFile(
      `${RECORDS}/2026/08/2026-08-01--phone_hk.jsonl`,
      `${JSON.stringify(august)}\n`
    );
    adapter.seedFile(
      `${RECORDS}/2026/08/2026-08-02--phone_hk.jsonl`,
      `${JSON.stringify(outside)}\n`
    );
    const store = new EventStore(adapter, {
      recordsFolder: RECORDS,
      deviceId: "phone/hk"
    });

    const loaded = await store.loadRange("2026-07-31", "2026-08-01");

    expect(loaded.events.map(({ eventId }) => eventId)).toEqual(["july", "august"]);
  });
});

function event(overrides: Partial<ActivityEvent> = {}): ActivityEvent {
  return {
    schemaVersion: 1,
    eventId: "event",
    occurredAt: "2026-07-15T08:00:00+08:00",
    observedAt: "2026-07-15T08:00:00+08:00",
    deviceId: "phone/hk",
    actor: "human",
    trackType: "human_attention",
    kind: "activity.started",
    correlation: { activityId: "activity-1" },
    payload: { title: "Deep work" },
    ...overrides
  };
}
