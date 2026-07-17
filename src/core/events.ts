import {
  SCHEMA_VERSION,
  type ActivityDetails,
  type ActivityEvent,
  type ActivityRecord,
  type Actor,
  type DayBoundary,
  type EventContext,
  type EventCorrelation,
  type EventKind,
  type Outcome,
  type TrackType,
  type UnderstandingEvidence
} from "./types";

export interface ActivityStartedPayload {
  activity: ActivityDetails;
}

export interface ActivityEndedPayload {
  endedAt: string;
  baseRevision: number;
}

export type ClearableActivityField =
  | "profileId"
  | "bucketId"
  | "bucketLabelSnapshot"
  | "role"
  | "projectRef"
  | "aiAssisted"
  | "energy"
  | "progress"
  | "notes";

export interface ActivityRevisedPayload {
  changes: Partial<ActivityDetails>;
  clearFields?: ClearableActivityField[];
  baseRevision: number;
}

export interface ActivityDeletedPayload {
  baseRevision: number;
}

export interface DayBoundaryPayload {
  dayKey: string;
}

export interface OutcomeAssessedPayload {
  outcome: Outcome;
}

export interface UnderstandingRecordedPayload {
  evidence: UnderstandingEvidence;
}

export interface CreateEventInput<TPayload> {
  deviceId: string;
  actor: Actor;
  trackType: TrackType;
  kind: EventKind;
  payload: TPayload;
  occurredAt?: string;
  observedAt?: string;
  correlation?: EventCorrelation;
  context?: EventContext;
  eventId?: string;
}

export interface EventFactoryOptions {
  now?: () => Date;
  id?: () => string;
}

export type FoldConflictKind =
  | "missing_activity_id"
  | "duplicate_activity"
  | "missing_activity"
  | "revision_conflict"
  | "invalid_interval"
  | "invalid_payload";

export interface FoldConflict {
  kind: FoldConflictKind;
  eventId: string;
  activityId?: string;
  expectedRevision?: number;
  suppliedRevision?: number;
  message: string;
}

export interface FoldedEventLog {
  activities: ActivityRecord[];
  dayBoundaries: DayBoundary[];
  outcomes: Outcome[];
  understanding: UnderstandingEvidence[];
  conflicts: FoldConflict[];
  duplicateEventIds: string[];
}

function fallbackId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

export function createEvent<TPayload>(
  input: CreateEventInput<TPayload>,
  options: EventFactoryOptions = {}
): ActivityEvent<TPayload> {
  const timestamp = (options.now ?? (() => new Date()))().toISOString();

  return {
    schemaVersion: SCHEMA_VERSION,
    eventId: input.eventId ?? (options.id ?? fallbackId)(),
    occurredAt: input.occurredAt ?? timestamp,
    observedAt: input.observedAt ?? timestamp,
    deviceId: input.deviceId,
    actor: input.actor,
    trackType: input.trackType,
    kind: input.kind,
    ...(input.correlation === undefined ? {} : { correlation: input.correlation }),
    ...(input.context === undefined ? {} : { context: input.context }),
    payload: input.payload
  };
}

export function createActivityDeletionEvent(
  record: ActivityRecord,
  deviceId: string,
  occurredAt?: string,
  options: EventFactoryOptions = {}
): ActivityEvent<ActivityDeletedPayload> {
  const workstreamId =
    record.workstreamId ??
    (record.trackType === "delegated_ai" || record.trackType === "ambient"
      ? record.id
      : undefined);

  return createEvent<ActivityDeletedPayload>(
    {
      deviceId,
      actor: record.actor,
      trackType: record.trackType,
      kind: "activity.deleted",
      ...(occurredAt === undefined
        ? {}
        : { occurredAt, observedAt: occurredAt }),
      correlation: {
        activityId: record.id,
        ...(workstreamId === undefined ? {} : { workstreamId })
      },
      payload: { baseRevision: record.revision }
    },
    options
  );
}

