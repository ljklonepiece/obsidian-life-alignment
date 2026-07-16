import type {
  ActivityRecord,
  AlignmentBucket,
  AlignmentProfile,
  AlignmentRole,
  EnergyEffect,
  LifeAlignmentSettings,
  OutcomeState,
  ProgressRating,
  UnderstandingKind,
  WeeklyEvidenceStatus
} from "../core/types";

export interface TimeGap {
  id: string;
  startedAt: string;
  endedAt: string;
  durationMinutes: number;
}

export interface BucketAllocation {
  bucketId: string;
  label: string;
  kind: AlignmentBucket["kind"];
  roleMinutes: Partial<Record<AlignmentRole, number>>;
  totalMinutes: number;
  targetActualMinutes: number;
  targetKind?: AlignmentBucket["targetKind"];
  targetMinutes?: number;
  priority: boolean;
}

export interface DashboardDay {
  dayKey: string;
  wakingStartedAt?: string;
  wakingEndedAt?: string;
  activities: ActivityRecord[];
  gaps: TimeGap[];
  trackedHumanMinutes: number;
  wakingMinutes: number;
  completeness: number;
}

export interface DashboardWeek {
  weekKey: string;
  status: WeeklyEvidenceStatus;
  completedDays: number;
  humanAttentionMinutes: number;
  aiActiveCoverageMinutes: number;
  aiSummedRuntimeMinutes: number;
  aiPeakConcurrency: number;
  unclassifiedCount: number;
  conflictCount: number;
  evidenceCandidateCount: number;
  allocations: BucketAllocation[];
}

export interface DashboardSnapshot {
  capturedAt: string;
  currentActivity?: ActivityRecord;
  activeParallelActivities: ActivityRecord[];
  activeProfile?: AlignmentProfile;
  today: DashboardDay;
  week: DashboardWeek;
  /** True when the current logical week contains delegated-AI workstream duration. */
  hasDelegatedAiData: boolean;
}

export interface StartActivityInput {
  title: string;
  startedAt?: string;
  aiAssisted?: boolean;
}
export interface StartParallelActivityInput {
  title: string;
  trackType: "delegated_ai" | "ambient";
  startedAt?: string;
}


export interface SaveActivityInput {
  id?: string;
  title: string;
  startedAt: string;
  endedAt: string;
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

export interface ClassificationItem {
  activityId: string;
  profileId?: string;
  bucketId?: string;
  bucketLabelSnapshot?: string;
  role?: AlignmentRole;
  projectRef?: string;
  aiAssisted?: boolean;
  energy?: EnergyEffect;
  progress?: ProgressRating;
}

export interface EvidenceCandidate {
  id: string;
  activityId?: string;
  outcomeId?: string;
  title: string;
  context?: string;
  currentOutcomeState?: OutcomeState;
  currentUnderstandingKind?: UnderstandingKind;
  artifactRef?: string;
  eligibleForRetention: boolean;
  sourceAvailable: boolean;
}

export interface EvidenceReviewItem {
  candidateId: string;
  activityId?: string;
  outcomeId?: string;
  outcomeState?: OutcomeState;
  understandingKind?: UnderstandingKind;
  recallResponse?: string;
  artifactRef?: string;
  projectContext?: string;
  supportMode?: "independent" | "ai_assisted";
  sourceRevealedAfterResponse: boolean;
}

export interface EvidenceSourcePreview {
  title: string;
  excerpt: string;
}

export interface AlignmentProfileDraft {
  label: string;
  sourceNotePath?: string;
  sourceHeading?: string;
  buckets: Array<{
    id?: string;
    label: string;
    kind: AlignmentBucket["kind"];
    targetKind?: AlignmentBucket["targetKind"];
    weeklyTargetMinutes?: number;
    priority: boolean;
  }>;
}

export type ExportFormat = "json" | "csv";

/**
 * The sole integration boundary between Obsidian UI and plugin behavior.
 * Implementations own validation, persistence, conflict handling, and notices
 * that need domain-specific wording. Methods should reject with an Error whose
 * message is safe to show to the user.
 */
export interface LifeAlignmentUiController {
  getDashboardSnapshot(): Promise<DashboardSnapshot>;
  subscribe(listener: () => void): () => void;

  startDay(startedAt?: string): Promise<void>;
  endDay(endedAt?: string): Promise<void>;
  startActivity(input: StartActivityInput): Promise<void>;
  stopActivity(endedAt?: string): Promise<void>;
  saveActivity(input: SaveActivityInput): Promise<void>;
  startParallelActivity(input: StartParallelActivityInput): Promise<void>;
  stopParallelActivity(
    activityId: string,
    endedAt?: string
  ): Promise<void>;
  focusParallelActivity(activityId: string, startedAt?: string): Promise<void>;
  deleteActivity(activityId: string): Promise<void>;

  getUnclassifiedActivities(): Promise<ActivityRecord[]>;
  classifyActivities(items: ClassificationItem[]): Promise<void>;

  getEvidenceCandidates(weekKey?: string): Promise<EvidenceCandidate[]>;
  revealEvidenceSource(candidateId: string): Promise<EvidenceSourcePreview>;
  saveEvidenceReview(items: EvidenceReviewItem[]): Promise<void>;
  generateWeeklyReport(weekKey?: string): Promise<string>;
  exportData(format: ExportFormat): Promise<string>;

  getSettings(): Readonly<LifeAlignmentSettings>;
  updateSettings(patch: Partial<LifeAlignmentSettings>): Promise<void>;
  createAlignmentProfile(draft: AlignmentProfileDraft): Promise<AlignmentProfile>;
  setActiveProfile(profileId: string): Promise<void>;
}
