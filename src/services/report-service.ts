import type {
  AlignmentRole,
  OutcomeState,
  UnderstandingKind,
  WeeklyEvidenceStatus
} from "../core/types";
import {
  normalizeVaultPath,
  writeVaultFile,
  type VaultAdapterLike
} from "../data/vault-adapter";
import {
  deriveWeeklyEvidenceStatus,
  formatDuration,
  suggestWeeklyExperiments,
  targetActualMinutes,
  type WeeklyBucketSummary
} from "./report-metrics";
import {
  createReportFromTemplate,
  replaceOwnedReportBlock
} from "./report-template";

const ROLE_ORDER: readonly AlignmentRole[] = [
  "direct",
  "enabling",
  "foundation",
  "obligation",
  "drift"
];
const OUTCOME_ORDER: readonly OutcomeState[] = [
  "unassessed",
  "produced",
  "verified",
  "accepted",
  "effective"
];
const UNDERSTANDING_ORDER: readonly UnderstandingKind[] = [
  "consumed",
  "recognized",
  "explainable",
  "independently_applied",
  "retained",
  "transferred"
];

export interface WeeklyReportBucket extends WeeklyBucketSummary {
  verifiedOutcomes?: number;
}

export interface WeeklyEvidenceCandidate {
  title: string;
  evidenceType: "outcome" | "understanding";
  state: OutcomeState | UnderstandingKind;
  bucketLabel?: string;
  artifactRef?: string;
}

export interface WeeklyReportData {
  weekKey: string;
  createdDate: string;
  periodStart: string;
  periodEnd: string;
  completedDays: number;
  expectedDays: number;
  completeness: number;
  trackedMinutes: number;
  untrackedMinutes: number;
  unclassifiedActivities: number;
  unresolvedConflicts: number;
  roleMinutes?: Partial<Record<AlignmentRole, number>>;
  buckets: readonly WeeklyReportBucket[];
  outcomeCounts: Partial<Record<OutcomeState, number>>;
  understandingCounts: Partial<Record<UnderstandingKind, number>>;
  evidenceCandidates?: readonly WeeklyEvidenceCandidate[];
  energyProgressNotes?: readonly string[];
  experiments?: readonly string[];
  evidenceStatus?: WeeklyEvidenceStatus;
  minimumCompleteDays?: number;
  completenessThreshold?: number;
}

export interface ReportServiceConfig {
  reportsFolder: string;
  reportTemplatePath: string;
  reportAreaLink: string;
}

export interface WeeklyReportWriteResult {
  path: string;
  disposition: "created" | "updated";
  evidenceStatus: WeeklyEvidenceStatus;
  experiments: string[];
}

export class ReportService {
  private readonly reportsFolder: string;
  private readonly reportTemplatePath: string;
  private readonly reportAreaLink: string;
  private writeQueue: Promise<void> = Promise.resolve();

  public constructor(
    private readonly adapter: VaultAdapterLike,
    config: ReportServiceConfig
  ) {
    this.reportsFolder = normalizeVaultPath(config.reportsFolder);
    this.reportTemplatePath = normalizeVaultPath(config.reportTemplatePath);
    this.reportAreaLink = config.reportAreaLink;
    if (this.reportsFolder.length === 0 || this.reportTemplatePath.length === 0) {
      throw new Error("reportsFolder and reportTemplatePath are required");
    }
  }

  public reportPath(weekKey: string): string {
    assertWeekKey(weekKey);
    return `${this.reportsFolder}/Time Alignment Review — ${weekKey}.md`;
  }

  public generate(data: WeeklyReportData): Promise<WeeklyReportWriteResult> {
    validateReportData(data);
    const evidenceStatus = data.evidenceStatus ?? deriveWeeklyEvidenceStatus({
      completedDays: data.completedDays,
      completeness: data.completeness,
      unresolvedConflicts: data.unresolvedConflicts,
      buckets: data.buckets,
      minimumCompleteDays: data.minimumCompleteDays,
      completenessThreshold: data.completenessThreshold
    });
    const experiments = data.experiments === undefined
      ? suggestWeeklyExperiments({
          completeness: data.completeness,
          completenessThreshold: data.completenessThreshold,
          unclassifiedActivities: data.unclassifiedActivities,
          unresolvedConflicts: data.unresolvedConflicts,
          buckets: data.buckets
        })
      : data.experiments.slice(0, 2).map(cleanExperiment);
    const markdown = renderWeeklyReport(data, evidenceStatus, experiments);
    const path = this.reportPath(data.weekKey);

    return this.enqueueWrite(async () => {
      if (await this.adapter.exists(path)) {
        const existing = await this.adapter.read(path);
        const updated = replaceOwnedReportBlock(existing, markdown);
        await writeVaultFile(this.adapter, path, updated);
        return { path, disposition: "updated", evidenceStatus, experiments };
      }

      if (!(await this.adapter.exists(this.reportTemplatePath))) {
        throw new Error(`Report template not found: ${this.reportTemplatePath}`);
      }
      const template = await this.adapter.read(this.reportTemplatePath);
      const document = createReportFromTemplate(template, {
        createdDate: data.createdDate,
        areaLink: this.reportAreaLink,
        whyTakeaway:
          `Review how my human attention, outcomes, and understanding aligned with my life red dot during ${data.weekKey}.`,
        reportMarkdown: markdown
      });
      await writeVaultFile(this.adapter, path, document);
      return { path, disposition: "created", evidenceStatus, experiments };
    });
  }

