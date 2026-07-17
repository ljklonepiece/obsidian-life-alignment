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
  createField,
  createOption,
  formatClock,
  formatDuration,
  fromLocalDateTimeValue,
  normalizeWikiLink,
  setDialogTitle,
  showError,
  toLocalDateTimeValue
} from "./components";
import type { LifeAlignmentUiController } from "./contracts";

const ROLE_OPTIONS: Array<[AlignmentRole, string]> = [
  ["direct", "Direct progress"],
  ["enabling", "Enabling work"],
  ["foundation", "Life foundation"],
  ["obligation", "Obligation"],
  ["drift", "Drift"]
];

const ENERGY_OPTIONS: Array<[EnergyEffect, string]> = [
  ["drained", "Drained"],
  ["neutral", "Neutral"],
  ["energized", "Energized"]
];

const PROGRESS_OPTIONS: Array<[ProgressRating, string]> = [
  ["none", "None"],
  ["some", "Some"],
  ["substantial", "Substantial"]
];

export class QuickActivityModal extends Modal {
  constructor(
    app: App,
    private readonly controller: LifeAlignmentUiController,
    private readonly current?: ActivityRecord
  ) {
    super(app);
  }

  onOpen(): void {
    clearElement(this.contentEl);
    this.contentEl.addClass("life-alignment-modal");
    setDialogTitle(
      this.contentEl,
      this.current ? "Switch activity" : "Start activity"
    );
    this.contentEl.createEl("p", {
      text: this.current
        ? `Switching will stop “${this.current.title}” at the same time the next activity starts.`
        : "Only a title is required. Classify the activity when you have more context.",
      cls: "life-alignment-modal__intro"
    });

    if (this.current) {
      const current = this.contentEl.createDiv({ cls: "life-alignment-current-summary" });
      current.createDiv({ text: this.current.title, cls: "life-alignment-current-summary__title" });
      current.createDiv({
        text: `Started ${formatClock(this.current.startedAt)}`,
        cls: "life-alignment-muted"
      });
    }

    const form = this.contentEl.createEl("form", {
      cls: "life-alignment-form"
    });
    const titleField = createField(form, "Activity title");
    const titleInput = titleField.control.createEl("input", {
      type: "text",
      placeholder: "What are you focusing on?"
    });
    titleInput.required = true;
    titleInput.autocomplete = "off";
    connectLabel(titleField.labelEl, titleInput, "life-alignment-quick-title");

    const recentTitles = this.controller.getSettings().recentTitles
      .filter((title) => title.trim().length > 0)
      .slice(0, 8);
    if (recentTitles.length > 0) {
      const recent = form.createDiv({ cls: "life-alignment-presets" });
      recent.createDiv({ text: "Recent", cls: "life-alignment-presets__label" });
      const buttons = recent.createDiv({ cls: "life-alignment-presets__buttons" });
      for (const title of recentTitles) {
        createButton(buttons, title, () => {
          titleInput.value = title;
          titleInput.focus();
        });
      }
    }

    const aiField = form.createEl("label", { cls: "life-alignment-checkbox" });
    const aiAssisted = aiField.createEl("input", { type: "checkbox" });
    aiField.createSpan({ text: "AI-assisted human work" });

    const actions = form.createDiv({ cls: "life-alignment-modal__actions" });
    if (this.current) {
      createButton(actions, "Stop current", async () => {
        try {
          await this.controller.stopActivity();
          this.close();
        } catch (error) {
          showError(error);
        }
      });
    }
    const submit = actions.createEl("button", {
      text: this.current ? "Switch" : "Start",
      cls: "mod-cta"
    });
    submit.type = "submit";

    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const title = titleInput.value.trim();
      if (!title) {
        titleInput.focus();
        return;
      }
      submit.disabled = true;
      submit.setAttribute("aria-busy", "true");
      void this.controller
        .startActivity({ title, aiAssisted: aiAssisted.checked })
        .then(() => this.close())
        .catch(showError)
        .finally(() => {
          submit.disabled = false;
          submit.removeAttribute("aria-busy");
        });
    });

    window.setTimeout(() => titleInput.focus(), 0);
  }

  onClose(): void {
    clearElement(this.contentEl);
  }
}

export class ParallelActivityModal extends Modal {
  constructor(
    app: App,
    private readonly controller: LifeAlignmentUiController
  ) {
    super(app);
  }

