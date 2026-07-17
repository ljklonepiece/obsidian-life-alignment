import {
  App,
  ItemView,
  Notice,
  Workspace,
  WorkspaceLeaf
} from "obsidian";
import { VIEW_TYPE_LIFE_ALIGNMENT } from "../constants";
import type { ActivityRecord, AlignmentRole } from "../core/types";
import {
  clearElement,
  createBadge,
  createButton,
  createEmptyState,
  createProgress,
  durationBetween,
  formatClock,
  formatDuration,
  formatPercent,
  showError
} from "./components";
import type {
  BucketAllocation,
  DashboardSnapshot,
  LifeAlignmentUiController
} from "./contracts";
import {
  ManualActivityEditorModal,
  ParallelActivityModal,
  QuickActivityModal,
  WorkstreamDeleteModal
} from "./activity-modals";
import { BatchClassificationModal } from "./classification-modal";
import { WeeklyEvidenceReviewModal } from "./evidence-modal";

const ROLE_LABELS: Record<AlignmentRole, string> = {
  direct: "Direct",
  enabling: "Enabling",
  foundation: "Foundation",
  obligation: "Obligation",
  drift: "Drift"
};

export class LifeAlignmentDashboardView extends ItemView {
  private unsubscribe?: () => void;
  private refreshGeneration = 0;
  private isClosed = false;

  constructor(
    leaf: WorkspaceLeaf,
    private readonly hostApp: App,
    private readonly controller: LifeAlignmentUiController
  ) {
    super(leaf);
  }

  getViewType(): string {
    return VIEW_TYPE_LIFE_ALIGNMENT;
  }

  getDisplayText(): string {
    return "Life Alignment";
  }

  getIcon(): string {
    return "activity";
  }

  async onOpen(): Promise<void> {
    this.isClosed = false;
    const root = this.getRoot();
    root.addClass("life-alignment-dashboard");
    root.setAttribute("aria-live", "polite");
    this.unsubscribe = this.controller.subscribe(() => this.requestRefresh());
    this.registerInterval(
      window.setInterval(() => this.requestRefresh(), 60_000)
    );
    await this.refresh();
  }

  async onClose(): Promise<void> {
    this.isClosed = true;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
  }

  /** Public refresh hook for commands and workspace-wide refresh helpers. */
  requestRefresh(): void {
    void this.refresh();
  }

  private getRoot(): HTMLElement {
    return (this.containerEl.children[1] as HTMLElement | undefined) ?? this.containerEl;
  }

  private async refresh(): Promise<void> {
    const generation = ++this.refreshGeneration;
    try {
      const snapshot = await this.controller.getDashboardSnapshot();
      if (this.isClosed || generation !== this.refreshGeneration) return;
      this.render(snapshot);
    } catch (error) {
      if (this.isClosed || generation !== this.refreshGeneration) return;
      const root = this.getRoot();
      clearElement(root);
      const state = createEmptyState(
        root,
        "The dashboard could not be loaded",
        error instanceof Error ? error.message : "An unexpected error occurred."
      );
      createButton(state, "Try again", () => this.refresh(), { cta: true });
    }
  }

  private render(snapshot: DashboardSnapshot): void {
    const root = this.getRoot();
    clearElement(root);
    root.addClass("life-alignment-dashboard");

    this.renderHeader(root, snapshot);
    this.renderCurrentActivity(root, snapshot);
    this.renderParallelActivities(root, snapshot);
    this.renderMetrics(root, snapshot);
    this.renderTimeline(root, snapshot);
    this.renderAllocations(root, snapshot);
    this.renderReview(root, snapshot);
  }