  private enqueueWrite<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.writeQueue.then(operation, operation);
    this.writeQueue = result.then(
      () => undefined,
      () => undefined
    );
    return result;
  }
}

export function renderWeeklyReport(
  data: WeeklyReportData,
  evidenceStatus: WeeklyEvidenceStatus = data.evidenceStatus ??
    deriveWeeklyEvidenceStatus({
      completedDays: data.completedDays,
      completeness: data.completeness,
      unresolvedConflicts: data.unresolvedConflicts,
      buckets: data.buckets,
      minimumCompleteDays: data.minimumCompleteDays,
      completenessThreshold: data.completenessThreshold
    }),
  experiments: readonly string[] = data.experiments ??
    suggestWeeklyExperiments({
      completeness: data.completeness,
      completenessThreshold: data.completenessThreshold,
      unclassifiedActivities: data.unclassifiedActivities,
      unresolvedConflicts: data.unresolvedConflicts,
      buckets: data.buckets
    })
): string {
  validateReportData(data);
  const roleMinutes = data.roleMinutes ?? sumRoleMinutes(data.buckets);
  const candidates = (data.evidenceCandidates ?? []).slice(0, 3);
  const lines: string[] = [
    `# Time Alignment Review — ${data.weekKey}`,
    "",
    `Period: ${data.periodStart} to ${data.periodEnd}`,
    "",
    "## Evidence quality",
    "",
    `- Conclusion: **${statusLabel(evidenceStatus.status)}**`,
    `- Completed days: ${data.completedDays}/${data.expectedDays}`,
    `- Capture completeness: ${formatPercent(data.completeness)}`,
    `- Tracked human attention: ${formatDuration(data.trackedMinutes)}`,
    `- Untracked waking time: ${formatDuration(data.untrackedMinutes)}`,
    `- Unclassified activities: ${data.unclassifiedActivities}`,
    `- Unresolved conflicts: ${data.unresolvedConflicts}`
  ];

  for (const reason of evidenceStatus.reasons) {
    lines.push(`- Evidence note: ${cleanInline(reason)}`);
  }

  lines.push(
    "",
    "## Human attention",
    "",
    "| Role | Time |",
    "| --- | ---: |"
  );
  for (const role of ROLE_ORDER) {
    lines.push(`| ${roleLabel(role)} | ${formatDuration(roleMinutes[role] ?? 0)} |`);
  }

  lines.push(
    "",
    "### Allocation by path and foundation",
    "",
    "| Bucket | Kind | Direct | Enabling | Foundation | Obligation | Drift | Total | Target evidence | Verified outcomes |",
    "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- | ---: |"
  );
  if (data.buckets.length === 0) {
    lines.push("| _No classified time_ | — | — | — | — | — | — | — | — | — |");
  } else {
    for (const bucket of data.buckets) {
      lines.push(
        `| ${escapeTableCell(bucket.label)} | ${bucketKindLabel(bucket.kind)} | ${formatDuration(bucket.directMinutes)} | ${formatDuration(bucket.enablingMinutes)} | ${formatDuration(bucket.foundationMinutes)} | ${formatDuration(bucket.obligationMinutes)} | ${formatDuration(bucket.driftMinutes)} | ${formatDuration(bucket.totalMinutes)} | ${targetEvidenceLabel(bucket)} | ${bucket.verifiedOutcomes ?? 0} |`
      );
    }
  }

  lines.push(
    "",
    "## Outcomes and understanding",
    "",
    "### Outcome evidence",
    ""
  );
  lines.push(renderDistribution(OUTCOME_ORDER, data.outcomeCounts, outcomeLabel));
  lines.push("", "### Understanding evidence", "");
  lines.push(
    renderDistribution(
      UNDERSTANDING_ORDER,
      data.understandingCounts,
      understandingLabel
    )
  );

  lines.push("", "### Evidence check candidates", "");
  if (candidates.length === 0) {
    lines.push("_No outcome or understanding candidates were selected this week._");
  } else {
    for (const candidate of candidates) {
      const context = candidate.bucketLabel === undefined
        ? ""
        : ` · ${cleanInline(candidate.bucketLabel)}`;
      const reference = candidate.artifactRef === undefined
        ? ""
        : ` · ${cleanInline(candidate.artifactRef)}`;
      lines.push(
        `- ${cleanInline(candidate.title)} — ${evidenceStateLabel(candidate.state)}${context}${reference}`
      );
    }
  }

  if ((data.energyProgressNotes ?? []).length > 0) {
    lines.push("", "### Energy and progress patterns", "");
    for (const note of data.energyProgressNotes ?? []) {
      lines.push(`- ${cleanInline(note)}`);
    }
  }

  lines.push("", "## Experiments for next week", "");
  for (const experiment of experiments.slice(0, 2)) {
    lines.push(`- ${cleanExperiment(experiment)}`);
  }
  lines.push(
    "",
    "> [!NOTE] AI concurrency boundary",
    "> Manually recorded parallel workstreams remain separate from finite human attention. This release does not automatically monitor AI applications or convert workstream duration into extra human hours."
  );

  return lines.join("\n");
}