  onOpen(): void {
    clearElement(this.contentEl);
    this.contentEl.addClass("life-alignment-modal");
    setDialogTitle(this.contentEl, "Start parallel activity");
    this.contentEl.createEl("p", {
      text: "Start delegated workstreams A and B here; both stay open. On the dashboard, Focus A → B → A creates linked human-attention segments without stopping either workstream. Ambient processes are passive background only and never receive human focus.",
      cls: "life-alignment-modal__intro"
    });

    const form = this.contentEl.createEl("form", { cls: "life-alignment-form" });
    const titleField = createField(form, "Activity title");
    const title = titleField.control.createEl("input", {
      type: "text",
      placeholder: "What is running in parallel?"
    });
    title.required = true;
    title.autocomplete = "off";
    connectLabel(titleField.labelEl, title, "life-alignment-parallel-activity-title");

    const typeField = createField(
      form,
      "Parallel activity type",
      "Delegated workstreams can receive human focus; ambient processes are passive background only."
    );
    const trackType = typeField.control.createEl("select");
    connectLabel(typeField.labelEl, trackType, "life-alignment-parallel-type");
    createOption(trackType, "delegated_ai", "Delegated AI workstream", true);
    createOption(trackType, "ambient", "Ambient process (passive only)");

    const explanation = form.createEl("p", {
      cls: "life-alignment-callout",
      attr: { "aria-live": "polite" }
    });
    const updateExplanation = (): void => {
      explanation.setText(
        trackType.value === "ambient"
          ? "Ambient processes continue passively while your attention is elsewhere. They do not split or receive human-attention time."
          : "Delegated AI workstreams stay open independently. Use Focus to create a linked human-attention segment whenever you return to one."
      );
    };
    trackType.addEventListener("change", updateExplanation);
    updateExplanation();

    const actions = form.createDiv({ cls: "life-alignment-modal__actions" });
    createButton(actions, "Cancel", () => this.close());
    const submit = actions.createEl("button", {
      text: "Start in parallel",
      cls: "mod-cta"
    });
    submit.type = "submit";

    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const activityTitle = title.value.trim();
      if (!activityTitle) {
        title.focus();
        return;
      }
      submit.disabled = true;
      submit.setAttribute("aria-busy", "true");
      void this.controller
        .startParallelActivity({
          title: activityTitle,
          trackType: trackType.value as "delegated_ai" | "ambient"
        })
        .then(() => {
          new Notice("Parallel activity started");
          this.close();
        })
        .catch(showError)
        .finally(() => {
          submit.disabled = false;
          submit.removeAttribute("aria-busy");
        });
    });

    window.setTimeout(() => title.focus(), 0);
  }

  onClose(): void {
    clearElement(this.contentEl);
  }
}

export class WorkstreamDeleteModal extends Modal {
  constructor(
    app: App,
    private readonly controller: LifeAlignmentUiController,
    private readonly activity: ActivityRecord,
    private readonly isFocused = false
  ) {
    super(app);
  }

  onOpen(): void {
    clearElement(this.contentEl);
    this.contentEl.addClass("life-alignment-modal");
    setDialogTitle(this.contentEl, "Delete workstream recording?");

    const typeLabel =
      this.activity.trackType === "delegated_ai"
        ? "Delegated AI workstream"
        : "Ambient process";
    const statusLabel = this.activity.endedAt === undefined ? "Running" : "Completed";
    this.contentEl.createEl("p", {
      text: `Delete “${this.activity.title}”?`,
      cls: "life-alignment-modal__intro"
    });
    this.contentEl.createEl("p", {
      text:
        this.activity.endedAt === undefined
          ? `${typeLabel} · ${statusLabel} since ${formatClock(this.activity.startedAt)}`
          : `${typeLabel} · ${statusLabel} ${formatClock(this.activity.startedAt)}–${formatClock(this.activity.endedAt)}`,
      cls: "life-alignment-callout"
    });
    this.contentEl.createEl("p", {
      text:
        this.activity.endedAt === undefined
          ? "Use Stop to keep its elapsed duration. Delete only if this recording is a mistake."
          : "The recording will disappear from timelines and alignment analysis."
    });
    this.contentEl.createEl("p", {
      text: this.isFocused
        ? "Your current linked focus segment will end now and remain in human-attention history. Earlier linked focus segments also remain."
        : "Linked human-attention segments and other workstreams remain unchanged."
    });
    this.contentEl.createEl("p", {
      text: "The append-only event log keeps a deletion trail. There is currently no in-app undo.",
      cls: "life-alignment-muted"
    });

    const actions = this.contentEl.createDiv({
      cls: "life-alignment-modal__actions"
    });
    createButton(actions, "Cancel", () => this.close());
    createButton(
      actions,
      this.isFocused ? "End focus and delete" : "Delete recording",
      async () => {
        await this.controller.deleteActivity(this.activity.id);
        new Notice("Workstream recording deleted");
        this.close();
      },
      {
        destructive: true,
        ariaLabel: `Delete workstream recording ${this.activity.title}`
      }
    );
  }

  onClose(): void {
    clearElement(this.contentEl);
  }
}

