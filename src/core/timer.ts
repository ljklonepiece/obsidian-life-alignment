import {
  createActivityDeletionEvent,
  createEvent,
  type ActivityEndedPayload,
  type ActivityStartedPayload
} from "./events";
import type {
  ActivityDetails,
  ActivityEvent,
  ActivityRecord,
  AlignmentRole,
  EnergyEffect,
  ProgressRating
} from "./types";

export interface TimerEnvironment {
  deviceId: string;
  now?: () => Date;
  id?: () => string;
  timeZone?: string;
}

export interface StartHumanActivityInput {
  title: string;
  at?: string;
  activityId?: string;
  workstreamId?: string;
  profileId?: string;
  bucketId?: string;
  bucketLabelSnapshot?: string;
  role?: AlignmentRole;
  projectRef?: string;
  aiAssisted?: boolean;
  notes?: string;
}

export interface StartParallelActivityInput {
  title: string;
  trackType: "delegated_ai" | "ambient";
  startedAt?: string;
}

export interface ManualHumanActivityInput extends StartHumanActivityInput {
  startedAt: string;
  endedAt: string;
  energy?: EnergyEffect;
  progress?: ProgressRating;
}

export interface TimerTransition {
  activityId?: string;
  events: ActivityEvent[];
  stoppedActivityIds: string[];
}

function instantOrNow(value: string | undefined, now: () => Date): string {
  const instant = value ?? now().toISOString();
  if (!Number.isFinite(Date.parse(instant))) {
    throw new RangeError(`Invalid instant: ${instant}`);
  }
  return instant;
}

function defaultTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

/** Offset in minutes east of UTC for an IANA timezone at an instant. */
export function offsetMinutesAt(instant: string, timeZone: string): number {
  const date = new Date(instant);
  if (!Number.isFinite(date.getTime())) {
    throw new RangeError(`Invalid instant: ${instant}`);
  }

  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23"
  }).formatToParts(date);
  const values = new Map(parts.map((part) => [part.type, part.value]));
  const asUtc = Date.UTC(
    Number(values.get("year")),
    Number(values.get("month")) - 1,
    Number(values.get("day")),
    Number(values.get("hour")),
    Number(values.get("minute")),
    Number(values.get("second"))
  );
  return Math.round((asUtc - date.getTime()) / 60_000);
}

export function activeHumanActivities(
  records: readonly ActivityRecord[]
): ActivityRecord[] {
  return records
    .filter(
      (record) =>
        !record.deleted &&
        record.actor === "human" &&
        record.trackType === "human_attention" &&
        record.endedAt === undefined
    )
    .sort((left, right) =>
      left.startedAt.localeCompare(right.startedAt) || left.id.localeCompare(right.id)
    );
}

export function activeParallelActivities(
  records: readonly ActivityRecord[]
): ActivityRecord[] {
  return records
    .filter(
      (record) =>
        !record.deleted &&
        (record.trackType === "delegated_ai" || record.trackType === "ambient") &&
        record.endedAt === undefined
    )
    .sort((left, right) =>
      left.startedAt.localeCompare(right.startedAt) || left.id.localeCompare(right.id)
    );
}

