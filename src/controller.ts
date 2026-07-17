import { App, TFile } from "obsidian";
import { DEFAULT_SETTINGS } from "./constants";
import { aggregateWeek } from "./core/analytics";
import {
  createEvent,
  foldEvents,
  type ActivityRevisedPayload,
  type FoldedEventLog,
  type ClearableActivityField,
  type OutcomeAssessedPayload,
  type UnderstandingRecordedPayload
} from "./core/events";
import {
  retentionEligibleAt,
  validateOutcomeTransition,
  validateUnderstandingEvidence
} from "./core/evidence";
import {
  analyzeDay,
  createDayBoundaryEvent,
  eventStorageDayKey,
  intervalMinutes,
  isoWeekDays,
  isoWeekKey,
  logicalDayKey,
  latestOpenDayBoundary
} from "./core/time";
import {
  activeParallelActivities,
  activeHumanActivities,
  createManualHumanActivity,
  deleteActivityRecording,
  startHumanActivity,
  startParallelActivity as startParallelTimer,
  stopHumanActivity,
  stopParallelActivity as stopParallelTimer,
  type TimerEnvironment
} from "./core/timer";
import { SerializedTransitionQueue } from "./core/transition-queue";
import type {
  ActivityDetails,
  ActivityEvent,
  ActivityRecord,
  AlignmentProfile,
  LifeAlignmentSettings,
  Outcome,
  UnderstandingEvidence
} from "./core/types";
import { EventExportService } from "./data/export-service";
import {
  EventStore,
  type EventLoadResult
} from "./data/event-store";
import { ProfileStore, selectEffectiveProfile } from "./data/profile-store";
import {
  normalizeVaultPath,
  parentVaultPath,
  writeVaultFile,
  type VaultAdapterLike
} from "./data/vault-adapter";
import {
  createReportFromTemplate,
  replaceOwnedReportBlock
} from "./services/report-template";
import type {
  AlignmentProfileDraft,
  BucketAllocation,
  ClassificationItem,
  DashboardSnapshot,
  EvidenceCandidate,
  EvidenceReviewItem,
  EvidenceSourcePreview,
  ExportFormat,
  LifeAlignmentUiController,
  SaveActivityInput,
  StartActivityInput,
  StartParallelActivityInput
} from "./ui/contracts";

const FALLBACK_REPORT_TEMPLATE = `---
type:
  - note
area:
resource:
is digested:
created: {{date}}
---

> [!NOTE] My Takeaways
> ### Why did I take this note?
>
> ### When will this note be useful?
>
> ### What are other relevant topics or analogy?

---`;

interface StateSnapshot {
  loaded: EventLoadResult;
  folded: FoldedEventLog;
}

interface ControllerOptions {
  app: App;
  settings: LifeAlignmentSettings;
  deviceId: string;
  saveSettings: (settings: LifeAlignmentSettings) => Promise<void>;
  now?: () => Date;
}

const STATUS_LABELS = {
  insufficient_evidence: "Insufficient evidence",
  on_course: "On course",
  mixed: "Mixed",
  needs_attention: "Needs attention"
} as const;

function copySettings(settings: LifeAlignmentSettings): LifeAlignmentSettings {
  return {
    ...settings,
    profiles: settings.profiles.map((profile) => ({
      ...profile,
      buckets: profile.buckets.map((bucket) => ({ ...bucket }))
    })),
    recentTitles: [...settings.recentTitles]
  };
}

function makeId(prefix: string): string {
  const suffix = typeof window.crypto.randomUUID !== "function"
    ? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
    : window.crypto.randomUUID();
  return `${prefix}-${suffix}`;
}

function roundMinutes(minutes: number): number {
  return Math.round(minutes * 100) / 100;
}

function escapeTableCell(value: string): string {
  return value.replace(/\|/gu, "\\|").replace(/\r?\n/gu, " ");
}

function formatMinutes(minutes: number): string {
  const rounded = Math.round(minutes);
  const hours = Math.floor(rounded / 60);
  const remainder = rounded % 60;
  if (hours === 0) return `${remainder}m`;
  if (remainder === 0) return `${hours}h`;
  return `${hours}h ${remainder}m`;
}

function emptyLoadResult(): EventLoadResult {
  return { events: [], locatedEvents: [], diagnostics: [], files: [] };
}

function mergeLoadResults(results: readonly EventLoadResult[]): EventLoadResult {
  return {
    events: results.flatMap(({ events }) => events),
    locatedEvents: results.flatMap(({ locatedEvents }) => locatedEvents),
    diagnostics: results.flatMap(({ diagnostics }) => diagnostics),
    files: results.flatMap(({ files }) => files)
  };
}

export function createDefaultAlignmentProfile(now = new Date()): AlignmentProfile {
  return {
    id: "profile-2026-physical-ai",
    label: "2026 Physical AI life red dot",
    effectiveFrom: now.toISOString(),
    source: {
      notePath: "06-One-Week-Memory/2026个人发展方案.md",
      heading: "人生红点（2026年4月更新）"
    },
    buckets: [
      {
        id: "frontier-technology",
        label: "Frontier humanoid robotics technology",
        kind: "red_dot",
        targetKind: "minimum",
        weeklyTargetMinutes: 600,
        priority: true,
        active: true
      },
      {
        id: "product-deployment",
        label: "Product and deployment experience",
        kind: "red_dot",
        targetKind: "minimum",
        weeklyTargetMinutes: 300,
        priority: true,
        active: true
      },
      {
        id: "industry-network-influence",
        label: "Industry network and personal influence",
        kind: "red_dot",
        targetKind: "minimum",
        weeklyTargetMinutes: 180,
        priority: true,
        active: true
      },
      {
        id: "family",
        label: "Family",
        kind: "foundation",
        targetKind: "minimum",
        weeklyTargetMinutes: 840,
        priority: true,
        active: true
      },
      {
        id: "health",
        label: "Health",
        kind: "foundation",
        targetKind: "minimum",
        weeklyTargetMinutes: 210,
        priority: true,
        active: true
      },
      {
        id: "obligations",
        label: "Obligations",
        kind: "other",
        priority: false,
        active: true
      },
      {
        id: "unintentional-drift",
        label: "Unintentional drift",
        kind: "other",
        targetKind: "maximum",
        weeklyTargetMinutes: 420,
        priority: true,
        active: true
      }
    ]
  };
}

