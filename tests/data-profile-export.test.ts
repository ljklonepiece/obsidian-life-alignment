import { describe, expect, it } from "vitest";
import type { ActivityEvent, AlignmentProfile } from "../src/core/types";
import {
  EventExportService,
  serializeEventExportCsv
} from "../src/data/export-service";
import type { EventLoadResult } from "../src/data/event-store";
import { ProfileStore, selectEffectiveProfile } from "../src/data/profile-store";
import { MemoryVaultAdapter } from "./data-test-utils";

const PROFILES_PATH = "05-Journals/06-time-alignment/profiles.json";

describe("ProfileStore", () => {
  it("round-trips sorted effective-dated profiles", async () => {
    const adapter = new MemoryVaultAdapter();
    const store = new ProfileStore(adapter, {
      profilesPath: PROFILES_PATH,
      now: () => new Date("2026-07-15T12:00:00.000Z")
    });
    const later = profile("later", "2026-08-01T00:00:00.000Z");
    const earlier = profile("earlier", "2026-07-01T00:00:00.000Z");

    const saved = await store.save([later, earlier]);
    const loaded = await store.load();

    expect(saved.profiles.map(({ id }) => id)).toEqual(["earlier", "later"]);
    expect(loaded.diagnostic).toBeUndefined();
    expect(loaded.document).toEqual(saved);
    expect(selectEffectiveProfile(saved.profiles, "2026-07-20T00:00:00Z")?.id).toBe(
      "earlier"
    );
  });

  it("returns malformed profile content for recovery and refuses add", async () => {
    const adapter = new MemoryVaultAdapter();
    adapter.seedFile(PROFILES_PATH, "{broken");
    const store = new ProfileStore(adapter, { profilesPath: PROFILES_PATH });

    const loaded = await store.load();

    expect(loaded.diagnostic).toMatchObject({
      kind: "malformed_json",
      rawContent: "{broken"
    });
    await expect(store.add(profile("new", "2026-07-15T00:00:00Z"))).rejects.toThrow(
      "Cannot add a profile"
    );
    expect(adapter.files.get(PROFILES_PATH)).toBe("{broken");
  });
});

describe("EventExportService", () => {
  it("exports valid events and malformed source lines to JSON and CSV", async () => {
    const adapter = new MemoryVaultAdapter();
    const value = event();
    const loaded: EventLoadResult = {
      events: [value],
      locatedEvents: [
        {
          event: value,
          source: { path: "records/day.jsonl", lineNumber: 1 }
        }
      ],
      diagnostics: [
        {
          kind: "malformed_json",
          path: "records/day.jsonl",
          lineNumber: 2,
          rawLine: "=unsafe",
          message: "Bad JSON"
        }
      ],
      files: ["records/day.jsonl"]
    };
    const service = new EventExportService(adapter);

    const result = await service.write(
      "06-One-Week-Memory/exports/week.json",
      "json",
      loaded,
      { generatedAt: "2026-07-15T12:00:00.000Z" }
    );

    expect(result).toMatchObject({
      disposition: "created",
      eventCount: 1,
      diagnosticCount: 1
    });
    const json = adapter.files.get(result.path) ?? "";
    expect(JSON.parse(json)).toMatchObject({
      exportFormat: "life-alignment-events",
      events: [{ event: { eventId: "event-1" } }],
      diagnostics: [{ rawLine: "=unsafe" }]
    });

    const csv = serializeEventExportCsv({
      exportFormat: "life-alignment-events",
      exportVersion: 1,
      generatedAt: "2026-07-15T12:00:00.000Z",
      events: [{ event: value }],
      diagnostics: loaded.diagnostics
    });
    expect(csv).toContain('"diagnostic"');
    expect(csv).toContain('"\'=unsafe"');
  });
});

function profile(id: string, effectiveFrom: string): AlignmentProfile {
  return {
    id,
    label: id,
    effectiveFrom,
    buckets: [
      {
        id: "path-1",
        label: "Frontier technology",
        kind: "red_dot",
        targetKind: "minimum",
        weeklyTargetMinutes: 300,
        priority: true,
        active: true
      }
    ]
  };
}

function event(): ActivityEvent {
  return {
    schemaVersion: 1,
    eventId: "event-1",
    occurredAt: "2026-07-15T08:00:00+08:00",
    observedAt: "2026-07-15T08:00:00+08:00",
    deviceId: "phone",
    actor: "human",
    trackType: "human_attention",
    kind: "activity.started",
    payload: { title: "Deep work" }
  };
}