function validateReportData(data: WeeklyReportData): void {
  assertWeekKey(data.weekKey);
  for (const [label, value] of [
    ["completedDays", data.completedDays],
    ["expectedDays", data.expectedDays],
    ["trackedMinutes", data.trackedMinutes],
    ["untrackedMinutes", data.untrackedMinutes],
    ["unclassifiedActivities", data.unclassifiedActivities],
    ["unresolvedConflicts", data.unresolvedConflicts]
  ] as const) {
    if (!Number.isFinite(value) || value < 0) {
      throw new Error(`${label} must be a non-negative number`);
    }
  }
  if (!Number.isFinite(data.completeness) || data.completeness < 0 || data.completeness > 1) {
    throw new Error("completeness must be between 0 and 1");
  }
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(data.createdDate)) {
    throw new Error("createdDate must use YYYY-MM-DD");
  }
}

function sumRoleMinutes(
  buckets: readonly WeeklyReportBucket[]
): Record<AlignmentRole, number> {
  const result: Record<AlignmentRole, number> = {
    direct: 0,
    enabling: 0,
    foundation: 0,
    obligation: 0,
    drift: 0
  };
  for (const bucket of buckets) {
    result.direct += bucket.directMinutes;
    result.enabling += bucket.enablingMinutes;
    result.foundation += bucket.foundationMinutes;
    result.obligation += bucket.obligationMinutes;
    result.drift += bucket.driftMinutes;
  }
  return result;
}

function targetEvidenceLabel(bucket: WeeklyReportBucket): string {
  if (bucket.targetMinutes === undefined) {
    return "Not configured";
  }
  const actual = targetActualMinutes(bucket);
  const relation = bucket.targetKind === "maximum" ? "max" : "min";
  return `${formatDuration(actual)} / ${formatDuration(bucket.targetMinutes)} ${relation}`;
}

function renderDistribution<T extends string>(
  order: readonly T[],
  counts: Partial<Record<T, number>>,
  label: (value: T) => string
): string {
  return order.map((key) => `${counts[key] ?? 0} ${label(key)}`).join(", ");
}

function statusLabel(status: WeeklyEvidenceStatus["status"]): string {
  switch (status) {
    case "insufficient_evidence":
      return "Insufficient evidence";
    case "on_course":
      return "On course";
    case "mixed":
      return "Mixed";
    case "needs_attention":
      return "Needs attention";
  }
}

function roleLabel(role: AlignmentRole): string {
  return role.charAt(0).toLocaleUpperCase() + role.slice(1);
}

function bucketKindLabel(kind: WeeklyReportBucket["kind"]): string {
  switch (kind) {
    case "red_dot":
      return "Red-dot path";
    case "foundation":
      return "Foundation";
    case "other":
      return "Other";
  }
}

function outcomeLabel(state: OutcomeState): string {
  return state;
}

function understandingLabel(kind: UnderstandingKind): string {
  return kind.replace(/_/gu, " ");
}

function evidenceStateLabel(state: OutcomeState | UnderstandingKind): string {
  return state.replace(/_/gu, " ");
}

function formatPercent(value: number): string {
  return `${Math.round(value * 100)}%`;
}

function cleanExperiment(value: string): string {
  return cleanInline(value).replace(/^(?:-\s*)?\[[ xX]\]\s*/u, "");
}

function cleanInline(value: string): string {
  return value.replace(/[\r\n]+/gu, " ").trim();
}

function escapeTableCell(value: string): string {
  return cleanInline(value).replace(/\|/gu, "\\|");
}

function assertWeekKey(weekKey: string): void {
  if (!/^\d{4}-W(?:0[1-9]|[1-4]\d|5[0-3])$/u.test(weekKey)) {
    throw new Error(`Invalid ISO week key: ${weekKey}`);
  }
}