export class LifeAlignmentController implements LifeAlignmentUiController {
  private settings: LifeAlignmentSettings;
  private readonly adapter: VaultAdapterLike;
  private eventStore: EventStore;
  private profileStore: ProfileStore;
  private readonly listeners = new Set<() => void>();
  private readonly activityTransitionQueue = new SerializedTransitionQueue();
  private cachedState?: StateSnapshot;
  private readonly now: () => Date;
  private readonly timeZone: string;

  public constructor(private readonly options: ControllerOptions) {
    this.settings = copySettings(options.settings);
    this.now = options.now ?? (() => new Date());
    this.timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    this.adapter = createObsidianVaultAdapter(options.app);
    this.eventStore = this.createEventStore();
    this.profileStore = this.createProfileStore();
  }

  public async initialize(): Promise<void> {
    const loaded = await this.profileStore.load();
    if (loaded.diagnostic !== undefined) {
      throw new Error(`Alignment profiles could not be loaded: ${loaded.diagnostic.message}`);
    }

    let profiles = loaded.document.profiles;
    if (profiles.length === 0) {
      profiles = this.settings.profiles.length > 0
        ? this.settings.profiles
        : [createDefaultAlignmentProfile(this.now())];
      await this.profileStore.save(profiles);
    }

    const activeProfileId = profiles.some(({ id }) => id === this.settings.activeProfileId)
      ? this.settings.activeProfileId
      : selectEffectiveProfile(profiles, this.now())?.id ?? profiles[0]?.id;
    this.settings = {
      ...this.settings,
      profiles: profiles.map((profile) => ({
        ...profile,
        buckets: profile.buckets.map((bucket) => ({ ...bucket }))
      })),
      ...(activeProfileId === undefined ? {} : { activeProfileId })
    };
    await this.options.saveSettings(copySettings(this.settings));
  }

  public invalidateExternalData(): void {
    this.cachedState = undefined;
    this.emit();
  }

  public async reloadProfilesFromVault(): Promise<void> {
    const loaded = await this.profileStore.load();
    if (!loaded.exists) return;
    if (loaded.diagnostic !== undefined) {
      throw new Error(`Alignment profiles could not be reloaded: ${loaded.diagnostic.message}`);
    }
    const profiles = loaded.document.profiles;
    const activeProfileId = profiles.some(({ id }) => id === this.settings.activeProfileId)
      ? this.settings.activeProfileId
      : selectEffectiveProfile(profiles, this.now())?.id ?? profiles[0]?.id;
    this.settings = {
      ...this.settings,
      profiles: profiles.map((profile) => ({
        ...profile,
        buckets: profile.buckets.map((bucket) => ({ ...bucket }))
      })),
      activeProfileId
    };
    this.cachedState = undefined;
    await this.options.saveSettings(copySettings(this.settings));
    this.emit();
  }

  public async getDashboardSnapshot(): Promise<DashboardSnapshot> {
    const capturedAt = this.now().toISOString();
    const dayKey = this.dayKey(capturedAt);
    const weekKey = isoWeekKey(dayKey);
    const { loaded, folded } = await this.loadState();
    const activeProfile = this.activeProfile(capturedAt);
    if (activeProfile === undefined) {
      throw new Error("Create an alignment profile before opening the dashboard");
    }
    const weeklyConflictCount = this.conflictCountForWeek(weekKey, loaded, folded);
    const aggregate = aggregateWeek({
      weekKey,
      activities: folded.activities,
      dayBoundaries: folded.dayBoundaries,
      profile: activeProfile,
      outcomes: folded.outcomes,
      understanding: folded.understanding,
      now: capturedAt,
      minimumCompleteDays: this.settings.minimumCompleteDays,
      completenessThreshold: this.settings.completenessThreshold,
      conflictCount: weeklyConflictCount,
      timeZone: this.timeZone,
      dayRolloverHour: this.settings.dayRolloverHour
    });
    const boundary = folded.dayBoundaries.find((item) => item.dayKey === dayKey) ?? {
      dayKey
    };
    const day = analyzeDay(boundary, folded.activities, capturedAt);
    const currentActivity = activeHumanActivities(folded.activities).at(-1);
    const parallelActivities = activeParallelActivities(folded.activities);
    const todayActivities = folded.activities
      .filter((activity) => {
        const supportedTrack =
          activity.trackType === "human_attention" ||
          activity.trackType === "delegated_ai" ||
          activity.trackType === "ambient";
        if (activity.deleted || !supportedTrack) return false;
        return (
          this.dayKey(activity.startedAt) === dayKey ||
          activity.endedAt === undefined ||
          this.dayKey(activity.endedAt) === dayKey
        );
      })
      .sort((left, right) => left.startedAt.localeCompare(right.startedAt));
    const allocations = this.bucketAllocations(
      activeProfile,
      aggregate.buckets
    );
    const evidenceCandidates = this.evidenceCandidatesFromState(
      weekKey,
      folded,
      activeProfile,
      capturedAt
    );
    const weekDays = new Set(isoWeekDays(weekKey));
    const unclassifiedCount = folded.activities.filter((activity) =>
      !activity.deleted &&
      activity.actor === "human" &&
      activity.trackType === "human_attention" &&
      activity.endedAt !== undefined &&
      weekDays.has(this.dayKey(activity.startedAt)) &&
      (activity.bucketId === undefined || activity.role === undefined)
    ).length;

    return {
      capturedAt,
      ...(currentActivity === undefined ? {} : { currentActivity }),
      activeProfile,
      activeParallelActivities: parallelActivities,
      today: {
        dayKey,
        ...(day.startedAt === undefined ? {} : { wakingStartedAt: day.startedAt }),
        ...(day.endedAt === undefined ? {} : { wakingEndedAt: day.endedAt }),
        activities: todayActivities,
        gaps: day.gaps.map((gap, index) => ({
          id: `${dayKey}-gap-${String(index)}`,
          startedAt: gap.start,
          endedAt: gap.end,
          durationMinutes: roundMinutes(intervalMinutes(gap))
        })),
        trackedHumanMinutes: day.trackedMinutes,
        wakingMinutes: day.wakingMinutes,
        completeness: day.completeness
      },
      week: {
        weekKey,
        status: aggregate.evidenceStatus,
        completedDays: aggregate.completedDayCount,
        humanAttentionMinutes: aggregate.humanAttentionMinutes,
        aiActiveCoverageMinutes: aggregate.delegatedAi.wallClockCoverageMinutes,
        aiSummedRuntimeMinutes: aggregate.delegatedAi.summedRuntimeMinutes,
        aiPeakConcurrency: aggregate.delegatedAi.peakConcurrency,
        unclassifiedCount,
        conflictCount: aggregate.conflictCount + aggregate.overlapCount,
        evidenceCandidateCount: evidenceCandidates.length,
        allocations
      },
      hasDelegatedAiData: aggregate.delegatedAi.workstreamCount > 0
    };
  }