  private renderHeader(parent: HTMLElement, snapshot: DashboardSnapshot): void {
    const header = parent.createEl("header", { cls: "life-alignment-header" });
    const heading = header.createDiv({ cls: "life-alignment-header__copy" });
    heading.createEl("h1", { text: "Life Alignment" });
    heading.createEl("p", {
      text: snapshot.activeProfile
        ? `Viewing ${snapshot.activeProfile.label}`
        : "Track your attention, then compare it with what matters."
    });

    const actions = header.createDiv({ cls: "life-alignment-actions" });
    if (!snapshot.today.wakingStartedAt) {
      createButton(
        actions,
        "Start day",
        async () => {
          await this.controller.startDay();
          this.requestRefresh();
        },
        { cta: true }
      );
    } else if (!snapshot.today.wakingEndedAt) {
      createButton(actions, "End day", async () => {
        await this.controller.endDay();
        this.requestRefresh();
      });
    }
    createButton(
      actions,
      "Add past activity",
      () => {
        new ManualActivityEditorModal(
          this.hostApp,
          this.controller,
          snapshot.activeProfile
        ).open();
      }
    );
  }

  private renderCurrentActivity(
    parent: HTMLElement,
    snapshot: DashboardSnapshot
  ): void {
    const card = parent.createEl("section", {
      cls: "life-alignment-now life-alignment-panel"
    });
    card.setAttribute("aria-labelledby", "life-alignment-now-title");
    const copy = card.createDiv({ cls: "life-alignment-now__copy" });
    copy.createEl("h2", {
      text: snapshot.currentActivity ? "In progress" : "What are you doing now?",
      attr: { id: "life-alignment-now-title" }
    });

    if (snapshot.currentActivity) {
      copy.createDiv({
        text: snapshot.currentActivity.title,
        cls: "life-alignment-now__title"
      });
      copy.createDiv({
        text: `${formatDuration(
          durationBetween(snapshot.currentActivity.startedAt, snapshot.capturedAt)
        )} since ${formatClock(snapshot.currentActivity.startedAt)}`,
        cls: "life-alignment-muted"
      });
      const focusedWorkstream = snapshot.activeParallelActivities.find(
        (activity) => activity.id === snapshot.currentActivity?.workstreamId
      );
      if (snapshot.currentActivity.workstreamId) {
        const link = copy.createDiv({ cls: "life-alignment-now__link" });
        createBadge(link, "Focused workstream", "good");
        link.createSpan({
          text: focusedWorkstream?.title ?? snapshot.currentActivity.title
        });
      }
    } else {
      copy.createEl("p", {
        text: "Starting takes only a title. You can classify it later.",
        cls: "life-alignment-muted"
      });
    }

    const actions = card.createDiv({ cls: "life-alignment-actions" });
    createButton(
      actions,
      snapshot.currentActivity ? "Switch activity" : "Start activity",
      () => {
        new QuickActivityModal(
          this.hostApp,
          this.controller,
          snapshot.currentActivity
        ).open();
      },
      { cta: !snapshot.currentActivity }
    );
    if (snapshot.currentActivity) {
      createButton(
        actions,
        "Stop",
        async () => {
          await this.controller.stopActivity();
          this.requestRefresh();
        },
        { cta: true }
      );
    }
  }

