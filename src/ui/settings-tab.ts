import {
  App,
  Modal,
  Notice,
  Plugin,
  PluginSettingTab,
  Setting
} from "obsidian";
import type { AlignmentBucket, AlignmentProfile } from "../core/types";
import {
  clearElement,
  connectLabel,
  createButton,
  createField,
  createOption,
  setDialogTitle,
  showError
} from "./components";
import type {
  AlignmentProfileDraft,
  LifeAlignmentUiController
} from "./contracts";

export class LifeAlignmentSettingTab extends PluginSettingTab {
  constructor(
    app: App,
    plugin: Plugin,
    private readonly controller: LifeAlignmentUiController
  ) {
    super(app, plugin);
  }

  display(): void {
    clearElement(this.containerEl);
    this.containerEl.addClass("life-alignment-settings");
    new Setting(this.containerEl).setName("Overview").setHeading();
    this.renderProfileSettings();
    this.renderCaptureSettings();
    this.renderStorageSettings();
    this.renderDataTools();
  }

  private renderProfileSettings(): void {
    const settings = this.controller.getSettings();
    const active = settings.profiles.find(
      (profile) => profile.id === settings.activeProfileId
    );
    new Setting(this.containerEl).setName("Alignment profile").setHeading();
    this.containerEl.createEl("p", {
      text: "Profiles are effective-dated snapshots. Updating a profile creates a new version so past classifications retain their original meaning.",
      cls: "setting-item-description"
    });

    const profileSetting = new Setting(this.containerEl)
      .setName("Active profile")
      .setDesc("The red-dot paths and foundations used for new classifications.");
    profileSetting.addDropdown((dropdown) => {
      if (settings.profiles.length === 0) dropdown.addOption("", "No profile configured");
      for (const profile of settings.profiles) {
        dropdown.addOption(profile.id, profile.label);
      }
      dropdown.setValue(active?.id ?? "");
      dropdown.onChange(async (profileId) => {
        if (!profileId) return;
        try {
          await this.controller.setActiveProfile(profileId);
          this.display();
        } catch (error) {
          showError(error);
        }
      });
    });
    profileSetting.addButton((button) => {
      button
        .setButtonText(active ? "Create updated profile" : "Create profile")
        .setCta()
        .onClick(() => {
          new ProfileEditorModal(this.app, this.controller, active, () => this.display()).open();
        });
    });

    if (active) this.renderProfileSummary(active);
  }

  private renderProfileSummary(profile: AlignmentProfile): void {
    const card = this.containerEl.createDiv({ cls: "life-alignment-profile-summary" });
    const source = profile.source?.notePath
      ? `${profile.source.notePath}${profile.source.heading ? ` > ${profile.source.heading}` : ""}`
      : "No source note linked";
    card.createDiv({ text: source, cls: "life-alignment-profile-summary__source" });
    const list = card.createEl("ul");
    for (const bucket of profile.buckets.filter((item) => item.active)) {
      const target = bucket.weeklyTargetMinutes
        ? ` · ${bucket.targetKind === "maximum" ? "max" : "min"} ${(
            bucket.weeklyTargetMinutes / 60
          ).toLocaleString(undefined, { maximumFractionDigits: 1 })}h/week`
        : "";
      list.createEl("li", {
        text: `${bucket.label} · ${bucket.kind.replace("_", " ")}${target}`
      });
    }
  }