  public subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  public startDay(startedAt?: string): Promise<void> {
    return this.serializeActivityTransition(() => this.startDayUnlocked(startedAt));
  }

  public endDay(endedAt?: string): Promise<void> {
    return this.serializeActivityTransition(() => this.endDayUnlocked(endedAt));
  }

  public startActivity(input: StartActivityInput): Promise<void> {
    return this.serializeActivityTransition(() => this.startActivityUnlocked(input));
  }

  public stopActivity(endedAt?: string): Promise<void> {
    return this.serializeActivityTransition(() => this.stopActivityUnlocked(endedAt));
  }

  public startParallelActivity(input: StartParallelActivityInput): Promise<void> {
    return this.serializeActivityTransition(() =>
      this.startParallelActivityUnlocked(input)
    );
  }

  public stopParallelActivity(activityId: string, endedAt?: string): Promise<void> {
    return this.serializeActivityTransition(() =>
      this.stopParallelActivityUnlocked(activityId, endedAt)
    );
  }

  public focusParallelActivity(activityId: string, startedAt?: string): Promise<void> {
    return this.serializeActivityTransition(() =>
      this.focusParallelActivityUnlocked(activityId, startedAt)
    );
  }

  public deleteActivity(activityId: string): Promise<void> {
    return this.serializeActivityTransition(() =>
      this.deleteActivityUnlocked(activityId)
    );
  }

  private async startDayUnlocked(startedAt = this.now().toISOString()): Promise<void> {
    const dayKey = this.dayKey(startedAt);
    const { folded } = await this.loadState();
    if (folded.dayBoundaries.some((day) => day.dayKey === dayKey && day.startedAt)) {
      throw new Error(`${dayKey} has already been started`);
    }
    await this.appendEvents([
      createDayBoundaryEvent("day.started", {
        deviceId: this.options.deviceId,
        occurredAt: startedAt,
        dayKey,
        timeZone: this.timeZone,
        rolloverHour: this.settings.dayRolloverHour
      })
    ]);
  }

  private async endDayUnlocked(endedAt = this.now().toISOString()): Promise<void> {
    const { folded } = await this.loadState();
    const boundary = latestOpenDayBoundary(folded.dayBoundaries, endedAt);
    if (boundary?.startedAt === undefined) {
      throw new Error("No open waking day can be ended");
    }
    const dayKey = boundary.dayKey;
    const transition = stopHumanActivity(
      folded.activities,
      this.timerEnvironment(),
      endedAt
    );
    await this.appendEvents([
      ...transition.events,
      createDayBoundaryEvent("day.ended", {
        deviceId: this.options.deviceId,
        occurredAt: endedAt,
        dayKey,
        timeZone: this.timeZone,
        rolloverHour: this.settings.dayRolloverHour
      })
    ]);
  }

  private async startActivityUnlocked(input: StartActivityInput): Promise<void> {
    const { folded } = await this.loadState();
    const profile = this.activeProfile(input.startedAt ?? this.now().toISOString());
    const transition = startHumanActivity(
      folded.activities,
      {
        title: input.title,
        ...(input.startedAt === undefined ? {} : { at: input.startedAt }),
        ...(input.aiAssisted === undefined ? {} : { aiAssisted: input.aiAssisted }),
        ...(profile === undefined ? {} : { profileId: profile.id })
      },
      this.timerEnvironment()
    );
    await this.appendEvents(transition.events);
    const title = input.title.trim();
    const recentTitles = [
      title,
      ...this.settings.recentTitles.filter((recent) => recent !== title)
    ].filter((recent) => recent.length > 0).slice(0, 12);
    await this.updateSettings({ recentTitles });
  }

  private async stopActivityUnlocked(endedAt?: string): Promise<void> {
    const { folded } = await this.loadState();
    const transition = stopHumanActivity(
      folded.activities,
      this.timerEnvironment(),
      endedAt
    );
    if (transition.events.length === 0) {
      throw new Error("No human attention activity is currently running");
    }
    await this.appendEvents(transition.events);
  }
  private async startParallelActivityUnlocked(
    input: StartParallelActivityInput
  ): Promise<void> {
    const { folded } = await this.loadState();
    const transition = startParallelTimer(
      folded.activities,
      input,
      this.timerEnvironment()
    );
    await this.appendEvents(transition.events);
  }

  private async stopParallelActivityUnlocked(
    activityId: string,
    endedAt?: string
  ): Promise<void> {
    const { folded } = await this.loadState();
    const transition = stopParallelTimer(
      folded.activities,
      activityId,
      this.timerEnvironment(),
      endedAt
    );
    await this.appendEvents(transition.events);
  }

  private async focusParallelActivityUnlocked(
    activityId: string,
    startedAt?: string
  ): Promise<void> {
    const { folded } = await this.loadState();
    const workstream = activeParallelActivities(folded.activities).find(
      (activity) => activity.id === activityId
    );
    if (workstream === undefined) {
      throw new Error(`Parallel workstream ${activityId} is not active`);
    }
    if (workstream.trackType !== "delegated_ai") {
      throw new Error("Ambient processes cannot receive human focus");
    }
    const current = activeHumanActivities(folded.activities).at(-1);
    if (current?.workstreamId === workstream.id) {
      throw new Error(`${workstream.title} already has your focus`);
    }
    const focusedAt = startedAt ?? this.now().toISOString();
    if (Date.parse(focusedAt) < Date.parse(workstream.startedAt)) {
      throw new RangeError(
        `Cannot focus ${workstream.title} before the workstream started`
      );
    }
    const profile = this.activeProfile(focusedAt);
    const transition = startHumanActivity(
      folded.activities,
      {
        title: workstream.title,
        at: focusedAt,
        workstreamId: workstream.id,
        aiAssisted: true,
        ...(profile === undefined ? {} : { profileId: profile.id })
      },
      this.timerEnvironment()
    );
    await this.appendEvents(transition.events);
  }