export function compareEvents(
  left: ActivityEvent,
  right: ActivityEvent
): number {
  return (
    left.occurredAt.localeCompare(right.occurredAt) ||
    left.observedAt.localeCompare(right.observedAt) ||
    left.eventId.localeCompare(right.eventId)
  );
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

const CLEARABLE_ACTIVITY_FIELDS: ReadonlySet<string> = new Set([
  "profileId",
  "bucketId",
  "bucketLabelSnapshot",
  "role",
  "projectRef",
  "aiAssisted",
  "energy",
  "progress",
  "notes"
]);

function isClearableActivityField(value: unknown): value is ClearableActivityField {
  return typeof value === "string" && CLEARABLE_ACTIVITY_FIELDS.has(value);
}

function clearOptionalActivityField(
  record: ActivityRecord,
  field: ClearableActivityField
): void {
  switch (field) {
    case "profileId":
      delete record.profileId;
      return;
    case "bucketId":
      delete record.bucketId;
      return;
    case "bucketLabelSnapshot":
      delete record.bucketLabelSnapshot;
      return;
    case "role":
      delete record.role;
      return;
    case "projectRef":
      delete record.projectRef;
      return;
    case "aiAssisted":
      delete record.aiAssisted;
      return;
    case "energy":
      delete record.energy;
      return;
    case "progress":
      delete record.progress;
      return;
    case "notes":
      delete record.notes;
  }
}

function isValidInstant(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

function readBaseRevision(payload: unknown): number | undefined {
  if (!isObject(payload)) {
    return undefined;
  }

  const revision = payload.baseRevision;
  return typeof revision === "number" && Number.isInteger(revision) && revision >= 0
    ? revision
    : undefined;
}

function conflict(
  event: ActivityEvent,
  kind: FoldConflictKind,
  message: string,
  activityId?: string,
  expectedRevision?: number,
  suppliedRevision?: number
): FoldConflict {
  return {
    kind,
    eventId: event.eventId,
    ...(activityId === undefined ? {} : { activityId }),
    ...(expectedRevision === undefined ? {} : { expectedRevision }),
    ...(suppliedRevision === undefined ? {} : { suppliedRevision }),
    message
  };
}

function detailsFromStart(payload: unknown): ActivityDetails | undefined {
  if (!isObject(payload) || !isObject(payload.activity)) {
    return undefined;
  }

  const activity = payload.activity as unknown as ActivityDetails;
  if (
    typeof activity.title !== "string" ||
    activity.title.trim().length === 0 ||
    (activity.source !== "timer" && activity.source !== "manual") ||
    !isValidInstant(activity.startedAt) ||
    typeof activity.timezone !== "string" ||
    typeof activity.offsetMinutes !== "number"
  ) {
    return undefined;
  }

  if (
    activity.endedAt !== undefined &&
    (!isValidInstant(activity.endedAt) ||
      Date.parse(activity.endedAt) < Date.parse(activity.startedAt))
  ) {
    return undefined;
  }

  return { ...activity, title: activity.title.trim() };
}

function outcomeFromPayload(payload: unknown): Outcome | undefined {
  if (!isObject(payload) || !isObject(payload.outcome)) {
    return undefined;
  }
  const outcome = payload.outcome as unknown as Outcome;
  return typeof outcome.id === "string" && typeof outcome.activityId === "string"
    ? outcome
    : undefined;
}

function understandingFromPayload(
  payload: unknown
): UnderstandingEvidence | undefined {
  if (!isObject(payload) || !isObject(payload.evidence)) {
    return undefined;
  }
  const evidence = payload.evidence as unknown as UnderstandingEvidence;
  return typeof evidence.id === "string" && typeof evidence.title === "string"
    ? evidence
    : undefined;
}

function applyActivityMutation(
  event: ActivityEvent,
  activities: Map<string, ActivityRecord>,
  conflicts: FoldConflict[]
): void {
  const activityId = event.correlation?.activityId;
  if (activityId === undefined || activityId.length === 0) {
    conflicts.push(
      conflict(
        event,
        "missing_activity_id",
        `${event.kind} requires correlation.activityId`
      )
    );
    return;
  }

  if (event.kind === "activity.started") {
    if (activities.has(activityId)) {
      conflicts.push(
        conflict(
          event,
          "duplicate_activity",
          `Activity ${activityId} was already started`,
          activityId
        )
      );
      return;
    }

    const details = detailsFromStart(event.payload);
    if (details === undefined) {
      conflicts.push(
        conflict(
          event,
          "invalid_payload",
          "activity.started has invalid activity details",
          activityId
        )
      );
      return;
    }

    activities.set(activityId, {
      ...details,
      profileId: event.context?.profileId ?? details.profileId,
      bucketId: event.context?.bucketId ?? details.bucketId,
      role: event.context?.role ?? details.role,
      projectRef: event.context?.projectRef ?? details.projectRef,
      ...(event.correlation?.workstreamId === undefined
        ? {}
        : { workstreamId: event.correlation.workstreamId }),
      id: activityId,
      deviceId: event.deviceId,
      trackType: event.trackType,
      actor: event.actor,
      deleted: false,
      revision: 0,
      updatedAt: event.occurredAt
    });
    return;
  }

  const record = activities.get(activityId);
  if (record === undefined) {
    conflicts.push(
      conflict(
        event,
        "missing_activity",
        `Activity ${activityId} has not been started`,
        activityId
      )
    );
    return;
  }

  const suppliedRevision = readBaseRevision(event.payload);
  if (suppliedRevision === undefined) {
    conflicts.push(
      conflict(
        event,
        "invalid_payload",
        `${event.kind} requires a non-negative integer baseRevision`,
        activityId
      )
    );
    return;
  }
  if (suppliedRevision !== record.revision) {
    conflicts.push(
      conflict(
        event,
        "revision_conflict",
        `Activity ${activityId} is at revision ${record.revision}, not ${suppliedRevision}`,
        activityId,
        record.revision,
        suppliedRevision
      )
    );
    return;
  }

  if (event.kind === "activity.ended") {
    if (!isObject(event.payload) || !isValidInstant(event.payload.endedAt)) {
      conflicts.push(
        conflict(
          event,
          "invalid_payload",
          "activity.ended requires a valid endedAt instant",
          activityId
        )
      );
      return;
    }
    if (Date.parse(event.payload.endedAt) < Date.parse(record.startedAt)) {
      conflicts.push(
        conflict(
          event,
          "invalid_interval",
          "An activity cannot end before it starts",
          activityId
        )
      );
      return;
    }
    activities.set(activityId, {
      ...record,
      endedAt: event.payload.endedAt,
      revision: record.revision + 1,
      updatedAt: event.occurredAt
    });
    return;
  }

  if (event.kind === "activity.revised") {
    if (!isObject(event.payload) || !isObject(event.payload.changes)) {
      conflicts.push(
        conflict(
          event,
          "invalid_payload",
          "activity.revised requires a changes object",
          activityId
        )
      );
      return;
    }
    const changes = event.payload.changes as Partial<ActivityDetails>;
    const clearFields: ClearableActivityField[] = [];
    const requestedClearFields = event.payload.clearFields;
    if (requestedClearFields !== undefined) {
      if (
        !Array.isArray(requestedClearFields) ||
        !requestedClearFields.every(isClearableActivityField)
      ) {
        conflicts.push(
          conflict(
            event,
            "invalid_payload",
            "activity.revised contains an invalid clearFields entry",
            activityId
          )
        );
        return;
      }
      clearFields.push(...requestedClearFields);
    }
    const revised = { ...record, ...changes };
    for (const field of clearFields) {
      clearOptionalActivityField(revised, field);
    }
    if (
      !isValidInstant(revised.startedAt) ||
      (revised.endedAt !== undefined &&
        (!isValidInstant(revised.endedAt) ||
          Date.parse(revised.endedAt) < Date.parse(revised.startedAt)))
    ) {
      conflicts.push(
        conflict(
          event,
          "invalid_interval",
          "The revised activity interval is invalid",
          activityId
        )
      );
      return;
    }
    activities.set(activityId, {
      ...revised,
      revision: record.revision + 1,
      updatedAt: event.occurredAt
    });
    return;
  }

  if (event.kind === "activity.deleted") {
    activities.set(activityId, {
      ...record,
      deleted: true,
      revision: record.revision + 1,
      updatedAt: event.occurredAt
    });
  }
}

export function foldEvents(events: readonly ActivityEvent[]): FoldedEventLog {
  const activities = new Map<string, ActivityRecord>();
  const dayBoundaries = new Map<string, DayBoundary>();
  const outcomes = new Map<string, Outcome>();
  const understanding = new Map<string, UnderstandingEvidence>();
  const conflicts: FoldConflict[] = [];
  const duplicateEventIds: string[] = [];
  const seen = new Set<string>();

  for (const event of [...events].sort(compareEvents)) {
    if (seen.has(event.eventId)) {
      duplicateEventIds.push(event.eventId);
      continue;
    }
    seen.add(event.eventId);

    if (event.schemaVersion !== SCHEMA_VERSION) {
      conflicts.push(
        conflict(
          event,
          "invalid_payload",
          `Unsupported schema version ${String(event.schemaVersion)}`
        )
      );
      continue;
    }

    if (event.kind.startsWith("activity.")) {
      applyActivityMutation(event, activities, conflicts);
      continue;
    }

    if (event.kind === "day.started" || event.kind === "day.ended") {
      if (!isObject(event.payload) || typeof event.payload.dayKey !== "string") {
        conflicts.push(
          conflict(event, "invalid_payload", `${event.kind} requires a dayKey`)
        );
        continue;
      }
      const existing = dayBoundaries.get(event.payload.dayKey) ?? {
        dayKey: event.payload.dayKey
      };
      if (event.kind === "day.started") {
        if (
          existing.startedAt === undefined ||
          event.occurredAt < existing.startedAt
        ) {
          existing.startedAt = event.occurredAt;
        }
      } else if (
        existing.endedAt === undefined ||
        event.occurredAt > existing.endedAt
      ) {
        existing.endedAt = event.occurredAt;
      }
      dayBoundaries.set(existing.dayKey, existing);
      continue;
    }

    if (event.kind === "outcome.assessed") {
      const outcome = outcomeFromPayload(event.payload);
      if (outcome === undefined) {
        conflicts.push(
          conflict(event, "invalid_payload", "outcome.assessed requires an outcome")
        );
      } else {
        outcomes.set(outcome.id, { ...outcome });
      }
      continue;
    }

    if (event.kind === "understanding.recorded") {
      const evidence = understandingFromPayload(event.payload);
      if (evidence === undefined) {
        conflicts.push(
          conflict(
            event,
            "invalid_payload",
            "understanding.recorded requires evidence"
          )
        );
      } else {
        understanding.set(evidence.id, { ...evidence });
      }
    }
  }

  return {
    activities: [...activities.values()].sort((left, right) =>
      left.startedAt.localeCompare(right.startedAt) || left.id.localeCompare(right.id)
    ),
    dayBoundaries: [...dayBoundaries.values()].sort((left, right) =>
      left.dayKey.localeCompare(right.dayKey)
    ),
    outcomes: [...outcomes.values()].sort((left, right) =>
      left.occurredAt.localeCompare(right.occurredAt) || left.id.localeCompare(right.id)
    ),
    understanding: [...understanding.values()].sort((left, right) =>
      left.occurredAt.localeCompare(right.occurredAt) || left.id.localeCompare(right.id)
    ),
    conflicts,
    duplicateEventIds
  };
}