  private renderCaptureSettings(): void {
    const settings = this.controller.getSettings();
    new Setting(this.containerEl).setName("Capture and evidence").setHeading();

    const rollover = new Setting(this.containerEl)
      .setName("Waking-day rollover hour")
      .setDesc("Activities before this local hour count toward the previous waking day.");
    rollover.addText((text) => {
      text.inputEl.type = "number";
      text.inputEl.min = "0";
      text.inputEl.max = "12";
      text.setValue(String(settings.dayRolloverHour));
      text.inputEl.addEventListener("change", () => {
        const value = Number.parseInt(text.getValue(), 10);
        if (Number.isNaN(value)) return;
        void this.persistSettings({ dayRolloverHour: Math.max(0, Math.min(12, value)) });
      });
    });

    const completeDays = new Setting(this.containerEl)
      .setName("Minimum complete days")
      .setDesc("Required before the weekly report draws an alignment conclusion.");
    completeDays.addText((text) => {
      text.inputEl.type = "number";
      text.inputEl.min = "1";
      text.inputEl.max = "7";
      text.setValue(String(settings.minimumCompleteDays));
      text.inputEl.addEventListener("change", () => {
        const value = Number.parseInt(text.getValue(), 10);
        if (Number.isNaN(value)) return;
        void this.persistSettings({ minimumCompleteDays: Math.max(1, Math.min(7, value)) });
      });
    });

    new Setting(this.containerEl)
      .setName("Completeness threshold")
      .setDesc("Minimum share of waking time that must be recorded.")
      .addSlider((slider) => {
        slider
          .setLimits(0.5, 1, 0.05)
          .setValue(settings.completenessThreshold)
          .setDynamicTooltip()
          .onChange((value) => this.persistSettings({ completenessThreshold: value }));
      });

    const longRunning = new Setting(this.containerEl)
      .setName("Long-running activity warning")
      .setDesc("Minutes before an open timer is highlighted for review.");
    longRunning.addText((text) => {
      text.inputEl.type = "number";
      text.inputEl.min = "30";
      text.inputEl.step = "30";
      text.setValue(String(settings.longRunningMinutes));
      text.inputEl.addEventListener("change", () => {
        const value = Number.parseInt(text.getValue(), 10);
        if (!Number.isNaN(value)) void this.persistSettings({ longRunningMinutes: Math.max(30, value) });
      });
    });
  }

  private renderStorageSettings(): void {
    const settings = this.controller.getSettings();
    new Setting(this.containerEl).setName("Vault locations").setHeading();
    this.containerEl.createEl("p", {
      text: "All authoritative records stay in your vault. Changing these paths does not move existing files.",
      cls: "setting-item-description"
    });
    this.pathSetting("Records folder", settings.recordsFolder, "recordsFolder");
    this.pathSetting("Profiles file", settings.profilesPath, "profilesPath");
    this.pathSetting("Weekly reports folder", settings.reportsFolder, "reportsFolder");
    this.pathSetting("Report template", settings.reportTemplatePath, "reportTemplatePath");
    this.pathSetting("Report area link", settings.reportAreaLink, "reportAreaLink");
  }

  private pathSetting(
    name: string,
    value: string,
    key:
      | "recordsFolder"
      | "profilesPath"
      | "reportsFolder"
      | "reportTemplatePath"
      | "reportAreaLink"
  ): void {
    new Setting(this.containerEl).setName(name).addText((text) => {
      text.setValue(value);
      text.inputEl.addEventListener("change", () => {
        const next = text.getValue().trim();
        if (next) void this.persistSettings({ [key]: next });
      });
    });
  }

  private renderDataTools(): void {
    new Setting(this.containerEl).setName("Export and privacy").setHeading();
    const tools = new Setting(this.containerEl)
      .setName("Export records")
      .setDesc("Create a portable copy. Export never deletes or changes vault records.");
    tools.addButton((button) => {
      button.setButtonText("Export JSON").onClick(async () => {
        try {
          const path = await this.controller.exportData("json");
          new Notice(`JSON exported to ${path}`);
        } catch (error) {
          showError(error);
        }
      });
    });
    tools.addButton((button) => {
      button.setButtonText("Export CSV").onClick(async () => {
        try {
          const path = await this.controller.exportData("csv");
          new Notice(`CSV exported to ${path}`);
        } catch (error) {
          showError(error);
        }
      });
    });
    this.containerEl.createEl("p", {
      text: "Life Alignment is local-only. It sends no analytics, prompts, note content, or time records to external services.",
      cls: "life-alignment-callout"
    });
  }

  private async persistSettings(
    patch: Parameters<LifeAlignmentUiController["updateSettings"]>[0]
  ): Promise<void> {
    try {
      await this.controller.updateSettings(patch);
    } catch (error) {
      showError(error);
    }
  }
}

interface EditableBucket {
  id?: string;
  label: string;
  kind: AlignmentBucket["kind"];
  targetKind?: AlignmentBucket["targetKind"];
  targetHours: string;
  priority: boolean;
}

