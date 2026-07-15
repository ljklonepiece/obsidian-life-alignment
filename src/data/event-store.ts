import { SCHEMA_VERSION } from "../core/types";
import type { ActivityEvent, EventKind } from "../core/types";
import {
  ensureVaultFolder,
  normalizeVaultPath,
  type VaultAdapterLike
} from "./vault-adapter";

const EVENT_KINDS: ReadonlySet<string> = new Set<EventKind>([
  "day.started",
  "day.ended",
  "activity.started",
  "activity.ended",
  "activity.revised",
  "activity.deleted",
  "outcome.assessed",
  "understanding.recorded"
]);

export type EventDiagnosticKind =
  | "malformed_json"
  | "invalid_event"
  | "unsupported_schema"
  | "migration_failed";

export interface EventDiagnostic {
  kind: EventDiagnosticKind;
  path: string;
  lineNumber: number;
  rawLine: string;
  message: string;
  schemaVersion?: number;
}

export interface EventSourceLocation {
  path: string;
  lineNumber: number;
}

export interface LoadedEvent {
  event: ActivityEvent;
  source: EventSourceLocation;
}

export interface EventLoadResult {
  events: ActivityEvent[];
  locatedEvents: LoadedEvent[];
  diagnostics: EventDiagnostic[];
  files: string[];
}

export interface EventMigration {
  fromVersion: number;
  toVersion: number;
  migrate(value: Readonly<Record<string, unknown>>): Record<string, unknown>;
}

export class EventMigrationRegistry {
  private readonly migrations = new Map<number, EventMigration>();

  public constructor(
    private readonly currentVersion: number = SCHEMA_VERSION,
    migrations: readonly EventMigration[] = []
  ) {
    for (const migration of migrations) {
      this.register(migration);
    }
  }

  public register(migration: EventMigration): void {
    if (migration.toVersion !== migration.fromVersion + 1) {
      throw new Error("Event migrations must advance exactly one schema version");
    }
    if (migration.toVersion > this.currentVersion) {
      throw new Error("Event migration cannot target a future schema version");
    }
    if (this.migrations.has(migration.fromVersion)) {
      throw new Error(
        `An event migration from schema ${migration.fromVersion} is already registered`
      );
    }
    this.migrations.set(migration.fromVersion, migration);
  }

  public migrate(value: Readonly<Record<string, unknown>>): Record<string, unknown> {
    const schemaVersion = value.schemaVersion;
    if (!Number.isInteger(schemaVersion) || (schemaVersion as number) < 0) {
      throw new Error("schemaVersion must be a non-negative integer");
    }

    let migrated: Record<string, unknown> = { ...value };
    let version = schemaVersion as number;
    if (version > this.currentVersion) {
      throw new UnsupportedSchemaError(version, this.currentVersion);
    }

    while (version < this.currentVersion) {
      const migration = this.migrations.get(version);
      if (migration === undefined) {
        throw new UnsupportedSchemaError(version, this.currentVersion);
      }
      migrated = migration.migrate(migrated);
      if (migrated.schemaVersion !== migration.toVersion) {
        throw new Error(
          `Migration ${migration.fromVersion}->${migration.toVersion} did not set schemaVersion`
        );
      }
      version = migration.toVersion;
    }

    return migrated;
  }
}

export class UnsupportedSchemaError extends Error {
  public constructor(
    public readonly foundVersion: number,
    public readonly supportedVersion: number
  ) {
    super(
      `Unsupported event schema ${foundVersion}; current schema is ${supportedVersion}`
    );
    this.name = "UnsupportedSchemaError";
  }
}

export interface EventStoreConfig {
  recordsFolder: string;
  deviceId: string;
  migrations?: EventMigrationRegistry;
}

export class EventStore {
  private readonly recordsFolder: string;
  private readonly deviceId: string;
  private readonly migrations: EventMigrationRegistry;
  private writeQueue: Promise<void> = Promise.resolve();

  public constructor(
    private readonly adapter: VaultAdapterLike,
    config: EventStoreConfig
  ) {
    this.recordsFolder = normalizeVaultPath(config.recordsFolder);
    this.deviceId = config.deviceId;
    this.migrations = config.migrations ?? new EventMigrationRegistry();
    if (this.recordsFolder.length === 0) {
      throw new Error("recordsFolder is required");
    }
    sanitizeDeviceId(this.deviceId);
  }

  public pathFor(dayKey: string, deviceId: string = this.deviceId): string {
    assertDayKey(dayKey);
    const [year, month] = dayKey.split("-");
    return `${this.recordsFolder}/${year}/${month}/${dayKey}--${sanitizeDeviceId(deviceId)}.jsonl`;
  }

  public append(event: ActivityEvent, dayKey?: string): Promise<string> {
    assertWritableEvent(event, this.deviceId);
    const destination = this.pathFor(dayKey ?? deriveEventDayKey(event), event.deviceId);

    return this.enqueueWrite(async () => {
      await ensureVaultFolder(this.adapter, destination.slice(0, destination.lastIndexOf("/")));
      const line = `${JSON.stringify(event)}\n`;
      if (await this.adapter.exists(destination)) {
        await this.adapter.append(destination, line);
      } else {
        await this.adapter.write(destination, line);
      }
      return destination;
    });
  }

