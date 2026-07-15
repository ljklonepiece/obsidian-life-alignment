import type {
  Outcome,
  OutcomeState,
  UnderstandingEvidence,
  UnderstandingKind
} from "./types";

const RETENTION_DELAY_MS = 7 * 24 * 60 * 60 * 1_000;

export type EvidenceIssueCode =
  | "invalid_timestamp"
  | "missing_subject"
  | "recall_required"
  | "source_revealed_too_early"
  | "independent_application_required"
  | "application_artifact_required"
  | "application_context_required"
  | "retention_not_eligible"
  | "transfer_not_demonstrated";

export interface EvidenceIssue {
  code: EvidenceIssueCode;
  message: string;
}

export interface EvidenceValidation {
  valid: boolean;
  issues: EvidenceIssue[];
}

export interface OutcomeTransitionValidation {
  valid: boolean;
  reason?: string;
}

const outcomeOrder: Record<OutcomeState, number> = {
  unassessed: 0,
  produced: 1,
  verified: 2,
  accepted: 3,
  effective: 4
};

function subjectMatches(
  candidate: UnderstandingEvidence,
  prior: UnderstandingEvidence
): boolean {
  if (candidate.outcomeId !== undefined) {
    return candidate.outcomeId === prior.outcomeId;
  }
  if (candidate.activityId !== undefined) {
    return candidate.activityId === prior.activityId;
  }
  return candidate.title.trim().toLocaleLowerCase() === prior.title.trim().toLocaleLowerCase();
}

function nonEmpty(value: string | undefined): boolean {
  return value !== undefined && value.trim().length > 0;
}

function issue(code: EvidenceIssueCode, message: string): EvidenceIssue {
  return { code, message };
}

function requiresRecall(kind: UnderstandingKind): boolean {
  return kind === "explainable" || kind === "retained";
}

export function validateUnderstandingEvidence(
  candidate: UnderstandingEvidence,
  history: readonly UnderstandingEvidence[]
): EvidenceValidation {
  const issues: EvidenceIssue[] = [];
  const occurredAt = Date.parse(candidate.occurredAt);
  if (!Number.isFinite(occurredAt)) {
    issues.push(issue("invalid_timestamp", "Evidence requires a valid occurredAt instant"));
  }
  if (
    candidate.activityId === undefined &&
    candidate.outcomeId === undefined &&
    candidate.title.trim().length === 0
  ) {
    issues.push(issue("missing_subject", "Evidence must identify what was understood"));
  }

  if (requiresRecall(candidate.kind)) {
    if (!nonEmpty(candidate.recallResponse)) {
      issues.push(
        issue("recall_required", `${candidate.kind} requires a free-recall response`)
      );
    }
    if (!candidate.sourceRevealedAfterResponse) {
      issues.push(
        issue(
          "source_revealed_too_early",
          "The response must be recorded before the source is revealed"
        )
      );
    }
  }

  if (
    candidate.kind === "independently_applied" ||
    candidate.kind === "transferred"
  ) {
    if (candidate.supportMode !== "independent") {
      issues.push(
        issue(
          "independent_application_required",
          `${candidate.kind} requires application without step-by-step AI direction`
        )
      );
    }
    if (!nonEmpty(candidate.artifactRef)) {
      issues.push(
        issue(
          "application_artifact_required",
          `${candidate.kind} requires a link to the independent application`
        )
      );
    }
    if (!nonEmpty(candidate.projectContext)) {
      issues.push(
        issue(
          "application_context_required",
          `${candidate.kind} requires an application context`
        )
      );
    }
  }

  const relatedPrior = history.filter(
    (prior) =>
      subjectMatches(candidate, prior) &&
      Number.isFinite(Date.parse(prior.occurredAt)) &&
      Date.parse(prior.occurredAt) < occurredAt
  );
  if (candidate.kind === "retained") {
    const eligible = relatedPrior.some(
      (prior) =>
        prior.kind === "explainable" &&
        occurredAt - Date.parse(prior.occurredAt) >= RETENTION_DELAY_MS
    );
    if (!eligible) {
      issues.push(
        issue(
          "retention_not_eligible",
          "Retained understanding requires an explainable check at least seven days earlier"
        )
      );
    }
  }

  if (candidate.kind === "transferred") {
    const hasDifferentContext = relatedPrior.some(
      (prior) =>
        (prior.kind === "independently_applied" || prior.kind === "transferred") &&
        nonEmpty(prior.projectContext) &&
        prior.projectContext !== candidate.projectContext
    );
    if (!hasDifferentContext) {
      issues.push(
        issue(
          "transfer_not_demonstrated",
          "Transfer requires a prior independent application in a different context"
        )
      );
    }
  }

  return { valid: issues.length === 0, issues };
}