  public async saveActivity(input: SaveActivityInput): Promise<void> {
    if (input.id === undefined) {
      const transition = createManualHumanActivity(
        {
          title: input.title,
          startedAt: input.startedAt,
          endedAt: input.endedAt,
          ...(input.profileId === undefined ? {} : { profileId: input.profileId }),
          ...(input.bucketId === undefined ? {} : { bucketId: input.bucketId }),
          ...(input.bucketLabelSnapshot === undefined
            ? {}
            : { bucketLabelSnapshot: input.bucketLabelSnapshot }),
          ...(input.role === undefined ? {} : { role: input.role }),
          ...(input.projectRef === undefined ? {} : { projectRef: input.projectRef }),
          ...(input.aiAssisted === undefined ? {} : { aiAssisted: input.aiAssisted }),
          ...(input.energy === undefined ? {} : { energy: input.energy }),
          ...(input.progress === undefined ? {} : { progress: input.progress }),
          ...(input.notes === undefined ? {} : { notes: input.notes })
        },
        this.timerEnvironment()
      );
      await this.appendEvents(transition.events);
      return;
    }

    const record = await this.requireActivity(input.id);
    const changes: Partial<ActivityDetails> = {
      title: input.title.trim(),
      startedAt: input.startedAt,
      endedAt: input.endedAt,
      ...(input.profileId === undefined ? {} : { profileId: input.profileId }),
      ...(input.bucketId === undefined ? {} : { bucketId: input.bucketId }),
      ...(input.bucketLabelSnapshot === undefined
        ? {}
        : { bucketLabelSnapshot: input.bucketLabelSnapshot }),
      ...(input.role === undefined ? {} : { role: input.role }),
      ...(input.projectRef === undefined ? {} : { projectRef: input.projectRef }),
      ...(input.aiAssisted === undefined ? {} : { aiAssisted: input.aiAssisted }),
      ...(input.energy === undefined ? {} : { energy: input.energy }),
      ...(input.progress === undefined ? {} : { progress: input.progress }),
      ...(input.notes === undefined ? {} : { notes: input.notes })
    };
    const optionalValues: Array<{
      field: ClearableActivityField;
      value: unknown;
    }> = [
      { field: "profileId", value: input.profileId },
      { field: "bucketId", value: input.bucketId },
      { field: "bucketLabelSnapshot", value: input.bucketLabelSnapshot },
      { field: "role", value: input.role },
      { field: "projectRef", value: input.projectRef },
      { field: "aiAssisted", value: input.aiAssisted },
      { field: "energy", value: input.energy },
      { field: "progress", value: input.progress },
      { field: "notes", value: input.notes }
    ];
    const clearFields = optionalValues
      .filter(({ field, value }) => value === undefined && record[field] !== undefined)
      .map(({ field }) => field);
    await this.appendEvents([
      createEvent<ActivityRevisedPayload>({
        deviceId: this.options.deviceId,
        actor: "human",
        trackType: "human_attention",
        kind: "activity.revised",
        correlation: { activityId: record.id },
        context: {
          ...(input.profileId === undefined ? {} : { profileId: input.profileId }),
          ...(input.bucketId === undefined ? {} : { bucketId: input.bucketId }),
          ...(input.role === undefined ? {} : { role: input.role }),
          ...(input.projectRef === undefined ? {} : { projectRef: input.projectRef })
        },
        payload: {
          changes,
          ...(clearFields.length === 0 ? {} : { clearFields }),
          baseRevision: record.revision
        }
      })
    ]);
  }

  private async deleteActivityUnlocked(activityId: string): Promise<void> {
    const { folded } = await this.loadState();
    const transition = deleteActivityRecording(
      folded.activities,
      activityId,
      this.timerEnvironment()
    );
    await this.appendEvents(transition.events);
  }

  public async getUnclassifiedActivities(): Promise<ActivityRecord[]> {
    const { folded } = await this.loadState();
    return folded.activities.filter((activity) =>
      !activity.deleted &&
      activity.actor === "human" &&
      activity.trackType === "human_attention" &&
      activity.endedAt !== undefined &&
      (activity.bucketId === undefined || activity.role === undefined)
    );
  }

  public async classifyActivities(items: ClassificationItem[]): Promise<void> {
    const { folded } = await this.loadState();
    const records = new Map(folded.activities.map((activity) => [activity.id, activity]));
    const events: ActivityEvent[] = [];
    for (const item of items) {
      const record = records.get(item.activityId);
      if (record === undefined || record.deleted) {
        throw new Error(`Activity ${item.activityId} no longer exists`);
      }
      const changes: Partial<ActivityDetails> = {
        ...(item.profileId === undefined ? {} : { profileId: item.profileId }),
        ...(item.bucketId === undefined ? {} : { bucketId: item.bucketId }),
        ...(item.bucketLabelSnapshot === undefined
          ? {}
          : { bucketLabelSnapshot: item.bucketLabelSnapshot }),
        ...(item.role === undefined ? {} : { role: item.role }),
        ...(item.projectRef === undefined ? {} : { projectRef: item.projectRef }),
        ...(item.aiAssisted === undefined ? {} : { aiAssisted: item.aiAssisted }),
        ...(item.energy === undefined ? {} : { energy: item.energy }),
        ...(item.progress === undefined ? {} : { progress: item.progress })
      };
      events.push(
        createEvent<ActivityRevisedPayload>({
          deviceId: this.options.deviceId,
          actor: "human",
          trackType: "human_attention",
          kind: "activity.revised",
          correlation: { activityId: item.activityId },
          context: {
            ...(item.profileId === undefined ? {} : { profileId: item.profileId }),
            ...(item.bucketId === undefined ? {} : { bucketId: item.bucketId }),
            ...(item.role === undefined ? {} : { role: item.role }),
            ...(item.projectRef === undefined ? {} : { projectRef: item.projectRef })
          },
          payload: { changes, baseRevision: record.revision }
        })
      );
    }
    await this.appendEvents(events);
  }

  public async getEvidenceCandidates(weekKey?: string): Promise<EvidenceCandidate[]> {
    const { folded } = await this.loadState();
    const at = this.now().toISOString();
    const requestedWeek = weekKey ?? isoWeekKey(this.dayKey(at));
    const profile = this.activeProfile(at);
    return this.evidenceCandidatesFromState(requestedWeek, folded, profile, at);
  }

  public async revealEvidenceSource(candidateId: string): Promise<EvidenceSourcePreview> {
    const record = await this.requireActivity(candidateId);
    const file = record.projectRef === undefined
      ? undefined
      : this.fileFromReference(record.projectRef);
    if (file !== undefined) {
      const contents = await this.options.app.vault.cachedRead(file);
      return {
        title: file.basename,
        excerpt: contents.slice(0, 1_500)
      };
    }
    return {
      title: record.title,
      excerpt: record.notes?.trim() || "No note was attached to this activity."
    };
  }

