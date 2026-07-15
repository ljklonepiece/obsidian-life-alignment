import { App, Modal, Notice } from "obsidian";
import type {
  ActivityRecord,
  AlignmentProfile,
  AlignmentRole,
  EnergyEffect,
  ProgressRating
} from "../core/types";
import {
  clearElement,
  connectLabel,
  createButton,
  createEmptyState,
  createField,
  createOption,
  durationBetween,
  formatClock,
  formatDuration,
  normalizeWikiLink,
  setDialogTitle,
  showError
} from "./components";
import type {
  ClassificationItem,
  LifeAlignmentUiController
} from "./contracts";

interface ClassificationControls {
  activity: ActivityRecord;
  bucket: HTMLSelectElement;
  role: HTMLSelectElement;
  project: HTMLInputElement;
  aiAssisted: HTMLInputElement;
  energy: HTMLSelectElement;
  progress: HTMLSelectElement;
}

export class BatchClassificationModal extends Modal {
  private controls: ClassificationControls[] = [];

  constructor(
    app: App,
    private readonly controller: LifeAlignmentUiController,
    private readonly profile?: AlignmentProfile
  ) {
    super(app);
  }

  onOpen(): void {
    clearElement(this.contentEl);
    this.contentEl.addClass("life-alignment-modal", "life-alignment-modal--large");
    setDialogTitle(this.contentEl, "Classification inbox");
    this.contentEl.createEl("p", {
      text: "Classify activities after the fact, when their purpose is clearer. Only rows with both a path and a role will be saved.",
      cls: "life-alignment-modal__intro"
    });
    const loading = this.contentEl.createDiv({
      text: "Loading unclassified activities…",
      cls: "life-alignment-loading"
    });
    void this.controller
      .getUnclassifiedActivities()
      .then((activities) => {
        loading.remove();
        this.renderActivities(activities);
      })
      .catch((error) => {
        loading.remove();
        showError(error);
        createEmptyState(
          this.contentEl,
          "Inbox unavailable",
          error instanceof Error ? error.message : "The activities could not be loaded."
        );
      });
  }

  onClose(): void {
    this.controls = [];
    clearElement(this.contentEl);
  }