export function retentionEligibleAt(
  subject: Pick<UnderstandingEvidence, "activityId" | "outcomeId" | "title">,
  history: readonly UnderstandingEvidence[]
): string | undefined {
  const probe: UnderstandingEvidence = {
    id: "eligibility-probe",
    title: subject.title,
    kind: "retained",
    occurredAt: new Date(0).toISOString(),
    sourceRevealedAfterResponse: false,
    ...(subject.activityId === undefined ? {} : { activityId: subject.activityId }),
    ...(subject.outcomeId === undefined ? {} : { outcomeId: subject.outcomeId })
  };
  const explainable = history
    .filter((evidence) => evidence.kind === "explainable" && subjectMatches(probe, evidence))
    .map((evidence) => Date.parse(evidence.occurredAt))
    .filter(Number.isFinite)
    .sort((left, right) => left - right)[0];
  return explainable === undefined
    ? undefined
    : new Date(explainable + RETENTION_DELAY_MS).toISOString();
}

export function validateOutcomeTransition(
  previous: Outcome | undefined,
  next: Outcome
): OutcomeTransitionValidation {
  if (next.id.trim().length === 0 || next.activityId.trim().length === 0) {
    return { valid: false, reason: "Outcome and activity IDs are required" };
  }
  if (!Number.isFinite(Date.parse(next.occurredAt))) {
    return { valid: false, reason: "Outcome occurredAt must be a valid instant" };
  }
  if (previous !== undefined) {
    if (previous.id !== next.id || previous.activityId !== next.activityId) {
      return { valid: false, reason: "An outcome cannot change identity or activity" };
    }
    if (outcomeOrder[next.state] < outcomeOrder[previous.state]) {
      return { valid: false, reason: "Outcome assessment cannot silently move backward" };
    }
  }
  if (next.state === "produced" && next.artifactRefs.length === 0) {
    return { valid: false, reason: "A produced outcome requires an artifact reference" };
  }
  if (
    (next.state === "verified" || next.state === "effective") &&
    next.evidenceRefs.length === 0
  ) {
    return { valid: false, reason: `${next.state} requires an evidence reference` };
  }
  return { valid: true };
}

/** Returns no more than three newest outcomes that still need a weekly check. */
export function selectEvidenceCheckCandidates(
  outcomes: readonly Outcome[],
  understanding: readonly UnderstandingEvidence[],
  limit = 3
): Outcome[] {
  const cappedLimit = Math.max(0, Math.min(3, Math.floor(limit)));
  const assessedOutcomeIds = new Set(
    understanding
      .map((evidence) => evidence.outcomeId)
      .filter((id): id is string => id !== undefined)
  );
  return outcomes
    .filter(
      (outcome) =>
        outcome.state !== "effective" && !assessedOutcomeIds.has(outcome.id)
    )
    .sort(
      (left, right) =>
        right.occurredAt.localeCompare(left.occurredAt) || left.id.localeCompare(right.id)
    )
    .slice(0, cappedLimit);
}

export function understandingDistribution(
  evidence: readonly UnderstandingEvidence[]
): Record<UnderstandingKind, number> {
  const distribution: Record<UnderstandingKind, number> = {
    consumed: 0,
    recognized: 0,
    explainable: 0,
    independently_applied: 0,
    retained: 0,
    transferred: 0
  };
  for (const item of evidence) {
    distribution[item.kind] += 1;
  }
  return distribution;
}
