export const SCHEMA_VERSION = 1 as const;

export type Actor = "human" | "agent" | "tool";
export type TrackType = "human_attention" | "delegated_ai" | "ambient";
export type AlignmentRole =
  | "direct"
  | "enabling"
  | "foundation"
  | "obligation"
  | "drift";
export type ActivitySource = "timer" | "manual";
export type EnergyEffect = "drained" | "neutral" | "energized";
export type ProgressRating = "none" | "some" | "substantial";
export type OutcomeState =
  | "unassessed"
  | "produced"
  | "verified"
  | "accepted"
  | "effective";
export type UnderstandingKind =
  | "consumed"
  | "recognized"
  | "explainable"
  | "independently_applied"
  | "retained"
  | "transferred";
export type EventKind =
  | "day.started"
  | "day.ended"
  | "activity.started"
  | "activity.ended"
  | "activity.revised"
  | "activity.deleted"
  | "outcome.assessed"
  | "understanding.recorded";

export interface EventContext {
  profileId?: string;
  bucketId?: string;
  role?: AlignmentRole;
  projectRef?: string;
}

export interface EventCorrelation {
  activityId?: string;
  workstreamId?: string;
  parentWorkstreamId?: string;
  externalSessionId?: string;
}

export interface ActivityEvent<TPayload = unknown> {
  schemaVersion: typeof SCHEMA_VERSION;
  eventId: string;
  occurredAt: string;
  observedAt: string;
  deviceId: string;
  actor: Actor;
  trackType: TrackType;
  kind: EventKind;
  correlation?: EventCorrelation;
  context?: EventContext;
  payload: TPayload;
}

export interface ActivityDetails {
  title: string;
  source: ActivitySource;
  startedAt: string;
  endedAt?: string;
  timezone: string;
  offsetMinutes: number;
  profileId?: string;
  bucketId?: string;
  bucketLabelSnapshot?: string;
  role?: AlignmentRole;
  projectRef?: string;
  aiAssisted?: boolean;
  energy?: EnergyEffect;
  progress?: ProgressRating;
  notes?: string;
}

export interface ActivityRecord extends ActivityDetails {
  id: string;
  workstreamId?: string;
  deviceId: string;
  trackType: TrackType;
  actor: Actor;
  deleted: boolean;
  revision: number;
  updatedAt: string;
}

export interface Outcome {
  id: string;
  activityId: string;
  title: string;
  state: OutcomeState;
  artifactRefs: string[];
  evidenceRefs: string[];
  notes?: string;
  occurredAt: string;
}

export interface UnderstandingEvidence {
  id: string;
  activityId?: string;
  outcomeId?: string;
  title: string;
  kind: UnderstandingKind;
  occurredAt: string;
  sourceRevealedAfterResponse: boolean;
  recallResponse?: string;
  artifactRef?: string;
  projectContext?: string;
  supportMode?: "independent" | "ai_assisted";
}

export type BucketKind = "red_dot" | "foundation" | "other";
export type TargetKind = "minimum" | "maximum";

export interface AlignmentBucket {
  id: string;
  label: string;
  kind: BucketKind;
  targetKind?: TargetKind;
  weeklyTargetMinutes?: number;
  priority: boolean;
  active: boolean;
}

export interface RedDotSource {
  notePath: string;
  heading?: string;
  contentHash?: string;
}

export interface AlignmentProfile {
  id: string;
  label: string;
  effectiveFrom: string;
  source?: RedDotSource;
  buckets: AlignmentBucket[];
}

export interface DayBoundary {
  dayKey: string;
  startedAt?: string;
  endedAt?: string;
}

export interface WeeklyEvidenceStatus {
  status: "insufficient_evidence" | "on_course" | "mixed" | "needs_attention";
  reasons: string[];
}

export interface LifeAlignmentSettings {
  recordsFolder: string;
  profilesPath: string;
  reportsFolder: string;
  reportTemplatePath: string;
  reportAreaLink: string;
  dayRolloverHour: number;
  minimumCompleteDays: number;
  completenessThreshold: number;
  longRunningMinutes: number;
  activeProfileId?: string;
  profiles: AlignmentProfile[];
  recentTitles: string[];
}