function nextId(environment: TimerEnvironment): string {
  if (environment.id !== undefined) {
    return environment.id();
  }
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

function endEvents(
  records: readonly ActivityRecord[],
  endedAt: string,
  environment: TimerEnvironment
): ActivityEvent<ActivityEndedPayload>[] {
  return activeHumanActivities(records).map((record) => {
    if (Date.parse(endedAt) < Date.parse(record.startedAt)) {
      throw new RangeError(
        `Cannot stop activity ${record.id} before it started (${record.startedAt})`
      );
    }
    return createEvent<ActivityEndedPayload>(
      {
        deviceId: environment.deviceId,
        actor: "human",
        trackType: "human_attention",
        kind: "activity.ended",
        occurredAt: endedAt,
        observedAt: endedAt,
        eventId: nextId(environment),
        correlation: {
          activityId: record.id,
          ...(record.workstreamId === undefined
            ? {}
            : { workstreamId: record.workstreamId })
        },
        payload: { endedAt, baseRevision: record.revision }
      },
      { now: environment.now, id: environment.id }
    );
  });
}

function detailsForStart(
  input: StartHumanActivityInput,
  startedAt: string,
  environment: TimerEnvironment
): ActivityDetails {
  const title = input.title.trim();
  if (title.length === 0) {
    throw new TypeError("An activity title cannot be empty");
  }
  const timezone = environment.timeZone ?? defaultTimeZone();

  return {
    title,
    source: "timer",
    startedAt,
    timezone,
    offsetMinutes: offsetMinutesAt(startedAt, timezone),
    ...(input.profileId === undefined ? {} : { profileId: input.profileId }),
    ...(input.bucketId === undefined ? {} : { bucketId: input.bucketId }),
    ...(input.bucketLabelSnapshot === undefined
      ? {}
      : { bucketLabelSnapshot: input.bucketLabelSnapshot }),
    ...(input.role === undefined ? {} : { role: input.role }),
    ...(input.projectRef === undefined ? {} : { projectRef: input.projectRef }),
    ...(input.aiAssisted === undefined ? {} : { aiAssisted: input.aiAssisted }),
    ...(input.notes === undefined ? {} : { notes: input.notes })
  };
}

/**
 * Starts one foreground human activity. Any currently active human-attention
 * records are ended at the exact same instant. Delegated AI tracks are untouched.
 */
export function startHumanActivity(
  records: readonly ActivityRecord[],
  input: StartHumanActivityInput,
  environment: TimerEnvironment
): TimerTransition {
  const now = environment.now ?? (() => new Date());
  const startedAt = instantOrNow(input.at, now);
  const active = activeHumanActivities(records);
  const events: ActivityEvent[] = endEvents(records, startedAt, environment);
  const activityId = input.activityId ?? nextId(environment);
  const details = detailsForStart(input, startedAt, environment);
  const context = {
    ...(input.profileId === undefined ? {} : { profileId: input.profileId }),
    ...(input.bucketId === undefined ? {} : { bucketId: input.bucketId }),
    ...(input.role === undefined ? {} : { role: input.role }),
    ...(input.projectRef === undefined ? {} : { projectRef: input.projectRef })
  };

  events.push(
    createEvent<ActivityStartedPayload>(
      {
        deviceId: environment.deviceId,
        actor: "human",
        trackType: "human_attention",
        kind: "activity.started",
        occurredAt: startedAt,
        observedAt: startedAt,
        eventId: nextId(environment),
        correlation: {
          activityId,
          ...(input.workstreamId === undefined
            ? {}
            : { workstreamId: input.workstreamId })
        },
        context,
        payload: { activity: details }
      },
      { now, id: environment.id }
    )
  );

  return {
    activityId,
    events,
    stoppedActivityIds: active.map((record) => record.id)
  };
}

export function stopHumanActivity(
  records: readonly ActivityRecord[],
  environment: TimerEnvironment,
  at?: string
): TimerTransition {
  const now = environment.now ?? (() => new Date());
  const endedAt = instantOrNow(at, now);
  const active = activeHumanActivities(records);
  return {
    events: endEvents(records, endedAt, environment),
    stoppedActivityIds: active.map((record) => record.id)
  };
}

function parallelActor(
  trackType: StartParallelActivityInput["trackType"]
): "agent" | "tool" {
  return trackType === "delegated_ai" ? "agent" : "tool";
}

/**
 * Starts an independently running AI or ambient track. Foreground human
 * attention and all other parallel tracks are deliberately left untouched.
 */
export function startParallelActivity(
  records: readonly ActivityRecord[],
  input: StartParallelActivityInput,
  environment: TimerEnvironment
): TimerTransition {
  if (input.trackType !== "delegated_ai" && input.trackType !== "ambient") {
    throw new TypeError("A parallel activity must be delegated_ai or ambient");
  }
  const now = environment.now ?? (() => new Date());
  const startedAt = instantOrNow(input.startedAt, now);
  const activityId = nextId(environment);
  const actor = parallelActor(input.trackType);
  const details = detailsForStart({ title: input.title }, startedAt, environment);
  const event = createEvent<ActivityStartedPayload>(
    {
      deviceId: environment.deviceId,
      actor,
      trackType: input.trackType,
      kind: "activity.started",
      occurredAt: startedAt,
      observedAt: now().toISOString(),
      eventId: nextId(environment),
      correlation: { activityId, workstreamId: activityId },
      payload: { activity: details }
    },
    { now, id: environment.id }
  );

  // Unlike startHumanActivity, no existing record produces an end event.
  void records;
  return { activityId, events: [event], stoppedActivityIds: [] };
}

/** Stops exactly one active parallel record without affecting any other track. */
export function stopParallelActivity(
  records: readonly ActivityRecord[],
  activityId: string,
  environment: TimerEnvironment,
  at?: string
): TimerTransition {
  if (activityId.trim().length === 0) {
    throw new TypeError("A parallel activity ID is required");
  }
  const record = activeParallelActivities(records).find(
    (candidate) => candidate.id === activityId
  );
  if (record === undefined) {
    throw new Error(`No active parallel activity exists with ID ${activityId}`);
  }
  const now = environment.now ?? (() => new Date());
  const endedAt = instantOrNow(at, now);
  if (Date.parse(endedAt) < Date.parse(record.startedAt)) {
    throw new RangeError(
      `Cannot stop activity ${record.id} before it started (${record.startedAt})`
    );
  }
  if (record.trackType !== "delegated_ai" && record.trackType !== "ambient") {
    throw new TypeError(`Activity ${record.id} is not a parallel activity`);
  }
  const trackType = record.trackType;
  const actor = parallelActor(trackType);
  const event = createEvent<ActivityEndedPayload>(
    {
      deviceId: environment.deviceId,
      actor,
      trackType,
      kind: "activity.ended",
      occurredAt: endedAt,
      observedAt: endedAt,
      eventId: nextId(environment),
      correlation: { activityId: record.id, workstreamId: record.id },
      payload: { endedAt, baseRevision: record.revision }
    },
    { now, id: environment.id }
  );
  return {
    activityId: record.id,
    events: [event],
    stoppedActivityIds: [record.id]
  };
}

export function createManualHumanActivity(
  input: ManualHumanActivityInput,
  environment: TimerEnvironment
): TimerTransition {
  const startedAt = instantOrNow(input.startedAt, () => new Date());
  const endedAt = instantOrNow(input.endedAt, () => new Date());
  if (Date.parse(endedAt) < Date.parse(startedAt)) {
    throw new RangeError("A manual activity cannot end before it starts");
  }
  const activityId = input.activityId ?? nextId(environment);
  const details: ActivityDetails = {
    ...detailsForStart(input, startedAt, environment),
    source: "manual",
    endedAt,
    ...(input.energy === undefined ? {} : { energy: input.energy }),
    ...(input.progress === undefined ? {} : { progress: input.progress })
  };
  const event = createEvent<ActivityStartedPayload>(
    {
      deviceId: environment.deviceId,
      actor: "human",
      trackType: "human_attention",
      kind: "activity.started",
      occurredAt: startedAt,
      observedAt: (environment.now ?? (() => new Date()))().toISOString(),
      eventId: nextId(environment),
      correlation: { activityId },
      context: {
        ...(input.profileId === undefined ? {} : { profileId: input.profileId }),
        ...(input.bucketId === undefined ? {} : { bucketId: input.bucketId }),
        ...(input.role === undefined ? {} : { role: input.role }),
        ...(input.projectRef === undefined ? {} : { projectRef: input.projectRef })
      },
      payload: { activity: details }
    },
    { now: environment.now, id: environment.id }
  );

  return { activityId, events: [event], stoppedActivityIds: [] };
}

export function deleteActivityRecording(
  records: readonly ActivityRecord[],
  activityId: string,
  environment: TimerEnvironment,
  at?: string
): TimerTransition {
  if (activityId.trim().length === 0) {
    throw new TypeError("An activity ID is required");
  }
  const record = records.find(
    (candidate) => candidate.id === activityId && !candidate.deleted
  );
  if (record === undefined) {
    throw new Error(`No activity exists with ID ${activityId}`);
  }

  const now = environment.now ?? (() => new Date());
  const deletedAt = instantOrNow(at, now);
  if (Date.parse(deletedAt) < Date.parse(record.updatedAt)) {
    throw new RangeError(
      `Cannot delete activity ${record.id} before its latest update (${record.updatedAt})`
    );
  }

  const isParallel =
    record.trackType === "delegated_ai" || record.trackType === "ambient";
  const linkedActiveFocus = isParallel
    ? activeHumanActivities(records).filter(
        (candidate) => candidate.workstreamId === record.id
      )
    : [];
  const events: ActivityEvent[] = [
    ...endEvents(linkedActiveFocus, deletedAt, environment),
    createActivityDeletionEvent(
      record,
      environment.deviceId,
      deletedAt,
      { now: environment.now, id: environment.id }
    )
  ];

  return {
    activityId: record.id,
    events,
    stoppedActivityIds: linkedActiveFocus.map((candidate) => candidate.id)
  };
}
