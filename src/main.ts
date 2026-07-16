import {
  Notice,
  Platform,
  Plugin,
  type TAbstractFile
} from "obsidian";
import {
  LifeAlignmentController,
  normalizeSettings
} from "./controller";
import { PLUGIN_ID, VIEW_TYPE_LIFE_ALIGNMENT } from "./constants";
import type { LifeAlignmentSettings } from "./core/types";
import {
  BatchClassificationModal,
  LifeAlignmentDashboardView,
  LifeAlignmentSettingTab,
  ManualActivityEditorModal,
  ParallelActivityModal,
  QuickActivityModal,
  WeeklyEvidenceReviewModal
} from "./ui";

interface StoredPluginData {
  settings?: Partial<LifeAlignmentSettings>;
  /** Used only when browser-local storage is unavailable. */
  deviceId?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isSettingsObject(
  value: unknown
): value is Partial<LifeAlignmentSettings> {
  return isRecord(value);
}

export default class LifeAlignmentPlugin extends Plugin {
  private controller?: LifeAlignmentController;
  private pluginSettings = normalizeSettings(undefined);
  private statusBar?: HTMLElement;
  private unsubscribe?: () => void;
  private warnedActivityId?: string;

  public async onload(): Promise<void> {
    const stored = await this.loadStoredData();
    this.pluginSettings = normalizeSettings(stored.settings);
    const deviceId = this.resolveDeviceId(stored.deviceId);
    const controller = new LifeAlignmentController({
      app: this.app,
      settings: this.pluginSettings,
      deviceId,
      saveSettings: async (settings) => {
        this.pluginSettings = settings;
        await this.saveData({ settings, deviceId } satisfies StoredPluginData);
      }
    });
    this.controller = controller;
    await controller.initialize();

    this.registerView(
      VIEW_TYPE_LIFE_ALIGNMENT,
      (leaf) => new LifeAlignmentDashboardView(leaf, this.app, controller)
    );
    this.addSettingTab(new LifeAlignmentSettingTab(this.app, this, controller));
    this.registerCommands(controller);

    this.addRibbonIcon("activity", "Open Life Alignment", () => {
      void this.openDashboard();
    });
    if (!Platform.isMobile) {
      this.statusBar = this.addStatusBarItem();
      this.statusBar.addClass("life-alignment-status");
      this.statusBar.setAttribute("role", "button");
      this.statusBar.setAttribute("tabindex", "0");
      this.statusBar.addEventListener("click", () => {
        void this.openQuickActivity();
      });
      this.statusBar.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          void this.openQuickActivity();
        }
      });
    }

    this.unsubscribe = controller.subscribe(() => {
      void this.refreshStatus();
    });
    this.registerInterval(
      window.setInterval(() => {
        void this.refreshStatus();
      }, 60_000)
    );
    this.registerVaultInvalidation(controller);
    this.app.workspace.onLayoutReady(() => {
      void this.refreshStatus();
    });
  }

  public onunload(): void {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
  }

  private registerCommands(controller: LifeAlignmentController): void {
    this.addCommand({
      id: "open-dashboard",
      name: "Open dashboard",
      callback: () => this.openDashboard()
    });
    this.addCommand({
      id: "start-or-switch-activity",
      name: "Start or switch activity",
      callback: () => this.openQuickActivity()
    });
    this.addCommand({
      id: "start-parallel-activity",
      name: "Start parallel activity",
      callback: () => this.openParallelActivity()
    });
    this.addCommand({
      id: "stop-current-activity",
      name: "Stop current activity",
      callback: async () => {
        try {
          await controller.stopActivity();
          new Notice("Current activity stopped");
        } catch (error) {
          this.showError(error);
        }
      }
    });
    this.addCommand({
      id: "start-day",
      name: "Start waking day",
      callback: async () => {
        try {
          await controller.startDay();
          new Notice("Waking day started");
        } catch (error) {
          this.showError(error);
        }
      }
    });
    this.addCommand({
      id: "end-day",
      name: "End waking day",
      callback: async () => {
        try {
          await controller.endDay();
          new Notice("Waking day ended");
        } catch (error) {
          this.showError(error);
        }
      }
    });
    this.addCommand({
      id: "add-past-activity",
      name: "Add past activity",
      callback: async () => {
        try {
          const snapshot = await controller.getDashboardSnapshot();
          new ManualActivityEditorModal(
            this.app,
            controller,
            snapshot.activeProfile
          ).open();
        } catch (error) {
          this.showError(error);
        }
      }
    });
    this.addCommand({
      id: "open-classification-inbox",
      name: "Open classification inbox",
      callback: async () => {
        try {
          const snapshot = await controller.getDashboardSnapshot();
          new BatchClassificationModal(
            this.app,
            controller,
            snapshot.activeProfile
          ).open();
        } catch (error) {
          this.showError(error);
        }
      }
    });
    this.addCommand({
      id: "review-weekly-evidence",
      name: "Review weekly evidence",
      callback: async () => {
        try {
          const snapshot = await controller.getDashboardSnapshot();
          new WeeklyEvidenceReviewModal(
            this.app,
            controller,
            snapshot.week.weekKey
          ).open();
        } catch (error) {
          this.showError(error);
        }
      }
    });
    this.addCommand({
      id: "generate-weekly-review",
      name: "Generate weekly review note",
      callback: async () => {
        try {
          const path = await controller.generateWeeklyReport();
          new Notice(`Weekly review created at ${path}`);
        } catch (error) {
          this.showError(error);
        }
      }
    });
    this.addCommand({
      id: "export-json",
      name: "Export records as JSON",
      callback: () => this.exportRecords("json")
    });
    this.addCommand({
      id: "export-csv",
      name: "Export records as CSV",
      callback: () => this.exportRecords("csv")
    });
  }

  private async openDashboard(): Promise<void> {
    const existing = this.app.workspace.getLeavesOfType(VIEW_TYPE_LIFE_ALIGNMENT)[0];
    const leaf = existing ?? this.app.workspace.getLeaf("tab");
    if (existing === undefined) {
      await leaf.setViewState({
        type: VIEW_TYPE_LIFE_ALIGNMENT,
        active: true
      });
    }
    await this.app.workspace.revealLeaf(leaf);
  }

  private async openQuickActivity(): Promise<void> {
    const controller = this.controller;
    if (controller === undefined) return;
    try {
      const snapshot = await controller.getDashboardSnapshot();
      new QuickActivityModal(
        this.app,
        controller,
        snapshot.currentActivity
      ).open();
    } catch (error) {
      this.showError(error);
    }
  }

  private openParallelActivity(): void {
    const controller = this.controller;
    if (controller === undefined) return;
    new ParallelActivityModal(this.app, controller).open();
  }

  private async exportRecords(format: "json" | "csv"): Promise<void> {
    const controller = this.controller;
    if (controller === undefined) return;
    try {
      const path = await controller.exportData(format);
      new Notice(`${format.toLocaleUpperCase()} exported to ${path}`);
    } catch (error) {
      this.showError(error);
    }
  }

  private async refreshStatus(): Promise<void> {
    const controller = this.controller;
    if (controller === undefined || this.statusBar === undefined) return;
    try {
      const snapshot = await controller.getDashboardSnapshot();
      const current = snapshot.currentActivity;
      if (current === undefined) {
        this.statusBar.setText("Life: idle");
        this.statusBar.setAttribute("aria-label", "Life Alignment: no activity running");
        this.warnedActivityId = undefined;
        return;
      }
      const minutes = Math.max(
        0,
        Math.floor((Date.parse(snapshot.capturedAt) - Date.parse(current.startedAt)) / 60_000)
      );
      this.statusBar.setText(`Life: ${current.title} · ${String(minutes)}m`);
      this.statusBar.setAttribute(
        "aria-label",
        `Life Alignment: ${current.title}, running ${String(minutes)} minutes`
      );
      if (
        minutes >= controller.getSettings().longRunningMinutes &&
        this.warnedActivityId !== current.id
      ) {
        this.warnedActivityId = current.id;
        new Notice(
          `“${current.title}” has run for ${String(minutes)} minutes. Keep it running or correct the end time.`,
          8_000
        );
      }
    } catch {
      this.statusBar.setText("Life: data needs review");
    }
  }

  private registerVaultInvalidation(controller: LifeAlignmentController): void {
    const invalidatePath = (path: string): void => {
      const settings = controller.getSettings();
      if (path === settings.profilesPath) {
        void controller.reloadProfilesFromVault().catch((error) => {
          this.showError(error);
        });
        return;
      }
      if (path === settings.recordsFolder || path.startsWith(`${settings.recordsFolder}/`)) {
        controller.invalidateExternalData();
      }
    };
    const invalidate = (file: TAbstractFile): void => invalidatePath(file.path);
    this.registerEvent(this.app.vault.on("create", invalidate));
    this.registerEvent(this.app.vault.on("modify", invalidate));
    this.registerEvent(this.app.vault.on("delete", invalidate));
    this.registerEvent(
      this.app.vault.on("rename", (file, oldPath) => {
        invalidatePath(oldPath);
        invalidate(file);
      })
    );
  }

  private async loadStoredData(): Promise<StoredPluginData> {
    const value: unknown = await this.loadData();
    if (!isRecord(value)) return {};
    if ("settings" in value) {
      return {
        ...(isSettingsObject(value.settings) ? { settings: value.settings } : {}),
        ...(typeof value.deviceId === "string" ? { deviceId: value.deviceId } : {})
      };
    }
    return isSettingsObject(value) ? { settings: value } : {};
  }

  private resolveDeviceId(fallback?: string): string {
    const key = `${PLUGIN_ID}:${this.app.vault.getName()}:device-id`;
    try {
      const stored = window.localStorage.getItem(key);
      if (stored !== null && stored.length > 0) return stored;
      const created = this.createDeviceId();
      window.localStorage.setItem(key, created);
      return created;
    } catch {
      return fallback ?? this.createDeviceId();
    }
  }

  private createDeviceId(): string {
    return typeof window.crypto.randomUUID !== "function"
      ? `device-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
      : `device-${window.crypto.randomUUID()}`;
  }

  private showError(error: unknown): void {
    new Notice(error instanceof Error ? error.message : "Life Alignment could not complete that action");
  }
}
