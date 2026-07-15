import { Notice } from "obsidian";

export function clearElement(element: HTMLElement): void {
  element.replaceChildren();
}

export function formatDuration(totalMinutes: number): string {
  const safeMinutes = Math.max(0, Math.round(totalMinutes));
  const hours = Math.floor(safeMinutes / 60);
  const minutes = safeMinutes % 60;
  if (hours === 0) return `${minutes}m`;
  if (minutes === 0) return `${hours}h`;
  return `${hours}h ${minutes}m`;
}

export function durationBetween(startedAt: string, endedAt: string): number {
  return Math.max(
    0,
    (new Date(endedAt).getTime() - new Date(startedAt).getTime()) / 60_000
  );
}

export function formatClock(instant?: string): string {
  if (!instant) return "—";
  const parsed = new Date(instant);
  if (Number.isNaN(parsed.getTime())) return "—";
  return new Intl.DateTimeFormat(undefined, {
    hour: "numeric",
    minute: "2-digit"
  }).format(parsed);
}

export function formatPercent(value: number): string {
  return `${Math.round(Math.max(0, value) * 100)}%`;
}

export function toLocalDateTimeValue(instant?: string): string {
  const date = instant ? new Date(instant) : new Date();
  if (Number.isNaN(date.getTime())) return "";
  const offset = date.getTimezoneOffset() * 60_000;
  return new Date(date.getTime() - offset).toISOString().slice(0, 16);
}

export function fromLocalDateTimeValue(value: string): string | undefined {
  if (!value) return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

export function createButton(
  parent: HTMLElement,
  label: string,
  onClick: () => void | Promise<void>,
  options: {
    className?: string;
    cta?: boolean;
    destructive?: boolean;
    ariaLabel?: string;
    type?: "button" | "submit";
  } = {}
): HTMLButtonElement {
  const button = parent.createEl("button", {
    text: label,
    cls: options.className
  });
  button.type = options.type ?? "button";
  if (options.cta) button.addClass("mod-cta");
  if (options.destructive) button.addClass("mod-warning");
  if (options.ariaLabel) button.setAttribute("aria-label", options.ariaLabel);
  button.addEventListener("click", (event) => {
    if (button.type !== "submit") event.preventDefault();
    void runBusy(button, onClick);
  });
  return button;
}

export async function runBusy(
  button: HTMLButtonElement,
  action: () => void | Promise<void>
): Promise<void> {
  if (button.disabled) return;
  button.disabled = true;
  button.setAttribute("aria-busy", "true");
  try {
    await action();
  } catch (error) {
    showError(error);
  } finally {
    button.disabled = false;
    button.removeAttribute("aria-busy");
  }
}

export function showError(error: unknown): void {
  const message = error instanceof Error ? error.message : "Something went wrong.";
  new Notice(message);
}

export function createField(
  parent: HTMLElement,
  label: string,
  description?: string
): { wrapper: HTMLDivElement; control: HTMLDivElement; labelEl: HTMLLabelElement } {
  const wrapper = parent.createDiv({ cls: "life-alignment-field" });
  const labelEl = wrapper.createEl("label", {
    text: label,
    cls: "life-alignment-field__label"
  });
  if (description) {
    wrapper.createDiv({
      text: description,
      cls: "life-alignment-field__description"
    });
  }
  const control = wrapper.createDiv({ cls: "life-alignment-field__control" });
  return { wrapper, control, labelEl };
}

export function connectLabel(
  label: HTMLLabelElement,
  control: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement,
  id: string
): void {
  control.id = id;
  label.htmlFor = id;
}

export function createOption(
  select: HTMLSelectElement,
  value: string,
  label: string,
  selected = false
): HTMLOptionElement {
  const option = select.createEl("option", { text: label, value });
  option.selected = selected;
  return option;
}

export function createProgress(
  parent: HTMLElement,
  value: number,
  label: string,
  options: { maximum?: number; tone?: "normal" | "warning" | "good" } = {}
): HTMLDivElement {
  const maximum = options.maximum ?? 1;
  const fraction = maximum > 0 ? Math.max(0, Math.min(value / maximum, 1)) : 0;
  const progress = parent.createDiv({ cls: "life-alignment-progress" });
  progress.setAttribute("role", "progressbar");
  progress.setAttribute("aria-label", label);
  progress.setAttribute("aria-valuemin", "0");
  progress.setAttribute("aria-valuemax", String(maximum));
  progress.setAttribute("aria-valuenow", String(Math.max(0, value)));
  if (options.tone) progress.addClass(`is-${options.tone}`);
  const fill = progress.createDiv({ cls: "life-alignment-progress__fill" });
  fill.style.width = `${fraction * 100}%`;
  return progress;
}

export function createBadge(
  parent: HTMLElement,
  text: string,
  tone: "neutral" | "good" | "warning" | "danger" = "neutral"
): HTMLSpanElement {
  return parent.createSpan({
    text,
    cls: `life-alignment-badge is-${tone}`
  });
}

export function createEmptyState(
  parent: HTMLElement,
  title: string,
  message: string
): HTMLDivElement {
  const empty = parent.createDiv({ cls: "life-alignment-empty" });
  empty.createEl("h3", { text: title });
  empty.createEl("p", { text: message });
  return empty;
}

export function setDialogTitle(content: HTMLElement, title: string): void {
  const heading = content.createEl("h2", { text: title });
  heading.id = `life-alignment-dialog-${Math.random().toString(36).slice(2)}`;
  content.closest(".modal")?.setAttribute("aria-labelledby", heading.id);
}

export function normalizeWikiLink(value: string): string | undefined {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (trimmed.startsWith("[[") && trimmed.endsWith("]]")) return trimmed;
  return `[[${trimmed}]]`;
}