  private renderParallelActivities(
    parent: HTMLElement,
    snapshot: DashboardSnapshot
  ): void {
    const section = parent.createEl("section", {
      cls: "life-alignment-parallel life-alignment-panel"
    });
    section.setAttribute("aria-labelledby", "life-alignment-parallel-title");
    const heading = section.createDiv({ cls: "life-alignment-section-heading" });
    const copy = heading.createDiv();
    copy.createEl("h2", {
      text: "Parallel workstreams",
      attr: { id: "life-alignment-parallel-title" }
    });
    copy.createEl("p", {
      text: "Delegated workstreams stay open while Focus A → B → A creates linked human-attention segments. Ambient processes are passive only."
    });
    createButton(
      heading,
      "Start parallel activity",
      () => new ParallelActivityModal(this.hostApp, this.controller).open(),
      { cta: snapshot.activeParallelActivities.length === 0 }
    );

    if (snapshot.activeParallelActivities.length === 0) {
      section.createEl("p", {
        text: "No parallel workstreams are active. Start A and B, then use Focus to move your single human-attention timer between them without closing either one.",
        cls: "life-alignment-note"
      });
      return;
    }

    const list = section.createDiv({ cls: "life-alignment-parallel__list" });
    list.setAttribute("role", "list");
    for (const activity of snapshot.activeParallelActivities) {
      const isDelegated = activity.trackType === "delegated_ai";
      const isFocused =
        isDelegated && snapshot.currentActivity?.workstreamId === activity.id;
      const row = list.createDiv({ cls: "life-alignment-parallel__item" });
      row.setAttribute("role", "listitem");
      if (isFocused) {
        row.addClass("is-focused");
        row.setAttribute("aria-current", "true");
      }
      const body = row.createDiv({ cls: "life-alignment-parallel__body" });
      body.createDiv({
        text: activity.title,
        cls: "life-alignment-parallel__title"
      });
      const meta = body.createDiv({ cls: "life-alignment-activity__meta" });
      createBadge(meta, isDelegated ? "Delegated AI" : "Ambient · passive");
      if (isFocused) createBadge(meta, "Focused", "good");
      meta.createSpan({
        text: `${formatDuration(
          durationBetween(activity.startedAt, snapshot.capturedAt)
        )} since ${formatClock(activity.startedAt)}`
      });

      const actions = row.createDiv({ cls: "life-alignment-parallel__actions" });
      if (isDelegated && !isFocused) {
        createButton(
          actions,
          "Focus",
          async () => {
            await this.controller.focusParallelActivity(activity.id);
            this.requestRefresh();
          },
          {
            cta: true,
            ariaLabel: `Focus ${activity.title} without stopping parallel workstreams`
          }
        );
      }
      createButton(
        actions,
        "Stop",
        async () => {
          await this.controller.stopParallelActivity(activity.id);
          this.requestRefresh();
        },
        { ariaLabel: `Stop parallel activity ${activity.title}` }
      );
      createButton(
        actions,
        "Delete recording",
        () => {
          new WorkstreamDeleteModal(
            this.hostApp,
            this.controller,
            activity,
            isFocused
          ).open();
        },
        {
          destructive: true,
          ariaLabel: `Delete parallel activity recording ${activity.title}`
        }
      );
    }
    section.createEl("p", {
      text: "Focus moves the single human-attention timer. Stop keeps elapsed workstream history; Delete recording removes a mistaken entry. Ambient processes remain passive.",
      cls: "life-alignment-note"
    });
  }

  private renderMetrics(parent: HTMLElement, snapshot: DashboardSnapshot): void {
    const grid = parent.createDiv({ cls: "life-alignment-metrics" });
    this.renderMetric(
      grid,
      "Human attention",
      formatDuration(snapshot.today.trackedHumanMinutes),
      "Tracked today"
    );
    const completeness = this.renderMetric(
      grid,
      "Capture completeness",
      formatPercent(snapshot.today.completeness),
      snapshot.today.wakingMinutes > 0
        ? `${formatDuration(snapshot.today.wakingMinutes)} waking time`
        : "Start your day to measure"
    );
    createProgress(
      completeness,
      snapshot.today.completeness,
      "Capture completeness",
      {
        tone: snapshot.today.completeness >= 0.7 ? "good" : "warning"
      }
    );
    this.renderMetric(
      grid,
      "Needs classification",
      String(snapshot.week.unclassifiedCount),
      "Activities this week"
    );
    const hasDelegatedAi =
      snapshot.hasDelegatedAiData ||
      snapshot.activeParallelActivities.some(
        (activity) => activity.trackType === "delegated_ai"
      );
    if (hasDelegatedAi) {
      this.renderMetric(
        grid,
        "Delegated coverage",
        formatDuration(snapshot.week.aiActiveCoverageMinutes),
        "Wall-clock union; never added to human attention"
      );
      this.renderMetric(
        grid,
        "Summed open duration",
        formatDuration(snapshot.week.aiSummedRuntimeMinutes),
        `Across overlaps · peak ${snapshot.week.aiPeakConcurrency} concurrent`
      );
    }
  }