  public async saveEvidenceReview(items: EvidenceReviewItem[]): Promise<void> {
    const { folded } = await this.loadState();
    const evidenceHistory = [...folded.understanding];
    const activities = new Map(
      folded.activities.map((activity) => [activity.id, activity])
    );
    const occurredAt = this.now().toISOString();
    const events: ActivityEvent[] = [];
    for (const item of items) {
      const activityId = item.activityId ?? item.candidateId;
      const activity = activities.get(activityId);
      if (activity === undefined || activity.deleted) {
        throw new Error(`Evidence activity ${activityId} no longer exists`);
      }
      const outcomeId = item.outcomeId ?? `outcome-${activityId}`;
      if (item.outcomeState !== undefined) {
        const outcome: Outcome = {
          id: outcomeId,
          activityId,
          title: activity.title,
          state: item.outcomeState,
          artifactRefs: item.artifactRef === undefined ? [] : [item.artifactRef],
          evidenceRefs:
            item.artifactRef === undefined ||
            (item.outcomeState !== "verified" && item.outcomeState !== "effective")
              ? []
              : [item.artifactRef],
          occurredAt
        };
        const previous = folded.outcomes.find(({ id }) => id === outcome.id);
        const validation = validateOutcomeTransition(previous, outcome);
        if (!validation.valid) {
          throw new Error(validation.reason ?? "The outcome transition is invalid");
        }
        events.push(
          createEvent<OutcomeAssessedPayload>({
            deviceId: this.options.deviceId,
            actor: "human",
            trackType: "human_attention",
            kind: "outcome.assessed",
            occurredAt,
            correlation: { activityId },
            payload: { outcome }
          })
        );
      }
      if (item.understandingKind !== undefined) {
        const evidence: UnderstandingEvidence = {
          id: makeId("understanding"),
          activityId,
          outcomeId,
          title: activity.title,
          kind: item.understandingKind,
          occurredAt,
          sourceRevealedAfterResponse: item.sourceRevealedAfterResponse,
          ...(item.recallResponse === undefined
            ? {}
            : { recallResponse: item.recallResponse }),
          ...(item.artifactRef === undefined
            ? {}
            : { artifactRef: item.artifactRef }),
          ...(item.projectContext === undefined
            ? {}
            : { projectContext: item.projectContext }),
          ...(item.supportMode === undefined
            ? {}
            : { supportMode: item.supportMode })
        };
        const validation = validateUnderstandingEvidence(
          evidence,
          evidenceHistory
        );
        if (!validation.valid) {
          throw new Error(
            validation.issues.map(({ message }) => message).join(" ")
          );
        }
        evidenceHistory.push(evidence);
        events.push(
          createEvent<UnderstandingRecordedPayload>({
            deviceId: this.options.deviceId,
            actor: "human",
            trackType: "human_attention",
            kind: "understanding.recorded",
            occurredAt,
            correlation: { activityId },
            payload: { evidence }
          })
        );

      }
    }
    await this.appendEvents(events);
  }

  public async generateWeeklyReport(weekKey?: string): Promise<string> {
    const capturedAt = this.now().toISOString();
    const requestedWeek = weekKey ?? isoWeekKey(this.dayKey(capturedAt));
    const { loaded, folded } = await this.loadState();
    const profile = this.profileForWeek(requestedWeek, capturedAt);
    if (profile === undefined) throw new Error("No active alignment profile is available");
    const aggregate = aggregateWeek({
      weekKey: requestedWeek,
      activities: folded.activities,
      dayBoundaries: folded.dayBoundaries,
      profile,
      outcomes: folded.outcomes,
      understanding: folded.understanding,
      now: capturedAt,
      minimumCompleteDays: this.settings.minimumCompleteDays,
      completenessThreshold: this.settings.completenessThreshold,
      conflictCount: this.conflictCountForWeek(requestedWeek, loaded, folded),
      timeZone: this.timeZone,
      dayRolloverHour: this.settings.dayRolloverHour
    });
    const reportMarkdown = this.renderWeeklyReport(profile, aggregate, folded);
    const createdDate = this.dayKey(capturedAt);
    const fileName = `Time Alignment Review — ${requestedWeek}.md`;
    const path = normalizeVaultPath(`${this.settings.reportsFolder}/${fileName}`);
    let document: string;
    if (await this.adapter.exists(path)) {
      document = replaceOwnedReportBlock(await this.adapter.read(path), reportMarkdown);
    } else {
      const template = await this.adapter.exists(this.settings.reportTemplatePath)
        ? await this.adapter.read(this.settings.reportTemplatePath)
        : FALLBACK_REPORT_TEMPLATE;
      document = createReportFromTemplate(template, {
        createdDate,
        areaLink: this.settings.reportAreaLink,
        whyTakeaway:
          "To compare where my attention went with my life red dot using explicit, reviewable evidence.",
        reportMarkdown
      });
    }
    await writeVaultFile(this.adapter, path, document);
    return path;
  }

  public async exportData(format: ExportFormat): Promise<string> {
    const loaded = await this.loadAllEvents();
    const root = parentVaultPath(this.settings.recordsFolder);
    const timestamp = this.now().toISOString().replace(/[:.]/gu, "-");
    const path = normalizeVaultPath(
      `${root.length === 0 ? this.settings.recordsFolder : root}/exports/life-alignment-${timestamp}.${format}`
    );
    const service = new EventExportService(this.adapter);
    await service.write(path, format, loaded, {
      generatedAt: this.now().toISOString()
    });
    return path;
  }

  public getSettings(): Readonly<LifeAlignmentSettings> {
    return this.settings;
  }

  public async updateSettings(patch: Partial<LifeAlignmentSettings>): Promise<void> {
    const next = copySettings({ ...this.settings, ...patch });
    this.validateSettings(next);
    const eventStoreChanged = next.recordsFolder !== this.settings.recordsFolder;
    const profileStoreChanged = next.profilesPath !== this.settings.profilesPath;
    this.settings = next;
    if (eventStoreChanged) {
      this.eventStore = this.createEventStore();
      this.cachedState = undefined;
    }
    if (profileStoreChanged) {
      this.profileStore = this.createProfileStore();
    }
    if (patch.profiles !== undefined || profileStoreChanged) {
      await this.profileStore.save(this.settings.profiles);
    }
    await this.options.saveSettings(copySettings(this.settings));
    this.emit();
  }