class ProfileEditorModal extends Modal {
  private buckets: EditableBucket[];

  constructor(
    app: App,
    private readonly controller: LifeAlignmentUiController,
    private readonly basedOn: AlignmentProfile | undefined,
    private readonly onSaved: () => void
  ) {
    super(app);
    this.buckets = basedOn
      ? basedOn.buckets
          .filter((bucket) => bucket.active)
          .map((bucket) => ({
            id: bucket.id,
            label: bucket.label,
            kind: bucket.kind,
            targetKind: bucket.targetKind,
            targetHours: bucket.weeklyTargetMinutes
              ? String(bucket.weeklyTargetMinutes / 60)
              : "",
            priority: bucket.priority
          }))
      : [
          {
            label: "",
            kind: "red_dot",
            targetKind: "minimum",
            targetHours: "",
            priority: true
          },
          {
            label: "Health and recovery",
            kind: "foundation",
            targetKind: "minimum",
            targetHours: "",
            priority: true
          }
        ];
  }

  onOpen(): void {
    clearElement(this.contentEl);
    this.contentEl.addClass("life-alignment-modal", "life-alignment-modal--large");
    setDialogTitle(
      this.contentEl,
      this.basedOn ? "Create updated profile" : "Create alignment profile"
    );
    this.contentEl.createEl("p", {
      text: "This creates a new effective-dated profile. Existing activity labels and history will not be rewritten.",
      cls: "life-alignment-modal__intro"
    });

    const form = this.contentEl.createEl("form", { cls: "life-alignment-form" });
    const identityGrid = form.createDiv({ cls: "life-alignment-field-grid" });
    const label = this.textField(
      identityGrid,
      "Profile label",
      "life-alignment-profile-label",
      this.basedOn ? `${this.basedOn.label} update` : "My life alignment"
    );
    const note = this.textField(
      identityGrid,
      "Red-dot note path",
      "life-alignment-profile-note",
      this.basedOn?.source?.notePath ?? "",
      "Folder/Note.md"
    );
    const heading = this.textField(
      identityGrid,
      "Heading",
      "life-alignment-profile-heading",
      this.basedOn?.source?.heading ?? "",
      "Optional exact heading"
    );

    const bucketHeader = form.createDiv({ cls: "life-alignment-section-heading" });
    const bucketCopy = bucketHeader.createDiv();
    bucketCopy.createEl("h3", { text: "Paths and foundations" });
    bucketCopy.createEl("p", {
      text: "Use minimum targets for priorities and foundations; use a maximum for drift."
    });
    const bucketList = form.createDiv({ cls: "life-alignment-bucket-editor" });
    const renderBuckets = (): void => {
      clearElement(bucketList);
      this.buckets.forEach((bucket, index) =>
        this.renderBucket(bucketList, bucket, index, renderBuckets)
      );
    };
    renderBuckets();
    createButton(form, "Add path or foundation", () => {
      this.buckets.push({
        label: "",
        kind: "red_dot",
        targetKind: "minimum",
        targetHours: "",
        priority: false
      });
      renderBuckets();
      bucketList.querySelector<HTMLInputElement>(".life-alignment-bucket-row:last-child input")?.focus();
    });

    const actions = form.createDiv({ cls: "life-alignment-modal__sticky-actions" });
    createButton(actions, "Cancel", () => this.close());
    const save = actions.createEl("button", { text: "Create profile", cls: "mod-cta" });
    save.type = "submit";
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const draft = this.collectDraft(label.value, note.value, heading.value);
      if (!draft) return;
      save.disabled = true;
      save.setAttribute("aria-busy", "true");
      void this.controller
        .createAlignmentProfile(draft)
        .then((profile) => this.controller.setActiveProfile(profile.id))
        .then(() => {
          new Notice("Alignment profile created");
          this.onSaved();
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

  private renderBucket(
    parent: HTMLElement,
    bucket: EditableBucket,
    index: number,
    rerender: () => void
  ): void {
    const row = parent.createDiv({ cls: "life-alignment-bucket-row" });
    const label = row.createEl("input", { type: "text", placeholder: "Label" });
    label.value = bucket.label;
    label.setAttribute("aria-label", `Path ${index + 1} label`);
    label.required = true;
    label.addEventListener("input", () => (bucket.label = label.value));

    const kind = row.createEl("select");
    kind.setAttribute("aria-label", `Path ${index + 1} type`);
    createOption(kind, "red_dot", "Red-dot path", bucket.kind === "red_dot");
    createOption(kind, "foundation", "Foundation", bucket.kind === "foundation");
    createOption(kind, "other", "Other domain", bucket.kind === "other");
    kind.addEventListener("change", () => (bucket.kind = kind.value as AlignmentBucket["kind"]));

    const targetKind = row.createEl("select");
    targetKind.setAttribute("aria-label", `Path ${index + 1} target kind`);
    createOption(targetKind, "", "No target", !bucket.targetKind);
    createOption(targetKind, "minimum", "Minimum", bucket.targetKind === "minimum");
    createOption(targetKind, "maximum", "Maximum", bucket.targetKind === "maximum");
    targetKind.addEventListener("change", () => {
      bucket.targetKind = (targetKind.value || undefined) as
        | AlignmentBucket["targetKind"]
        | undefined;
    });

    const target = row.createEl("input", {
      type: "number",
      placeholder: "Hours/week"
    });
    target.min = "0.25";
    target.step = "0.25";
    target.value = bucket.targetHours;
    target.setAttribute("aria-label", `Path ${index + 1} target hours per week`);
    target.addEventListener("input", () => (bucket.targetHours = target.value));

    const priorityLabel = row.createEl("label", { cls: "life-alignment-checkbox is-compact" });
    const priority = priorityLabel.createEl("input", { type: "checkbox" });
    priority.checked = bucket.priority;
    priority.addEventListener("change", () => (bucket.priority = priority.checked));
    priorityLabel.createSpan({ text: "Priority" });

    createButton(row, "Remove", () => {
      this.buckets.splice(index, 1);
      rerender();
    }, { ariaLabel: `Remove ${bucket.label || `path ${index + 1}`}` });
  }

  private collectDraft(
    label: string,
    notePath: string,
    heading: string
  ): AlignmentProfileDraft | undefined {
    const profileLabel = label.trim();
    if (!profileLabel) {
      new Notice("Add a profile label.");
      return undefined;
    }
    if (this.buckets.length === 0 || this.buckets.some((bucket) => !bucket.label.trim())) {
      new Notice("Every path or foundation needs a label.");
      return undefined;
    }
    const normalized = this.buckets.map((bucket) => bucket.label.trim().toLocaleLowerCase());
    if (new Set(normalized).size !== normalized.length) {
      new Notice("Path and foundation labels must be unique.");
      return undefined;
    }
    const invalidTarget = this.buckets.find((bucket) => {
      if (bucket.targetKind === undefined) return false;
      const hours = Number.parseFloat(bucket.targetHours);
      return !Number.isFinite(hours) || hours <= 0;
    });
    if (invalidTarget !== undefined) {
      new Notice(`Add a positive weekly target for “${invalidTarget.label}”.`);
      return undefined;
    }
    return {
      label: profileLabel,
      sourceNotePath: notePath.trim() || undefined,
      sourceHeading: heading.trim() || undefined,
      buckets: this.buckets.map((bucket) => {
        const hours = Number.parseFloat(bucket.targetHours);
        return {
          id: bucket.id,
          label: bucket.label.trim(),
          kind: bucket.kind,
          targetKind: bucket.targetKind,
          weeklyTargetMinutes:
            bucket.targetKind && Number.isFinite(hours) && hours > 0
              ? Math.round(hours * 60)
              : undefined,
          priority: bucket.priority
        };
      })
    };
  }

  private textField(
    parent: HTMLElement,
    label: string,
    id: string,
    value: string,
    placeholder?: string
  ): HTMLInputElement {
    const field = createField(parent, label);
    const input = field.control.createEl("input", { type: "text" });
    input.value = value;
    if (placeholder) input.placeholder = placeholder;
    connectLabel(field.labelEl, input, id);
    return input;
  }
}