  private renderMetric(
    parent: HTMLElement,
    label: string,
    value: string,
    detail: string
  ): HTMLDivElement {
    const card = parent.createDiv({ cls: "life-alignment-metric" });
    card.createDiv({ text: label, cls: "life-alignment-metric__label" });
    card.createDiv({ text: value, cls: "life-alignment-metric__value" });
    card.createDiv({ text: detail, cls: "life-alignment-metric__detail" });
    return card;
  }

  private renderTimeline(parent: HTMLElement, snapshot: DashboardSnapshot): void {
    const section = parent.createEl("section", { cls: "life-alignment-panel" });
    const header = section.createDiv({ cls: "life-alignment-section-heading" });
    const copy = header.createDiv();
    copy.createEl("h2", { text: "Today" });
    copy.createEl("p", {
      text: snapshot.today.wakingStartedAt
        ? `${formatClock(snapshot.today.wakingStartedAt)} to ${
            snapshot.today.wakingEndedAt
              ? formatClock(snapshot.today.wakingEndedAt)
              : "now"
          }`
        : "Your waking-day timeline will appear here."
    });

    const humanActivities = snapshot.today.activities
      .filter((activity) => activity.trackType === "human_attention" && !activity.deleted)
      .sort((a, b) => a.startedAt.localeCompare(b.startedAt));
    const aiActivities = snapshot.today.activities
      .filter((activity) => activity.trackType === "delegated_ai" && !activity.deleted)
      .sort((a, b) => a.startedAt.localeCompare(b.startedAt));

    const ambientActivities = snapshot.today.activities
      .filter((activity) => activity.trackType === "ambient" && !activity.deleted)
      .sort((a, b) => a.startedAt.localeCompare(b.startedAt));

    if (humanActivities.length === 0 && snapshot.today.gaps.length === 0) {
      createEmptyState(
        section,
        "No attention records yet",
        "Start an activity now or add a past activity."
      );
    } else {
      this.renderTimelineLane(
        section,
        "Human attention",
        humanActivities,
        snapshot,
        true
      );
      if (snapshot.today.gaps.length > 0) {
        const gaps = section.createDiv({ cls: "life-alignment-gaps" });
        gaps.createEl("h3", { text: "Unrecorded gaps" });
        for (const gap of snapshot.today.gaps) {
          const row = gaps.createDiv({ cls: "life-alignment-gap" });
          row.createDiv({
            text: `${formatClock(gap.startedAt)}–${formatClock(gap.endedAt)}`
          });
          row.createDiv({
            text: formatDuration(gap.durationMinutes),
            cls: "life-alignment-muted"
          });
          createButton(
            row,
            "Fill gap",
            () => {
              new ManualActivityEditorModal(
                this.hostApp,
                this.controller,
                snapshot.activeProfile,
                undefined,
                { startedAt: gap.startedAt, endedAt: gap.endedAt }
              ).open();
            },
            { ariaLabel: `Fill gap from ${formatClock(gap.startedAt)} to ${formatClock(gap.endedAt)}` }
          );
        }
      }
    }

    if (aiActivities.length > 0) {
      this.renderTimelineLane(
        section,
        "Delegated AI workstreams",
        aiActivities,
        snapshot,
        false
      );
    }
    if (ambientActivities.length > 0) {
      this.renderTimelineLane(
        section,
        "Ambient processes",
        ambientActivities,
        snapshot,
        false
      );
    }
    section.createEl("p", {
      text:
        aiActivities.length > 0 || ambientActivities.length > 0
          ? "Parallel workstreams may overlap. Their open duration stays separate from human attention. Select a workstream to delete a mistaken recording."
          : "No parallel workstreams have been recorded today. Start one without interrupting your human-attention timer.",
      cls: "life-alignment-note"
    });
  }