  private renderActivities(activities: ActivityRecord[]): void {
    if (activities.length === 0) {
      const empty = createEmptyState(
        this.contentEl,
        "Inbox clear",
        "All recorded activities have a path and a role."
      );
      createButton(empty, "Close", () => this.close(), { cta: true });
      return;
    }

    if (!this.profile || this.profile.buckets.filter((bucket) => bucket.active).length === 0) {
      this.contentEl.createEl("p", {
        text: "No active alignment profile is configured. Create one in Life Alignment settings before classifying activities.",
        cls: "life-alignment-callout is-warning"
      });
    }

    const form = this.contentEl.createEl("form", { cls: "life-alignment-form" });
    const list = form.createDiv({ cls: "life-alignment-inbox" });
    for (const [index, activity] of activities.entries()) {
      this.controls.push(this.renderActivity(list, activity, index));
    }

    const footer = form.createDiv({ cls: "life-alignment-modal__sticky-actions" });
    const status = footer.createDiv({
      text: `${activities.length} activities in inbox`,
      cls: "life-alignment-muted"
    });
    createButton(footer, "Cancel", () => this.close());
    const save = footer.createEl("button", {
      text: "Save classified",
      cls: "mod-cta"
    });
    save.type = "submit";

    const updateStatus = (): void => {
      const count = this.controls.filter(
        (control) => control.bucket.value && control.role.value
      ).length;
      status.setText(
        count > 0
          ? `${count} of ${activities.length} ready to save`
          : `${activities.length} activities in inbox`
      );
      save.disabled = count === 0;
    };
    for (const control of this.controls) {
      control.bucket.addEventListener("change", updateStatus);
      control.role.addEventListener("change", updateStatus);
    }
    updateStatus();

    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const items = this.collectReadyItems();
      if (items.length === 0) return;
      save.disabled = true;
      save.setAttribute("aria-busy", "true");
      void this.controller
        .classifyActivities(items)
        .then(() => {
          new Notice(`${items.length} activities classified`);
          this.close();
        })
        .catch(showError)
        .finally(() => {
          save.disabled = false;
          save.removeAttribute("aria-busy");
        });
    });
  }

  private renderActivity(
    parent: HTMLElement,
    activity: ActivityRecord,
    index: number
  ): ClassificationControls {
    const fieldset = parent.createEl("fieldset", {
      cls: "life-alignment-inbox-item"
    });
    const legend = fieldset.createEl("legend");
    legend.createSpan({ text: activity.title });
    legend.createSpan({
      text: `${formatClock(activity.startedAt)}–${
        activity.endedAt ? formatClock(activity.endedAt) : "now"
      } · ${formatDuration(
        durationBetween(activity.startedAt, activity.endedAt ?? new Date().toISOString())
      )}`,
      cls: "life-alignment-inbox-item__time"
    });

    const grid = fieldset.createDiv({ cls: "life-alignment-field-grid" });
    const bucketField = createField(grid, "Path or foundation");
    const bucket = bucketField.control.createEl("select");
    connectLabel(bucketField.labelEl, bucket, `life-alignment-inbox-bucket-${index}`);
    createOption(bucket, "", "Choose…", !activity.bucketId);
    for (const item of this.profile?.buckets.filter((candidate) => candidate.active) ?? []) {
      createOption(bucket, item.id, item.label, item.id === activity.bucketId);
    }

    const roleField = createField(grid, "Role");
    const role = roleField.control.createEl("select");
    connectLabel(roleField.labelEl, role, `life-alignment-inbox-role-${index}`);
    createOption(role, "", "Choose…", !activity.role);
    createOption(role, "direct", "Direct progress", activity.role === "direct");
    createOption(role, "enabling", "Enabling work", activity.role === "enabling");
    createOption(role, "foundation", "Life foundation", activity.role === "foundation");
    createOption(role, "obligation", "Obligation", activity.role === "obligation");
    createOption(role, "drift", "Drift", activity.role === "drift");

    const details = fieldset.createEl("details", { cls: "life-alignment-inbox-item__details" });
    details.createEl("summary", { text: "Optional details" });
    const detailGrid = details.createDiv({ cls: "life-alignment-field-grid" });
    const projectField = createField(detailGrid, "Related note or project");
    const project = projectField.control.createEl("input", {
      type: "text",
      placeholder: "A note name or [[wikilink]]"
    });
    project.value = activity.projectRef ?? "";
    connectLabel(projectField.labelEl, project, `life-alignment-inbox-project-${index}`);

    const energyField = createField(detailGrid, "Energy effect");
    const energy = energyField.control.createEl("select");
    connectLabel(energyField.labelEl, energy, `life-alignment-inbox-energy-${index}`);
    createOption(energy, "", "Not recorded", !activity.energy);
    createOption(energy, "drained", "Drained", activity.energy === "drained");
    createOption(energy, "neutral", "Neutral", activity.energy === "neutral");
    createOption(energy, "energized", "Energized", activity.energy === "energized");

    const progressField = createField(detailGrid, "Meaningful progress");
    const progress = progressField.control.createEl("select");
    connectLabel(progressField.labelEl, progress, `life-alignment-inbox-progress-${index}`);
    createOption(progress, "", "Not recorded", !activity.progress);
    createOption(progress, "none", "None", activity.progress === "none");
    createOption(progress, "some", "Some", activity.progress === "some");
    createOption(
      progress,
      "substantial",
      "Substantial",
      activity.progress === "substantial"
    );

    const aiLabel = details.createEl("label", { cls: "life-alignment-checkbox" });
    const aiAssisted = aiLabel.createEl("input", { type: "checkbox" });
    aiAssisted.checked = activity.aiAssisted ?? false;
    aiLabel.createSpan({ text: "AI-assisted human work" });

    return { activity, bucket, role, project, aiAssisted, energy, progress };
  }

  private collectReadyItems(): ClassificationItem[] {
    const items: ClassificationItem[] = [];
    for (const control of this.controls) {
      if (!control.bucket.value || !control.role.value) continue;
      const selectedBucket = this.profile?.buckets.find(
        (candidate) => candidate.id === control.bucket.value
      );
      items.push({
        activityId: control.activity.id,
        profileId: this.profile?.id,
        bucketId: control.bucket.value,
        bucketLabelSnapshot: selectedBucket?.label,
        role: control.role.value as AlignmentRole,
        projectRef: normalizeWikiLink(control.project.value),
        aiAssisted: control.aiAssisted.checked,
        energy: (control.energy.value || undefined) as EnergyEffect | undefined,
        progress: (control.progress.value || undefined) as ProgressRating | undefined
      });
    }
    return items;
  }
}