  public async createAlignmentProfile(
    draft: AlignmentProfileDraft
  ): Promise<AlignmentProfile> {
    const label = draft.label.trim();
    if (label.length === 0) throw new Error("Profile label is required");
    if (draft.buckets.length === 0) throw new Error("Add at least one alignment bucket");
    for (const bucket of draft.buckets) {
      if (bucket.label.trim().length === 0) {
        throw new Error("Every alignment bucket needs a label");
      }
      if (
        bucket.targetKind !== undefined &&
        (bucket.weeklyTargetMinutes === undefined || bucket.weeklyTargetMinutes <= 0)
      ) {
        throw new Error(`Bucket ${bucket.label} needs a positive weekly target`);
      }
    }
    const normalizedLabels = draft.buckets.map(({ label: bucketLabel }) =>
      bucketLabel.trim().toLocaleLowerCase()
    );
    if (new Set(normalizedLabels).size !== normalizedLabels.length) {
      throw new Error("Alignment bucket labels must be unique");
    }
    const profile: AlignmentProfile = {
      id: makeId("profile"),
      label,
      effectiveFrom: this.now().toISOString(),
      ...(draft.sourceNotePath?.trim()
        ? {
            source: {
              notePath: draft.sourceNotePath.trim(),
              ...(draft.sourceHeading?.trim()
                ? { heading: draft.sourceHeading.trim() }
                : {})
            }
          }
        : {}),
      buckets: draft.buckets.map((bucket) => ({
        id: bucket.id ?? makeId("bucket"),
        label: bucket.label.trim(),
        kind: bucket.kind,
        ...(bucket.targetKind === undefined ? {} : { targetKind: bucket.targetKind }),
        ...(bucket.weeklyTargetMinutes === undefined
          ? {}
          : { weeklyTargetMinutes: bucket.weeklyTargetMinutes }),
        priority: bucket.priority,
        active: true
      }))
    };
    await this.profileStore.add(profile);
    await this.updateSettings({
      profiles: [...this.settings.profiles, profile],
      activeProfileId: profile.id
    });
    return profile;
  }

  public async setActiveProfile(profileId: string): Promise<void> {
    if (!this.settings.profiles.some(({ id }) => id === profileId)) {
      throw new Error(`Unknown alignment profile: ${profileId}`);
    }
    await this.updateSettings({ activeProfileId: profileId });
  }

  private createEventStore(): EventStore {
    return new EventStore(this.adapter, {
      recordsFolder: this.settings.recordsFolder,
      deviceId: this.options.deviceId
    });
  }

  private createProfileStore(): ProfileStore {
    return new ProfileStore(this.adapter, { profilesPath: this.settings.profilesPath });
  }

  private timerEnvironment(): TimerEnvironment {
    return {
      deviceId: this.options.deviceId,
      now: this.now,
      timeZone: this.timeZone
    };
  }

  private serializeActivityTransition<T>(operation: () => Promise<T>): Promise<T> {
    return this.activityTransitionQueue.run(operation);
  }

  private dayKey(instant: string): string {
    return logicalDayKey(instant, this.timeZone, this.settings.dayRolloverHour);
  }

  private activeProfile(instant: string): AlignmentProfile | undefined {
    return this.settings.profiles.find(({ id }) => id === this.settings.activeProfileId) ??
      selectEffectiveProfile(this.settings.profiles, instant);
  }


  private profileForWeek(
    weekKey: string,
    capturedAt: string
  ): AlignmentProfile | undefined {
    const currentWeek = isoWeekKey(this.dayKey(capturedAt));
    if (weekKey === currentWeek) {
      return this.activeProfile(capturedAt);
    }
    const days = isoWeekDays(weekKey);
    const weekEnd = `${days.at(-1)}T23:59:59.999Z`;
    return selectEffectiveProfile(this.settings.profiles, weekEnd);
  }

  private conflictCountForWeek(
    weekKey: string,
    loaded: EventLoadResult,
    folded: FoldedEventLog
  ): number {
    const weekDays = new Set(isoWeekDays(weekKey));
    const eventsById = new Map(loaded.events.map((event) => [event.eventId, event]));
    const eventInWeek = (eventId: string): boolean => {
      const event = eventsById.get(eventId);
      return event !== undefined && weekDays.has(this.dayKey(event.occurredAt));
    };
    const conflictCount = folded.conflicts
      .filter(({ eventId }) => eventInWeek(eventId))
      .length;
    const duplicateCount = folded.duplicateEventIds
      .filter(eventInWeek)
      .length;
    const diagnosticCount = loaded.diagnostics.filter(({ path }) => {
      const match = /(?:^|\/)(\d{4}-\d{2}-\d{2})--[^/]+\.jsonl$/u.exec(path);
      const day = match?.[1];
      return day !== undefined && weekDays.has(day);
    }).length;
    return conflictCount + duplicateCount + diagnosticCount;
  }
  private async appendEvents(events: readonly ActivityEvent[]): Promise<void> {
    if (events.length === 0) return;
    await this.eventStore.appendMany(
      events.map((event) => ({
        event,
        dayKey: eventStorageDayKey(
          event,
          this.timeZone,
          this.settings.dayRolloverHour
        )
      }))
    );
    this.cachedState = undefined;
    this.emit();
  }

  private async requireActivity(activityId: string): Promise<ActivityRecord> {
    const { folded } = await this.loadState();
    const record = folded.activities.find((activity) => activity.id === activityId);
    if (record === undefined || record.deleted) {
      throw new Error(`Activity ${activityId} does not exist`);
    }
    return record;
  }

  private async loadState(): Promise<StateSnapshot> {
    if (this.cachedState !== undefined) return this.cachedState;
    const loaded = await this.loadAllEvents();
    this.cachedState = { loaded, folded: foldEvents(loaded.events) };
    return this.cachedState;
  }

  private async loadAllEvents(): Promise<EventLoadResult> {
    const root = normalizeVaultPath(this.settings.recordsFolder);
    if (!(await this.adapter.exists(root))) return emptyLoadResult();
    const folders = [root];
    const files: string[] = [];
    for (let index = 0; index < folders.length; index += 1) {
      const folder = folders[index];
      if (folder === undefined) continue;
      const listing = await this.adapter.list(folder);
      folders.push(...listing.folders.map(normalizeVaultPath));
      files.push(
        ...listing.files
          .map(normalizeVaultPath)
          .filter((path) => path.toLocaleLowerCase().endsWith(".jsonl"))
      );
    }
    const results = await Promise.all(
      [...new Set(files)].sort().map((path) => this.eventStore.loadFile(path))
    );
    return mergeLoadResults(results);
  }


