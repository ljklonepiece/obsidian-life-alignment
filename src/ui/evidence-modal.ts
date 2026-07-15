import { App, Modal, Notice } from "obsidian";
import type { OutcomeState, UnderstandingKind } from "../core/types";
import {
  clearElement,
  connectLabel,
  createButton,
  createEmptyState,
  createField,
  createOption,
  setDialogTitle,
  showError
} from "./components";
import type {
  EvidenceCandidate,
  EvidenceReviewItem,
  LifeAlignmentUiController
} from "./contracts";

interface EvidenceControls {
  candidate: EvidenceCandidate;
  outcome: HTMLSelectElement;
  understanding: HTMLSelectElement;
  recall: HTMLTextAreaElement;
  artifact: HTMLInputElement;
  projectContext: HTMLInputElement;
  supportMode: HTMLSelectElement;
  sourceRevealed: boolean;
  sourceRevealedAfterResponse: boolean;
}

const RECALL_KINDS = new Set<UnderstandingKind>([
  "explainable",
  "retained",
  "transferred"
]);

export class WeeklyEvidenceReviewModal extends Modal {
  private controls: EvidenceControls[] = [];

  constructor(
    app: App,
    private readonly controller: LifeAlignmentUiController,
    private readonly weekKey?: string
  ) {
    super(app);
  }

  onOpen(): void {
    clearElement(this.contentEl);
    this.contentEl.addClass("life-alignment-modal", "life-alignment-modal--large");
    setDialogTitle(
      this.contentEl,
      this.weekKey ? `Evidence review · ${this.weekKey}` : "Weekly evidence review"
    );
    this.contentEl.createEl("p", {
      text: "Outcomes show what changed. Understanding records what you can explain or apply yourself. They are intentionally separate.",
      cls: "life-alignment-modal__intro"
    });
    const loading = this.contentEl.createDiv({
      text: "Loading review candidates…",
      cls: "life-alignment-loading"
    });
    void this.controller
      .getEvidenceCandidates(this.weekKey)
      .then((candidates) => {
        loading.remove();
        this.renderCandidates(candidates.slice(0, 3));
      })
      .catch((error) => {
        loading.remove();
        showError(error);
        createEmptyState(
          this.contentEl,
          "Evidence review unavailable",
          error instanceof Error ? error.message : "Candidates could not be loaded."
        );
      });
  }

  onClose(): void {
    this.controls = [];
    clearElement(this.contentEl);
  }

  private renderCandidates(candidates: EvidenceCandidate[]): void {
    if (candidates.length === 0) {
      const empty = createEmptyState(
        this.contentEl,
        "Nothing to assess",
        "Important outcome and learning candidates will appear here."
      );
      const actions = empty.createDiv({ cls: "life-alignment-actions" });
      createButton(actions, "Close", () => this.close());
      createButton(
        actions,
        "Generate review note",
        () => this.generateReport(),
        { cta: true }
      );
      return;
    }

    const form = this.contentEl.createEl("form", { cls: "life-alignment-form" });
    const list = form.createDiv({ cls: "life-alignment-evidence-list" });
    for (const [index, candidate] of candidates.entries()) {
      this.controls.push(this.renderCandidate(list, candidate, index));
    }

    const footer = form.createDiv({ cls: "life-alignment-modal__sticky-actions" });
    footer.createDiv({
      text: "Skipping a claim leaves it unassessed.",
      cls: "life-alignment-muted"
    });
    createButton(footer, "Cancel", () => this.close());
    const saveAndReport = footer.createEl("button", {
      text: "Save and generate note"
    });
    saveAndReport.type = "button";
    const save = footer.createEl("button", {
      text: "Save evidence",
      cls: "mod-cta"
    });
    save.type = "submit";

    const saveItems = async (): Promise<void> => {
      const items = this.collectItems();
      if (!items) return;
      await this.controller.saveEvidenceReview(items);
    };

    form.addEventListener("submit", (event) => {
      event.preventDefault();
      save.disabled = true;
      save.setAttribute("aria-busy", "true");
      void saveItems()
        .then(() => {
          new Notice("Evidence review saved");
          this.close();
        })
        .catch(showError)
        .finally(() => {
          save.disabled = false;
          save.removeAttribute("aria-busy");
        });
    });

    saveAndReport.addEventListener("click", () => {
      saveAndReport.disabled = true;
      saveAndReport.setAttribute("aria-busy", "true");
      void saveItems()
        .then(() => this.controller.generateWeeklyReport(this.weekKey))
        .then((path) => {
          new Notice(`Review created at ${path}`);
          this.close();
        })
        .catch(showError)
        .finally(() => {
          saveAndReport.disabled = false;
          saveAndReport.removeAttribute("aria-busy");
        });
    });
  }