  private renderTimelineLane(
    parent: HTMLElement,
    title: string,
    activities: ActivityRecord[],
    snapshot: DashboardSnapshot,
    editable: boolean
  ): void {
    const lane = parent.createDiv({ cls: "life-alignment-timeline" });
    lane.createEl("h3", { text: title });
    const list = lane.createDiv({ cls: "life-alignment-timeline__list" });
    for (const activity of activities) {
      const row = list.createEl("button", {
        cls: "life-alignment-activity"
      });
      row.type = "button";
      if (editable) {
        row.setAttribute("aria-label", `Edit ${activity.title}`);
        row.addEventListener("click", () => {
          new ManualActivityEditorModal(
            this.hostApp,
            this.controller,
            snapshot.activeProfile,
            activity
          ).open();
        });
      } else {
        const isFocused = snapshot.currentActivity?.workstreamId === activity.id;
        row.setAttribute(
          "aria-label",
          `Delete workstream recording ${activity.title}`
        );
        row.addEventListener("click", () => {
          new WorkstreamDeleteModal(
            this.hostApp,
            this.controller,
            activity,
            isFocused
          ).open();
        });
      }
      const time = row.createDiv({ cls: "life-alignment-activity__time" });
      time.createSpan({ text: formatClock(activity.startedAt) });
      time.createSpan({ text: activity.endedAt ? formatClock(activity.endedAt) : "Now" });
      const body = row.createDiv({ cls: "life-alignment-activity__body" });
      body.createDiv({ text: activity.title, cls: "life-alignment-activity__title" });
      const meta = body.createDiv({ cls: "life-alignment-activity__meta" });
      meta.createSpan({
        text: formatDuration(
          durationBetween(activity.startedAt, activity.endedAt ?? snapshot.capturedAt)
        )
      });
      if (activity.bucketLabelSnapshot) {
        meta.createSpan({ text: activity.bucketLabelSnapshot });
      }
      if (activity.role) meta.createSpan({ text: ROLE_LABELS[activity.role] });
      if (activity.trackType === "human_attention" && activity.workstreamId) {
        const linkedWorkstream =
          snapshot.today.activities.find(
            (candidate) => candidate.id === activity.workstreamId
          ) ??
          snapshot.activeParallelActivities.find(
            (candidate) => candidate.id === activity.workstreamId
          );
        createBadge(
          meta,
          linkedWorkstream
            ? `Focus: ${linkedWorkstream.title}`
            : `Focus: ${activity.title} · workstream deleted`
        );
      }
      if (activity.aiAssisted) createBadge(meta, "AI-assisted");
      if (!editable) createBadge(meta, "Select to delete", "danger");
    }
  }

  private renderAllocations(parent: HTMLElement, snapshot: DashboardSnapshot): void {
    const section = parent.createEl("section", { cls: "life-alignment-panel" });
    const heading = section.createDiv({ cls: "life-alignment-section-heading" });
    const copy = heading.createDiv();
    copy.createEl("h2", { text: `This week · ${snapshot.week.weekKey}` });
    copy.createEl("p", {
      text: `${snapshot.week.completedDays} completed days · ${formatDuration(
        snapshot.week.humanAttentionMinutes
      )} human attention`
    });

    if (snapshot.week.allocations.length === 0) {
      createEmptyState(
        section,
        "No classified time yet",
        "Classify activities to compare attention with your current profile."
      );
      return;
    }

    const list = section.createDiv({ cls: "life-alignment-allocations" });
    for (const allocation of snapshot.week.allocations) {
      this.renderAllocation(list, allocation);
    }
  }

