import type { LifeAlignmentSettings } from "./core/types";

export const PLUGIN_ID = "life-alignment";
export const VIEW_TYPE_LIFE_ALIGNMENT = "life-alignment-dashboard";

export const DEFAULT_SETTINGS: LifeAlignmentSettings = {
  recordsFolder: "05-Journals/06-time-alignment/records",
  profilesPath: "05-Journals/06-time-alignment/profiles.json",
  reportsFolder: "06-One-Week-Memory",
  reportTemplatePath: "Templates/Basic Note Template.md",
  reportAreaLink: "[[个人觉醒.base]]",
  dayRolloverHour: 4,
  minimumCompleteDays: 4,
  completenessThreshold: 0.7,
  longRunningMinutes: 240,
  profiles: [],
  recentTitles: []
};