  private renderCandidate(
    parent: HTMLElement,
    candidate: EvidenceCandidate,
    index: number
  ): EvidenceControls {
    const fieldset = parent.createEl("fieldset", {
      cls: "life-alignment-evidence-item"
    });
    fieldset.createEl("legend", { text: candidate.title });
    if (candidate.context) {
      fieldset.createEl("p", {
        text: candidate.context,
        cls: "life-alignment-muted"
      });
    }

    const outcomeField = createField(
      fieldset,
      "Outcome state",
      "Assess the result independently from how much you learned."
    );
    const outcome = outcomeField.control.createEl("select");
    connectLabel(outcomeField.labelEl, outcome, `life-alignment-evidence-outcome-${index}`);
    this.outcomeOptions(outcome, candidate.currentOutcomeState);

    const understandingField = createField(
      fieldset,
      "Understanding evidence",
      "Choose only the strongest level supported by your own evidence."
    );
    const understanding = understandingField.control.createEl("select");
    connectLabel(
      understandingField.labelEl,
      understanding,
      `life-alignment-evidence-understanding-${index}`
    );
    this.understandingOptions(
      understanding,
      candidate.currentUnderstandingKind,
      candidate.eligibleForRetention
    );

    const recallField = createField(
      fieldset,
      "Free-recall explanation",
      "Explain it from memory before revealing the source. Required for explainable, retained, or transferred claims."
    );
    const recall = recallField.control.createEl("textarea", {
      placeholder: "In my own words…"
    });
    recall.rows = 4;
    connectLabel(recallField.labelEl, recall, `life-alignment-evidence-recall-${index}`);

    const evidenceGrid = fieldset.createDiv({ cls: "life-alignment-field-grid" });
    const artifactField = createField(
      evidenceGrid,
      "Application or artifact",
      "Required for independent application or transfer."
    );
    const artifact = artifactField.control.createEl("input", {
      type: "text",
      placeholder: "A note, project, or artifact reference"
    });
    artifact.value = candidate.artifactRef ?? "";
    connectLabel(artifactField.labelEl, artifact, `life-alignment-evidence-artifact-${index}`);

    const contextField = createField(
      evidenceGrid,
      "Application context",
      "Required for independent application or transfer. Use a project or situation name."
    );
    const projectContext = contextField.control.createEl("input", {
      type: "text",
      placeholder: "Project or situation"
    });
    connectLabel(
      contextField.labelEl,
      projectContext,
      `life-alignment-evidence-context-${index}`
    );


    const supportField = createField(evidenceGrid, "Support used");
    const supportMode = supportField.control.createEl("select");
    connectLabel(supportField.labelEl, supportMode, `life-alignment-evidence-support-${index}`);
    createOption(supportMode, "independent", "Independent", true);
    createOption(supportMode, "ai_assisted", "AI-assisted");

    const controls: EvidenceControls = {
      candidate,
      outcome,
      understanding,
      recall,
      artifact,
      projectContext,
      supportMode,
      sourceRevealed: false,
      sourceRevealedAfterResponse: false
    };

    if (candidate.sourceAvailable) {
      const sourceArea = fieldset.createDiv({ cls: "life-alignment-source" });
      createButton(sourceArea, "Reveal linked source", async () => {
        const hadRecall = recall.value.trim().length > 0;
        const preview = await this.controller.revealEvidenceSource(candidate.id);
        controls.sourceRevealed = true;
        controls.sourceRevealedAfterResponse = hadRecall;
        clearElement(sourceArea);
        const heading = sourceArea.createDiv({ cls: "life-alignment-source__heading" });
        heading.createSpan({ text: preview.title });
        heading.createSpan({
          text: hadRecall ? "Revealed after recall" : "Revealed before recall",
          cls: "life-alignment-badge is-neutral"
        });
        sourceArea.createEl("pre", {
          text: preview.excerpt,
          cls: "life-alignment-source__excerpt"
        });
      });
    }
    return controls;
  }