export interface ActivityTimeDefaults {
  startedAt: string;
  endedAt: string;
}

export class ManualActivityEditorModal extends Modal {
  private deleteArmed = false;

  constructor(
    app: App,
    private readonly controller: LifeAlignmentUiController,
    private readonly profile?: AlignmentProfile,
    private readonly activity?: ActivityRecord,
    private readonly timeDefaults?: ActivityTimeDefaults
  ) {
    super(app);
  }

  onOpen(): void {
    clearElement(this.contentEl);
    this.contentEl.addClass("life-alignment-modal", "life-alignment-modal--wide");
    setDialogTitle(
      this.contentEl,
      this.activity ? "Edit activity" : "Add past activity"
    );

    if (this.activity && !this.activity.endedAt) {
      this.contentEl.createEl("p", {
        text: "This activity is still running. Saving this form will end it at the selected end time.",
        cls: "life-alignment-callout is-warning"
      });
    }

    const form = this.contentEl.createEl("form", { cls: "life-alignment-form" });
    const title = this.textInput(
      form,
      "Title",
      "life-alignment-editor-title",
      this.activity?.title ?? "",
      true
    );

    const defaultEnd =
      this.activity?.endedAt ?? this.timeDefaults?.endedAt ?? new Date().toISOString();
    const defaultStart =
      this.activity?.startedAt ??
      this.timeDefaults?.startedAt ??
      new Date(new Date(defaultEnd).getTime() - 30 * 60_000).toISOString();
    const timeGrid = form.createDiv({ cls: "life-alignment-field-grid" });
    const start = this.dateTimeInput(
      timeGrid,
      "Start",
      "life-alignment-editor-start",
      defaultStart
    );
    const end = this.dateTimeInput(
      timeGrid,
      "End",
      "life-alignment-editor-end",
      defaultEnd
    );

    const classification = form.createEl("fieldset", {
      cls: "life-alignment-fieldset"
    });
    classification.createEl("legend", { text: "Classification" });
    const classificationGrid = classification.createDiv({ cls: "life-alignment-field-grid" });

    const bucketField = createField(classificationGrid, "Path or foundation");
    const bucket = bucketField.control.createEl("select");
    connectLabel(bucketField.labelEl, bucket, "life-alignment-editor-bucket");
    createOption(bucket, "", "Classify later", !this.activity?.bucketId);
    for (const item of this.profile?.buckets.filter((candidate) => candidate.active) ?? []) {
      createOption(bucket, item.id, item.label, item.id === this.activity?.bucketId);
    }
    if (
      this.activity?.bucketId &&
      !this.profile?.buckets.some((candidate) => candidate.id === this.activity?.bucketId)
    ) {
      createOption(
        bucket,
        this.activity.bucketId,
        `${this.activity.bucketLabelSnapshot ?? "Historical bucket"} (historical)`,
        true
      );
    }

    const roleField = createField(classificationGrid, "Role");
    const role = roleField.control.createEl("select");
    connectLabel(roleField.labelEl, role, "life-alignment-editor-role");
    createOption(role, "", "Classify later", !this.activity?.role);
    for (const [value, label] of ROLE_OPTIONS) {
      createOption(role, value, label, value === this.activity?.role);
    }

    const project = this.textInput(
      classification,
      "Related note or project",
      "life-alignment-editor-project",
      this.activity?.projectRef ?? "",
      false,
      "A note name or [[wikilink]]"
    );

    const aiField = classification.createEl("label", { cls: "life-alignment-checkbox" });
    const aiAssisted = aiField.createEl("input", { type: "checkbox" });
    aiAssisted.checked = this.activity?.aiAssisted ?? false;
    aiField.createSpan({ text: "AI-assisted human work" });

    const reflection = form.createEl("fieldset", { cls: "life-alignment-fieldset" });
    reflection.createEl("legend", { text: "Optional reflection" });
    const reflectionGrid = reflection.createDiv({ cls: "life-alignment-field-grid" });
    const energy = this.selectInput(
      reflectionGrid,
      "Energy effect",
      "life-alignment-editor-energy",
      ENERGY_OPTIONS,
      this.activity?.energy
    );
    const progress = this.selectInput(
      reflectionGrid,
      "Meaningful progress",
      "life-alignment-editor-progress",
      PROGRESS_OPTIONS,
      this.activity?.progress
    );
    const notesField = createField(reflection, "Notes");
    const notes = notesField.control.createEl("textarea");
    notes.rows = 3;
    notes.value = this.activity?.notes ?? "";
    connectLabel(notesField.labelEl, notes, "life-alignment-editor-notes");

    const duration = form.createDiv({
      cls: "life-alignment-duration-preview",
      attr: { "aria-live": "polite" }
    });
    const updateDuration = (): void => {
      const startIso = fromLocalDateTimeValue(start.value);
      const endIso = fromLocalDateTimeValue(end.value);
      if (!startIso || !endIso || new Date(endIso) <= new Date(startIso)) {
        duration.setText("Choose an end time after the start time.");
        duration.addClass("is-invalid");
        return;
      }
      duration.setText(
        `Duration: ${formatDuration(
          (new Date(endIso).getTime() - new Date(startIso).getTime()) / 60_000
        )}`
      );
      duration.removeClass("is-invalid");
    };
    start.addEventListener("change", updateDuration);
    end.addEventListener("change", updateDuration);
    updateDuration();

    const actions = form.createDiv({ cls: "life-alignment-modal__actions" });
    if (this.activity) {
      const activity = this.activity;
      const remove = createButton(
        actions,
        "Delete",
        async () => {
          if (!this.deleteArmed) {
            this.deleteArmed = true;
            remove.setText("Confirm delete");
            remove.setAttribute("aria-label", `Confirm deletion of ${this.activity?.title ?? "activity"}`);
            window.setTimeout(() => {
              if (!remove.isConnected) return;
              this.deleteArmed = false;
              remove.setText("Delete");
              remove.setAttribute("aria-label", `Delete ${this.activity?.title ?? "activity"}`);
            }, 5_000);
            return;
          }
          await this.controller.deleteActivity(activity.id);
          this.close();
        },
        {
          destructive: true,
          ariaLabel: `Delete ${activity.title}`
        }
      );
    }
    createButton(actions, "Cancel", () => this.close());
    const save = actions.createEl("button", {
      text: this.activity ? "Save changes" : "Add activity",
      cls: "mod-cta"
    });
    save.type = "submit";

    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const startedAt = fromLocalDateTimeValue(start.value);
      const endedAt = fromLocalDateTimeValue(end.value);
      if (!title.value.trim()) {
        title.focus();
        return;
      }
      if (!startedAt || !endedAt || new Date(endedAt) <= new Date(startedAt)) {
        end.focus();
        return;
      }
      const selectedBucket = this.profile?.buckets.find(
        (candidate) => candidate.id === bucket.value
      );
      const historicalLabel =
        bucket.value === this.activity?.bucketId
          ? this.activity.bucketLabelSnapshot
          : undefined;
      save.disabled = true;
      save.setAttribute("aria-busy", "true");
      void this.controller
        .saveActivity({
          id: this.activity?.id,
          title: title.value.trim(),
          startedAt,
          endedAt,
          profileId: bucket.value
            ? this.profile?.id ?? this.activity?.profileId
            : undefined,
          bucketId: bucket.value || undefined,
          bucketLabelSnapshot: selectedBucket?.label ?? historicalLabel,
          role: (role.value || undefined) as AlignmentRole | undefined,
          projectRef: normalizeWikiLink(project.value),
          aiAssisted: aiAssisted.checked,
          energy: (energy.value || undefined) as EnergyEffect | undefined,
          progress: (progress.value || undefined) as ProgressRating | undefined,
          notes: notes.value.trim() || undefined
        })
        .then(() => {
          new Notice(this.activity ? "Activity updated" : "Activity added");
          this.close();
        })
        .catch(showError)
        .finally(() => {
          save.disabled = false;
          save.removeAttribute("aria-busy");
        });
    });
  }

  onClose(): void {
    clearElement(this.contentEl);
  }

  private textInput(
    parent: HTMLElement,
    label: string,
    id: string,
    value: string,
    required: boolean,
    placeholder?: string
  ): HTMLInputElement {
    const field = createField(parent, label);
    const input = field.control.createEl("input", { type: "text" });
    input.value = value;
    input.required = required;
    if (placeholder) input.placeholder = placeholder;
    connectLabel(field.labelEl, input, id);
    return input;
  }

  private dateTimeInput(
    parent: HTMLElement,
    label: string,
    id: string,
    value: string
  ): HTMLInputElement {
    const field = createField(parent, label);
    const input = field.control.createEl("input", { type: "datetime-local" });
    input.value = toLocalDateTimeValue(value);
    input.required = true;
    connectLabel(field.labelEl, input, id);
    return input;
  }

  private selectInput<TValue extends string>(
    parent: HTMLElement,
    label: string,
    id: string,
    options: Array<[TValue, string]>,
    selected?: TValue
  ): HTMLSelectElement {
    const field = createField(parent, label);
    const select = field.control.createEl("select");
    connectLabel(field.labelEl, select, id);
    createOption(select, "", "Not recorded", !selected);
    for (const [value, optionLabel] of options) {
      createOption(select, value, optionLabel, value === selected);
    }
    return select;
  }
}