  private renderAllocation(parent: HTMLElement, allocation: BucketAllocation): void {
    const card = parent.createDiv({ cls: "life-alignment-allocation" });
    const header = card.createDiv({ cls: "life-alignment-allocation__header" });
    const title = header.createDiv();
    title.createEl("h3", { text: allocation.label });
    const labels: string[] = [];
    for (const role of Object.keys(ROLE_LABELS) as AlignmentRole[]) {
      const minutes = allocation.roleMinutes[role] ?? 0;
      if (minutes > 0) labels.push(`${ROLE_LABELS[role]} ${formatDuration(minutes)}`);
    }
    title.createDiv({
      text: labels.length > 0 ? labels.join(" · ") : "No classified time",
      cls: "life-alignment-muted"
    });
    header.createDiv({
      text: formatDuration(allocation.totalMinutes),
      cls: "life-alignment-allocation__value"
    });
    if (allocation.targetMinutes !== undefined && allocation.targetMinutes > 0) {
      const targetLabel =
        allocation.targetKind === "maximum" ? "weekly maximum" : "weekly minimum";
      const targetActual =
        allocation.targetActualMinutes ?? allocation.totalMinutes;
      createProgress(
        card,
        targetActual,
        `${allocation.label}: ${formatDuration(targetActual)} of ${formatDuration(
          allocation.targetMinutes
        )} ${targetLabel}`,
        {
          maximum: allocation.targetMinutes,
          tone:
            allocation.targetKind === "maximum" &&
            targetActual > allocation.targetMinutes
              ? "warning"
              : "normal"
        }
      );
      card.createDiv({
        text: `${targetLabel}: ${formatDuration(allocation.targetMinutes)}`,
        cls: "life-alignment-target"
      });
    }
  }

  private renderReview(parent: HTMLElement, snapshot: DashboardSnapshot): void {
    const section = parent.createEl("section", {
      cls: "life-alignment-panel life-alignment-review"
    });
    const heading = section.createDiv({ cls: "life-alignment-section-heading" });
    const copy = heading.createDiv();
    copy.createEl("h2", { text: "Weekly evidence" });
    const status = snapshot.week.status.status;
    const labels: Record<typeof status, string> = {
      insufficient_evidence: "Insufficient evidence",
      on_course: "On course",
      mixed: "Mixed",
      needs_attention: "Needs attention"
    };
    const tones: Record<typeof status, "neutral" | "good" | "warning" | "danger"> = {
      insufficient_evidence: "neutral",
      on_course: "good",
      mixed: "warning",
      needs_attention: "danger"
    };
    createBadge(copy, labels[status], tones[status]);
    for (const reason of snapshot.week.status.reasons.slice(0, 3)) {
      section.createEl("p", { text: reason, cls: "life-alignment-review__reason" });
    }
    if (snapshot.week.conflictCount > 0) {
      section.createEl("p", {
        text: `${snapshot.week.conflictCount} unresolved conflicts prevent an alignment conclusion.`,
        cls: "life-alignment-callout is-warning"
      });
    }
    const actions = section.createDiv({ cls: "life-alignment-actions" });
    createButton(
      actions,
      snapshot.week.unclassifiedCount > 0
        ? `Classify ${snapshot.week.unclassifiedCount}`
        : "Classification inbox",
      () => {
        new BatchClassificationModal(
          this.hostApp,
          this.controller,
          snapshot.activeProfile
        ).open();
      }
    );
    createButton(
      actions,
      snapshot.week.evidenceCandidateCount > 0
        ? `Review evidence (${snapshot.week.evidenceCandidateCount})`
        : "Review evidence",
      () => {
        new WeeklyEvidenceReviewModal(
          this.hostApp,
          this.controller,
          snapshot.week.weekKey
        ).open();
      }
    );
    createButton(
      actions,
      "Generate review note",
      async () => {
        const path = await this.controller.generateWeeklyReport(snapshot.week.weekKey);
        new Notice(`Review created at ${path}`);
      },
      { cta: true }
    );
  }
}

/** Refresh all open dashboard leaves without retaining view instances in main.ts. */
export function refreshLifeAlignmentViews(workspace: Workspace): void {
  for (const leaf of workspace.getLeavesOfType(VIEW_TYPE_LIFE_ALIGNMENT)) {
    if (leaf.view instanceof LifeAlignmentDashboardView) {
      leaf.view.requestRefresh();
    }
  }
}

export function notifyUiError(error: unknown): void {
  showError(error);
}