  private outcomeOptions(select: HTMLSelectElement, selected?: OutcomeState): void {
    createOption(select, "unassessed", "Unassessed", !selected || selected === "unassessed");
    createOption(select, "produced", "Produced", selected === "produced");
    createOption(select, "verified", "Verified", selected === "verified");
    createOption(select, "accepted", "Accepted", selected === "accepted");
    createOption(select, "effective", "Effective", selected === "effective");
  }

  private understandingOptions(
    select: HTMLSelectElement,
    selected: UnderstandingKind | undefined,
    eligibleForRetention: boolean
  ): void {
    createOption(select, "", "No understanding claim", !selected);
    createOption(select, "consumed", "Consumed", selected === "consumed");
    createOption(select, "recognized", "Recognized", selected === "recognized");
    createOption(select, "explainable", "Explainable", selected === "explainable");
    createOption(
      select,
      "independently_applied",
      "Independently applied",
      selected === "independently_applied"
    );
    const retained = createOption(select, "retained", "Retained after 7+ days", selected === "retained");
    retained.disabled = !eligibleForRetention && selected !== "retained";
    createOption(select, "transferred", "Transferred", selected === "transferred");
  }

  private collectItems(): EvidenceReviewItem[] | undefined {
    const items: EvidenceReviewItem[] = [];
    for (const control of this.controls) {
      const understanding = (control.understanding.value || undefined) as
        | UnderstandingKind
        | undefined;
      const recall = control.recall.value.trim();
      const artifact = control.artifact.value.trim();
      const projectContext = control.projectContext.value.trim();
      if (understanding && RECALL_KINDS.has(understanding) && !recall) {
        new Notice(`Add a free-recall explanation for “${control.candidate.title}”.`);
        control.recall.focus();
        return undefined;
      }
      if (
        understanding &&
        RECALL_KINDS.has(understanding) &&
        control.sourceRevealed &&
        !control.sourceRevealedAfterResponse
      ) {
        new Notice(
          `The source for “${control.candidate.title}” was revealed before recall. Choose recognized or consumed for this check.`
        );
        control.understanding.focus();
        return undefined;
      }
      if (
        (understanding === "independently_applied" || understanding === "transferred") &&
        !artifact
      ) {
        new Notice(`Link an application or artifact for “${control.candidate.title}”.`);
        control.artifact.focus();
        return undefined;
      }
      if (
        (understanding === "independently_applied" || understanding === "transferred") &&
        !projectContext
      ) {
        new Notice(`Name the application context for “${control.candidate.title}”.`);
        control.projectContext.focus();
        return undefined;
      }

      if (understanding === "retained" && !control.candidate.eligibleForRetention) {
        new Notice(`“${control.candidate.title}” is not yet eligible for a retention check.`);
        control.understanding.focus();
        return undefined;
      }
      items.push({
        candidateId: control.candidate.id,
        activityId: control.candidate.activityId,
        outcomeId: control.candidate.outcomeId,
        outcomeState: control.outcome.value as OutcomeState,
        understandingKind: understanding,
        recallResponse: recall || undefined,
        artifactRef: artifact || undefined,
        projectContext: projectContext || undefined,
        supportMode: understanding
          ? (control.supportMode.value as "independent" | "ai_assisted")
          : undefined,
        sourceRevealedAfterResponse: control.sourceRevealedAfterResponse
      });
    }
    return items;
  }

  private async generateReport(): Promise<void> {
    try {
      const path = await this.controller.generateWeeklyReport(this.weekKey);
      new Notice(`Review created at ${path}`);
      this.close();
    } catch (error) {
      showError(error);
    }
  }
}