  private retentionCheckIsDue(
    activity: ActivityRecord,
    folded: FoldedEventLog,
    capturedAt: string
  ): boolean {
    const latestOutcome = folded.outcomes
      .filter((outcome) => outcome.activityId === activity.id)
      .sort((left, right) => left.occurredAt.localeCompare(right.occurredAt))
      .at(-1);
    const eligibleAt = retentionEligibleAt(
      { activityId: activity.id, outcomeId: latestOutcome?.id, title: activity.title },
      folded.understanding
    );
    if (eligibleAt === undefined || Date.parse(eligibleAt) > Date.parse(capturedAt)) {
      return false;
    }
    return !folded.understanding.some(
      (item) => item.activityId === activity.id && item.kind === "retained"
    );
  }
  private evidenceCandidatesFromState(
    weekKey: string,
    folded: FoldedEventLog,
    profile: AlignmentProfile | undefined,
    capturedAt: string
  ): EvidenceCandidate[] {
    const weekDays = new Set(isoWeekDays(weekKey));
    return folded.activities
      .filter((activity) =>
        !activity.deleted &&
        activity.actor === "human" &&
        activity.trackType === "human_attention" &&
        activity.endedAt !== undefined &&
        (weekDays.has(this.dayKey(activity.startedAt)) ||
          this.retentionCheckIsDue(activity, folded, capturedAt))
      )
      .map((activity) => {
        const outcomes = folded.outcomes
          .filter((outcome) => outcome.activityId === activity.id)
          .sort((left, right) => left.occurredAt.localeCompare(right.occurredAt));
        const understanding = folded.understanding
          .filter((item) => item.activityId === activity.id)
          .sort((left, right) => left.occurredAt.localeCompare(right.occurredAt));
        const latestOutcome = outcomes.at(-1);
        const latestUnderstanding = understanding.at(-1);
        const bucket = profile?.buckets.find(({ id }) => id === activity.bucketId);
        const duration = intervalMinutes({
          start: activity.startedAt,
          end: activity.endedAt ?? capturedAt
        });
        const retentionAt = retentionEligibleAt(
          { activityId: activity.id, outcomeId: latestOutcome?.id, title: activity.title },
          folded.understanding
        );
        return {
          id: activity.id,
          activityId: activity.id,
          ...(latestOutcome === undefined ? {} : { outcomeId: latestOutcome.id }),
          title: activity.title,
          context: `${bucket?.label ?? activity.role ?? "Unclassified"} · ${formatMinutes(duration)}`,
          ...(latestOutcome === undefined
            ? {}
            : { currentOutcomeState: latestOutcome.state }),
          ...(latestUnderstanding === undefined
            ? {}
            : { currentUnderstandingKind: latestUnderstanding.kind }),
          ...(latestUnderstanding?.artifactRef === undefined &&
          latestOutcome?.artifactRefs[0] === undefined
            ? {}
            : {
                artifactRef:
                  latestUnderstanding?.artifactRef ?? latestOutcome?.artifactRefs[0]
              }),
          eligibleForRetention:
            retentionAt !== undefined && Date.parse(retentionAt) <= Date.parse(capturedAt),
          sourceAvailable:
            Boolean(activity.notes?.trim()) ||
            (activity.projectRef !== undefined && this.fileFromReference(activity.projectRef) !== undefined)
        } satisfies EvidenceCandidate;
      })
      .sort((left, right) => {
        const leftActivity = folded.activities.find(({ id }) => id === left.activityId);
        const rightActivity = folded.activities.find(({ id }) => id === right.activityId);
        const progressWeight = { none: 0, some: 1, substantial: 2 } as const;
        const progressDifference =
          progressWeight[rightActivity?.progress ?? "none"] -
          progressWeight[leftActivity?.progress ?? "none"];
        return progressDifference ||
          (rightActivity?.endedAt ?? "").localeCompare(leftActivity?.endedAt ?? "");
      });
  }

  private bucketAllocations(
    profile: AlignmentProfile,
    buckets: ReturnType<typeof aggregateWeek>["buckets"]
  ): BucketAllocation[] {
    return buckets.map((bucket) => {
      const configured = profile.buckets.find(({ id }) => id === bucket.id);
      return {
        bucketId: bucket.id,
        label: bucket.label,
        kind: bucket.kind,
        roleMinutes: bucket.roleMinutes,
        totalMinutes: bucket.totalMinutes,
        targetActualMinutes: bucket.measuredMinutes,
        ...(configured?.targetKind === undefined
          ? {}
          : { targetKind: configured.targetKind }),
        ...(configured?.weeklyTargetMinutes === undefined
          ? {}
          : { targetMinutes: configured.weeklyTargetMinutes }),
        priority: bucket.priority
      };
    });
  }