  public appendMany(
    entries: readonly { event: ActivityEvent; dayKey?: string }[]
  ): Promise<string[]> {
    for (const entry of entries) {
      assertWritableEvent(entry.event, this.deviceId);
      if (entry.dayKey !== undefined) {
        assertDayKey(entry.dayKey);
      }
    }

    return this.enqueueWrite(async () => {
      const paths: string[] = [];
      for (const entry of entries) {
        const destination = this.pathFor(
          entry.dayKey ?? deriveEventDayKey(entry.event),
          entry.event.deviceId
        );
        await ensureVaultFolder(
          this.adapter,
          destination.slice(0, destination.lastIndexOf("/"))
        );
        const line = `${JSON.stringify(entry.event)}\n`;
        if (await this.adapter.exists(destination)) {
          await this.adapter.append(destination, line);
        } else {
          await this.adapter.write(destination, line);
        }
        paths.push(destination);
      }
      return paths;
    });
  }

  public async loadDay(dayKey: string): Promise<EventLoadResult> {
    assertDayKey(dayKey);
    await this.writeQueue;
    const [year, month] = dayKey.split("-");
    const folder = `${this.recordsFolder}/${year}/${month}`;
    if (!(await this.adapter.exists(folder))) {
      return emptyLoadResult();
    }

    const listing = await this.adapter.list(folder);
    const prefix = `${dayKey}--`;
    const paths = listing.files
      .map(normalizeVaultPath)
      .filter((path) => fileName(path).startsWith(prefix) && path.endsWith(".jsonl"))
      .sort((left, right) => left.localeCompare(right));

    return this.loadFiles(paths);
  }

  public async loadRange(
    startDayKey: string,
    endDayKey: string
  ): Promise<EventLoadResult> {
    assertDayKey(startDayKey);
    assertDayKey(endDayKey);
    if (startDayKey > endDayKey) {
      throw new Error("startDayKey must not be after endDayKey");
    }

    await this.writeQueue;
    const paths = new Set<string>();
    const listedMonths = new Set<string>();
    for (const dayKey of enumerateDayKeys(startDayKey, endDayKey)) {
      const month = dayKey.slice(0, 7);
      if (listedMonths.has(month)) {
        continue;
      }
      listedMonths.add(month);
      const [year, monthNumber] = month.split("-");
      const folder = `${this.recordsFolder}/${year}/${monthNumber}`;
      if (!(await this.adapter.exists(folder))) {
        continue;
      }
      const listing = await this.adapter.list(folder);
      for (const listedPath of listing.files) {
        const path = normalizeVaultPath(listedPath);
        const match = /(?:^|\/)(\d{4}-\d{2}-\d{2})--[^/]+\.jsonl$/u.exec(path);
        const day = match?.[1];
        if (day !== undefined && day >= startDayKey && day <= endDayKey) {
          paths.add(path);
        }
      }
    }

    return this.loadFiles([...paths].sort((left, right) => left.localeCompare(right)));
  }

  public async loadFile(path: string): Promise<EventLoadResult> {
    await this.writeQueue;
    const normalized = normalizeVaultPath(path);
    if (!(await this.adapter.exists(normalized))) {
      return emptyLoadResult();
    }
    return this.loadFiles([normalized]);
  }

  private async loadFiles(paths: readonly string[]): Promise<EventLoadResult> {
    const locatedEvents: LoadedEvent[] = [];
    const diagnostics: EventDiagnostic[] = [];

    for (const path of paths) {
      const text = await this.adapter.read(path);
      const lines = text.split(/\r?\n/u);
      for (let index = 0; index < lines.length; index += 1) {
        const rawLine = lines[index] ?? "";
        if (rawLine.trim().length === 0) {
          continue;
        }
        const parsed = parseEventLine(rawLine, path, index + 1, this.migrations);
        if ("diagnostic" in parsed) {
          diagnostics.push(parsed.diagnostic);
        } else {
          locatedEvents.push({
            event: parsed.event,
            source: { path, lineNumber: index + 1 }
          });
        }
      }
    }

    locatedEvents.sort(compareLocatedEvents);
    diagnostics.sort(
      (left, right) =>
        left.path.localeCompare(right.path) || left.lineNumber - right.lineNumber
    );

    return {
      events: locatedEvents.map(({ event }) => event),
      locatedEvents,
      diagnostics,
      files: [...paths]
    };
  }

  private enqueueWrite<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.writeQueue.then(operation, operation);
    this.writeQueue = result.then(
      () => undefined,
      () => undefined
    );
    return result;
  }
}

