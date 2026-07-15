import type { ActivityEvent } from "../core/types";
import type {
  EventDiagnostic,
  EventLoadResult,
  EventSourceLocation
} from "./event-store";
import {
  normalizeVaultPath,
  writeVaultFile,
  type VaultAdapterLike
} from "./vault-adapter";

export type ExportFormat = "json" | "csv";

export interface EventExportBundle {
  exportFormat: "life-alignment-events";
  exportVersion: 1;
  generatedAt: string;
  range?: {
    startDayKey: string;
    endDayKey: string;
  };
  events: Array<{
    source?: EventSourceLocation;
    event: ActivityEvent;
  }>;
  diagnostics: EventDiagnostic[];
}

export interface EventExportOptions {
  generatedAt?: string;
  startDayKey?: string;
  endDayKey?: string;
}

export interface EventExportWriteResult {
  path: string;
  format: ExportFormat;
  disposition: "created" | "updated";
  eventCount: number;
  diagnosticCount: number;
}

export class EventExportService {
  public constructor(private readonly adapter: VaultAdapterLike) {}

  public async write(
    path: string,
    format: ExportFormat,
    loaded: EventLoadResult,
    options: EventExportOptions = {}
  ): Promise<EventExportWriteResult> {
    const normalized = normalizeVaultPath(path);
    const expectedExtension = `.${format}`;
    if (!normalized.toLocaleLowerCase().endsWith(expectedExtension)) {
      throw new Error(`Export path must end in ${expectedExtension}`);
    }

    const bundle = buildEventExportBundle(loaded, options);
    const data = format === "json" ? serializeEventExportJson(bundle) : serializeEventExportCsv(bundle);
    const disposition = await writeVaultFile(this.adapter, normalized, data);
    return {
      path: normalized,
      format,
      disposition,
      eventCount: bundle.events.length,
      diagnosticCount: bundle.diagnostics.length
    };
  }
}

export function buildEventExportBundle(
  loaded: EventLoadResult,
  options: EventExportOptions = {}
): EventExportBundle {
  if ((options.startDayKey === undefined) !== (options.endDayKey === undefined)) {
    throw new Error("Export range requires both startDayKey and endDayKey");
  }

  const locationsByEvent = new Map<ActivityEvent, EventSourceLocation>();
  for (const located of loaded.locatedEvents) {
    locationsByEvent.set(located.event, located.source);
  }
  const range = options.startDayKey === undefined
    ? undefined
    : {
        startDayKey: options.startDayKey,
        endDayKey: options.endDayKey as string
      };

  return {
    exportFormat: "life-alignment-events",
    exportVersion: 1,
    generatedAt: options.generatedAt ?? new Date().toISOString(),
    range,
    events: loaded.events.map((event) => ({
      source: locationsByEvent.get(event),
      event
    })),
    diagnostics: loaded.diagnostics.map((entry) => ({ ...entry }))
  };
}

export function serializeEventExportJson(bundle: EventExportBundle): string {
  return `${JSON.stringify(bundle, undefined, 2)}\n`;
}

export function serializeEventExportCsv(bundle: EventExportBundle): string {
  const columns = [
    "record_type",
    "source_path",
    "line_number",
    "schema_version",
    "event_id",
    "occurred_at",
    "observed_at",
    "device_id",
    "actor",
    "track_type",
    "event_kind",
    "activity_id",
    "workstream_id",
    "profile_id",
    "bucket_id",
    "role",
    "project_ref",
    "payload_json",
    "diagnostic_kind",
    "diagnostic_message",
    "raw_line"
  ] as const;
  const rows: string[][] = [Array.from(columns)];

  for (const entry of bundle.events) {
    const event = entry.event;
    rows.push([
      "event",
      entry.source?.path ?? "",
      entry.source === undefined ? "" : String(entry.source.lineNumber),
      String(event.schemaVersion),
      event.eventId,
      event.occurredAt,
      event.observedAt,
      event.deviceId,
      event.actor,
      event.trackType,
      event.kind,
      event.correlation?.activityId ?? "",
      event.correlation?.workstreamId ?? "",
      event.context?.profileId ?? "",
      event.context?.bucketId ?? "",
      event.context?.role ?? "",
      event.context?.projectRef ?? "",
      JSON.stringify(event.payload),
      "",
      "",
      ""
    ]);
  }

  for (const entry of bundle.diagnostics) {
    rows.push([
      "diagnostic",
      entry.path,
      String(entry.lineNumber),
      entry.schemaVersion === undefined ? "" : String(entry.schemaVersion),
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      entry.kind,
      entry.message,
      entry.rawLine
    ]);
  }

  return `${rows.map((row) => row.map(escapeCsvCell).join(",")).join("\r\n")}\r\n`;
}

function escapeCsvCell(value: string): string {
  const protectedValue = /^[=+@-]/u.test(value) ? `'${value}` : value;
  return `"${protectedValue.replace(/"/gu, '""')}"`;
}