  private renderWeeklyReport(
    profile: AlignmentProfile,
    aggregate: ReturnType<typeof aggregateWeek>,
    folded: FoldedEventLog
  ): string {
    const lines = [
      `# Life Alignment Review — ${aggregate.weekKey}`,
      "",
      `Profile: ${profile.label}`,
      "",
      "## Evidence quality",
      "",
      `- Status: ${STATUS_LABELS[aggregate.evidenceStatus.status]}`,
      `- Completed waking days: ${String(aggregate.completedDayCount)}`,
      `- Capture completeness: ${String(Math.round(aggregate.captureCompleteness * 100))}%`,
      `- Human attention captured: ${formatMinutes(aggregate.humanAttentionMinutes)}`,
      `- Unresolved conflicts or overlaps: ${String(aggregate.conflictCount + aggregate.overlapCount)}`
    ];
    for (const reason of aggregate.evidenceStatus.reasons) {
      lines.push(`- ${reason}`);
    }
    lines.push(
      "",
      "## Attention versus life red dot",
      "",
      "| Path or foundation | Role measured | Actual | Weekly target |",
      "|---|---|---:|---:|"
    );
    for (const bucket of aggregate.buckets) {
      const roleMeasured = bucket.kind === "red_dot"
        ? "Direct only"
        : bucket.kind === "foundation" ? "Foundation only" : "All roles";
      const target = bucket.weeklyTargetMinutes === undefined
        ? "Not set"
        : `${bucket.targetKind === "maximum" ? "≤" : "≥"} ${formatMinutes(bucket.weeklyTargetMinutes)}`;
      lines.push(
        `| ${escapeTableCell(bucket.label)} | ${roleMeasured} | ${formatMinutes(bucket.measuredMinutes)} | ${target} |`
      );
    }
    lines.push("", "## Outcomes", "");
    const outcomeEntries = Object.entries(aggregate.outcomeCounts);
    if (outcomeEntries.length === 0) {
      lines.push("No outcomes were assessed this week.");
    } else {
      for (const [state, count] of outcomeEntries) {
        lines.push(`- ${state.replace(/_/gu, " ")}: ${String(count)}`);
      }
    }
    lines.push("", "## Understanding evidence", "");
    const understandingEntries = Object.entries(aggregate.understandingCounts)
      .filter(([, count]) => count > 0);
    if (understandingEntries.length === 0) {
      lines.push("No understanding claims were recorded this week.");
    } else {
      for (const [kind, count] of understandingEntries) {
        lines.push(`- ${kind.replace(/_/gu, " ")}: ${String(count)}`);
      }
    }
    lines.push("", "## Delegated AI concurrency", "");
    if (aggregate.delegatedAi.workstreamCount === 0) {
      lines.push(
        "No delegated-AI workstreams were recorded this week. Manual parallel capture is available; automatic AI monitoring remains opt-in future work. Delegated workstream duration never inflates human-attention totals."
      );
    } else {
      lines.push(
        `- Wall-clock coverage: ${formatMinutes(aggregate.delegatedAi.wallClockCoverageMinutes)}`,
        `- Summed open duration: ${formatMinutes(aggregate.delegatedAi.summedRuntimeMinutes)}`,
        `- Peak concurrency: ${String(aggregate.delegatedAi.peakConcurrency)}`
      );
    }
    lines.push("", "## Next-week experiments", "");
    const experiments = this.weeklyExperiments(aggregate);
    for (const experiment of experiments) lines.push(`- ${experiment}`);
    lines.push(
      "",
      "## Data limitations",
      "",
      "This review is descriptive evidence, not a numeric life-alignment score. Gaps, unclassified time, unresolved conflicts, and unreviewed outcomes can change the conclusion."
    );
    const reviewedActivityIds = new Set(
      folded.outcomes.map(({ activityId }) => activityId)
    );
    const unreviewed = folded.activities.filter((activity) =>
      !activity.deleted &&
      activity.actor === "human" &&
      activity.trackType === "human_attention" &&
      activity.endedAt !== undefined &&
      !reviewedActivityIds.has(activity.id)
    ).length;
    if (unreviewed > 0) {
      lines.push("", `${String(unreviewed)} completed activities still have unassessed outcomes.`);
    }
    return lines.join("\n");
  }

  private weeklyExperiments(
    aggregate: ReturnType<typeof aggregateWeek>
  ): string[] {
    if (aggregate.evidenceStatus.status === "insufficient_evidence") {
      return [
        "Start and end each waking day, then fill the largest gaps before interpreting alignment.",
        "Classify activities in one batch at the end of the day."
      ];
    }
    const experiments: string[] = [];
    for (const bucket of aggregate.buckets) {
      if (bucket.weeklyTargetMinutes === undefined || bucket.targetRatio === undefined) continue;
      if (bucket.targetKind === "maximum" && bucket.targetRatio > 1) {
        experiments.push(
          `Put a named replacement activity in front of the main trigger for ${bucket.label}.`
        );
      } else if (bucket.targetKind !== "maximum" && bucket.targetRatio < 0.8) {
        experiments.push(
          `Reserve one protected block for ${bucket.label} before discretionary work.`
        );
      }
    }
    if (experiments.length === 0) {
      experiments.push(
        "Keep the current allocation for one more week and test whether outcomes improve, not just time spent."
      );
    }
    return experiments.slice(0, 3);
  }

  private fileFromReference(reference: string): TFile | undefined {
    const match = /^\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|[^\]]+)?\]\]$/u.exec(
      reference.trim()
    );
    const linkpath = match?.[1] ?? reference.trim();
    if (linkpath.length === 0) return undefined;
    const cached = this.options.app.metadataCache.getFirstLinkpathDest(
      linkpath,
      ""
    );
    if (cached instanceof TFile) return cached;
    const candidate = linkpath.endsWith(".md") ? linkpath : `${linkpath}.md`;
    try {
      const direct = this.options.app.vault.getAbstractFileByPath(
        normalizeVaultPath(candidate)
      );
      return direct instanceof TFile ? direct : undefined;
    } catch {
      return undefined;

    }
  }
  private validateSettings(settings: LifeAlignmentSettings): void {
    for (const [label, path] of [
      ["Records folder", settings.recordsFolder],
      ["Profiles path", settings.profilesPath],
      ["Reports folder", settings.reportsFolder],
      ["Report template path", settings.reportTemplatePath]
    ] as const) {
      if (normalizeVaultPath(path).length === 0) throw new Error(`${label} is required`);
    }
    if (
      !Number.isInteger(settings.dayRolloverHour) ||
      settings.dayRolloverHour < 0 ||
      settings.dayRolloverHour > 23
    ) throw new Error("Day rollover hour must be an integer from 0 through 23");
    if (!Number.isInteger(settings.minimumCompleteDays) || settings.minimumCompleteDays < 1) {
      throw new Error("Minimum complete days must be a positive integer");
    }
    if (settings.completenessThreshold < 0 || settings.completenessThreshold > 1) {
      throw new Error("Completeness threshold must be between 0 and 1");
    }
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }
}

function createObsidianVaultAdapter(app: App): VaultAdapterLike {
  return {
    exists: (path) => app.vault.adapter.exists(path),
    read: (path) => app.vault.adapter.read(path),
    write: (path, data) => app.vault.adapter.write(path, data),
    append: (path, data) => app.vault.adapter.append(path, data),
    mkdir: (path) => app.vault.adapter.mkdir(path),
    list: async (path) => {
      const listed = await app.vault.adapter.list(path);
      return { files: listed.files, folders: listed.folders };
    }
  };
}

export function normalizeSettings(
  stored: Partial<LifeAlignmentSettings> | undefined
): LifeAlignmentSettings {
  return copySettings({
    ...DEFAULT_SETTINGS,
    ...stored,
    profiles: Array.isArray(stored?.profiles) ? stored.profiles : [],
    recentTitles: Array.isArray(stored?.recentTitles) ? stored.recentTitles : []
  });
}