function parseEventLine(
  rawLine: string,
  path: string,
  lineNumber: number,
  migrations: EventMigrationRegistry
): { event: ActivityEvent } | { diagnostic: EventDiagnostic } {
  let value: unknown;
  try {
    value = JSON.parse(rawLine) as unknown;
  } catch (error: unknown) {
    return {
      diagnostic: diagnostic(
        "malformed_json",
        path,
        lineNumber,
        rawLine,
        errorMessage(error)
      )
    };
  }

  if (!isRecord(value)) {
    return {
      diagnostic: diagnostic(
        "invalid_event",
        path,
        lineNumber,
        rawLine,
        "Each JSONL line must contain a JSON object"
      )
    };
  }

  let migrated: Record<string, unknown>;
  try {
    migrated = migrations.migrate(value);
  } catch (error: unknown) {
    const kind = error instanceof UnsupportedSchemaError
      ? "unsupported_schema"
      : "migration_failed";
    const result = diagnostic(kind, path, lineNumber, rawLine, errorMessage(error));
    if (typeof value.schemaVersion === "number") {
      result.schemaVersion = value.schemaVersion;
    }
    return { diagnostic: result };
  }

  const validationMessage = validateEvent(migrated);
  if (validationMessage !== undefined) {
    return {
      diagnostic: diagnostic(
        "invalid_event",
        path,
        lineNumber,
        rawLine,
        validationMessage
      )
    };
  }

  return { event: migrated as unknown as ActivityEvent };
}

function validateEvent(value: Readonly<Record<string, unknown>>): string | undefined {
  if (value.schemaVersion !== SCHEMA_VERSION) {
    return `schemaVersion must equal ${SCHEMA_VERSION}`;
  }
  for (const key of ["eventId", "occurredAt", "observedAt", "deviceId"] as const) {
    if (typeof value[key] !== "string" || value[key].length === 0) {
      return `${key} must be a non-empty string`;
    }
  }
  if (!EVENT_KINDS.has(String(value.kind))) {
    return `Unknown event kind: ${String(value.kind)}`;
  }
  if (!isRecord(value.payload)) {
    return "payload must be a JSON object";
  }
  if (!isIsoTimestamp(value.occurredAt as string)) {
    return "occurredAt must be a valid ISO timestamp";
  }
  if (!isIsoTimestamp(value.observedAt as string)) {
    return "observedAt must be a valid ISO timestamp";
  }
  if (!new Set(["human", "agent", "tool"]).has(String(value.actor))) {
    return `Unknown actor: ${String(value.actor)}`;
  }
  if (
    !new Set(["human_attention", "delegated_ai", "ambient"]).has(
      String(value.trackType)
    )
  ) {
    return `Unknown trackType: ${String(value.trackType)}`;
  }
  return undefined;
}

function assertWritableEvent(event: ActivityEvent, expectedDeviceId: string): void {
  const message = validateEvent(event as unknown as Readonly<Record<string, unknown>>);
  if (message !== undefined) {
    throw new Error(`Cannot append invalid event: ${message}`);
  }
  if (event.deviceId !== expectedDeviceId) {
    throw new Error(
      `Event deviceId ${event.deviceId} does not match this store's deviceId ${expectedDeviceId}`
    );
  }
}

function deriveEventDayKey(event: ActivityEvent): string {
  const payload = event.payload;
  if (isRecord(payload) && typeof payload.dayKey === "string") {
    assertDayKey(payload.dayKey);
    return payload.dayKey;
  }
  const dayKey = event.occurredAt.slice(0, 10);
  assertDayKey(dayKey);
  return dayKey;
}

function assertDayKey(dayKey: string): void {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(dayKey)) {
    throw new Error(`Invalid day key: ${dayKey}`);
  }
  const parsed = new Date(`${dayKey}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== dayKey) {
    throw new Error(`Invalid calendar day: ${dayKey}`);
  }
}

function enumerateDayKeys(startDayKey: string, endDayKey: string): string[] {
  const keys: string[] = [];
  const cursor = new Date(`${startDayKey}T00:00:00.000Z`);
  const end = new Date(`${endDayKey}T00:00:00.000Z`);
  while (cursor <= end) {
    keys.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return keys;
}

function sanitizeDeviceId(deviceId: string): string {
  const sanitized = deviceId.replace(/[^A-Za-z0-9._-]/gu, "_");
  if (sanitized.length === 0) {
    throw new Error("deviceId must include at least one safe filename character");
  }
  return sanitized;
}

function compareLocatedEvents(left: LoadedEvent, right: LoadedEvent): number {
  return (
    left.event.occurredAt.localeCompare(right.event.occurredAt) ||
    left.event.observedAt.localeCompare(right.event.observedAt) ||
    left.event.eventId.localeCompare(right.event.eventId) ||
    left.source.path.localeCompare(right.source.path) ||
    left.source.lineNumber - right.source.lineNumber
  );
}

function diagnostic(
  kind: EventDiagnosticKind,
  path: string,
  lineNumber: number,
  rawLine: string,
  message: string
): EventDiagnostic {
  return { kind, path, lineNumber, rawLine, message };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isIsoTimestamp(value: string): boolean {
  return /T/u.test(value) && !Number.isNaN(Date.parse(value));
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function fileName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

function emptyLoadResult(): EventLoadResult {
  return { events: [], locatedEvents: [], diagnostics: [], files: [] };
}
