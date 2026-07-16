import { describe, expect, it } from "vitest";
import {
  ReportService,
  type WeeklyReportData
} from "../src/services/report-service";
import {
  REPORT_BLOCK_END,
  REPORT_BLOCK_START
} from "../src/services/report-template";
import { MemoryVaultAdapter } from "./data-test-utils";

const TEMPLATE_PATH = "Templates/Basic Note Template.md";
const TEMPLATE = `---
type:
  - note
area:
resource:
is digested:
created: {{date}}
---

> [!NOTE] My Takeaways
> ### Why did I take this note?
>
> ### When will this note be useful?
>
> ### What are other relevant topics or analogy?

------
`;

describe("ReportService", () => {
  it("creates a template-compliant report with a plugin-owned block", async () => {
    const adapter = new MemoryVaultAdapter();
    adapter.seedFile(TEMPLATE_PATH, TEMPLATE);
    const service = reportService(adapter);
    const input = reportData({
      experiments: ["- [ ] Protect a focus block", "Compare outcome evidence"],
      evidenceCandidates: [
        { title: "One", evidenceType: "outcome", state: "verified" },
        { title: "Two", evidenceType: "understanding", state: "explainable" },
        { title: "Three", evidenceType: "outcome", state: "accepted" },
        { title: "Four", evidenceType: "outcome", state: "effective" }
      ]
    });

    const result = await service.generate(input);
    const content = adapter.files.get(result.path) ?? "";

    expect(result).toMatchObject({
      path: "06-One-Week-Memory/Time Alignment Review — 2026-W29.md",
      disposition: "created"
    });
    expect(content).toContain("is digested: false");
    expect(content).toContain("created: 2026-07-15");
    expect(content).toContain('area:\n  - "[[个人觉醒.base]]"');
    expect(content).toContain(
      "> Review how my human attention, outcomes, and understanding aligned with my life red dot during 2026-W29."
    );
    expect(content).toContain(REPORT_BLOCK_START);
    expect(content).toContain(REPORT_BLOCK_END);
    expect(content).toContain("## Human attention");
    expect(content).toContain("5 consumed, 1 recognized, 2 explainable");
    expect(content).toContain("- Protect a focus block");
    expect(content).not.toContain("- [ ] Protect a focus block");
    expect(content).not.toContain("Four — effective");
    expect(content).toContain("does not automatically monitor AI applications");
  });

  it("updates only the owned block and preserves user writing", async () => {
    const adapter = new MemoryVaultAdapter();
    adapter.seedFile(TEMPLATE_PATH, TEMPLATE);
    const service = reportService(adapter);
    const first = await service.generate(reportData());
    const initial = adapter.files.get(first.path) ?? "";
    adapter.files.set(first.path, `${initial}\nMy own weekly reflection.\n`);

    const second = await service.generate(
      reportData({ trackedMinutes: 900, completeness: 0.9 })
    );
    const updated = adapter.files.get(second.path) ?? "";

    expect(second.disposition).toBe("updated");
    expect(updated).toContain("Tracked human attention: 15h");
    expect(updated).toContain("My own weekly reflection.");
    expect(updated.match(/life-alignment:report:start/gu)).toHaveLength(1);
  });

  it("refuses to overwrite an existing unowned note", async () => {
    const adapter = new MemoryVaultAdapter();
    adapter.seedFile(TEMPLATE_PATH, TEMPLATE);
    const service = reportService(adapter);
    const path = service.reportPath("2026-W29");
    adapter.seedFile(path, "My manually written report");

    await expect(service.generate(reportData())).rejects.toThrow(
      "refusing to overwrite user content"
    );
    expect(adapter.files.get(path)).toBe("My manually written report");
  });
});

function reportService(adapter: MemoryVaultAdapter): ReportService {
  return new ReportService(adapter, {
    reportsFolder: "06-One-Week-Memory",
    reportTemplatePath: TEMPLATE_PATH,
    reportAreaLink: "[[个人觉醒.base]]"
  });
}

function reportData(overrides: Partial<WeeklyReportData> = {}): WeeklyReportData {
  return {
    weekKey: "2026-W29",
    createdDate: "2026-07-15",
    periodStart: "2026-07-13",
    periodEnd: "2026-07-19",
    completedDays: 5,
    expectedDays: 7,
    completeness: 0.8,
    trackedMinutes: 780,
    untrackedMinutes: 120,
    unclassifiedActivities: 1,
    unresolvedConflicts: 0,
    buckets: [
      {
        bucketId: "path-1",
        label: "Frontier technology",
        kind: "red_dot",
        priority: true,
        targetKind: "minimum",
        targetMinutes: 300,
        directMinutes: 270,
        enablingMinutes: 90,
        foundationMinutes: 0,
        obligationMinutes: 0,
        driftMinutes: 0,
        totalMinutes: 360,
        verifiedOutcomes: 2
      }
    ],
    outcomeCounts: { unassessed: 1, produced: 2, verified: 2 },
    understandingCounts: { consumed: 5, recognized: 1, explainable: 2 },
    ...overrides
  };
}
