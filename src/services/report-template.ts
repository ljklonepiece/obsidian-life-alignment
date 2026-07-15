export const REPORT_BLOCK_START = "<!-- life-alignment:report:start -->";
export const REPORT_BLOCK_END = "<!-- life-alignment:report:end -->";

export class ReportTemplateError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = "ReportTemplateError";
  }
}

export interface NewReportTemplateValues {
  createdDate: string;
  areaLink: string;
  whyTakeaway: string;
  reportMarkdown: string;
}

export function createReportFromTemplate(
  template: string,
  values: NewReportTemplateValues
): string {
  assertDayKey(values.createdDate);
  const { frontmatter, body } = splitFrontmatter(template);
  const populatedFrontmatter = populateFrontmatter(
    frontmatter,
    values.createdDate,
    values.areaLink
  );
  const populatedBody = fillWhyTakeaway(body, values.whyTakeaway).trimEnd();
  const ownedBlock = wrapReportBlock(values.reportMarkdown);
  return `---\n${populatedFrontmatter}\n---\n\n${populatedBody}\n\n${ownedBlock}\n`;
}

export function replaceOwnedReportBlock(
  existingDocument: string,
  reportMarkdown: string
): string {
  const start = existingDocument.indexOf(REPORT_BLOCK_START);
  const end = existingDocument.indexOf(REPORT_BLOCK_END);
  const secondStart = existingDocument.indexOf(
    REPORT_BLOCK_START,
    start + REPORT_BLOCK_START.length
  );
  const secondEnd = existingDocument.indexOf(
    REPORT_BLOCK_END,
    end + REPORT_BLOCK_END.length
  );

  if (start === -1 || end === -1 || end < start) {
    throw new ReportTemplateError(
      "The existing report has no complete Life Alignment ownership block; refusing to overwrite user content"
    );
  }
  if (secondStart !== -1 || secondEnd !== -1) {
    throw new ReportTemplateError(
      "The existing report contains multiple Life Alignment ownership blocks"
    );
  }

  const afterEnd = end + REPORT_BLOCK_END.length;
  return `${existingDocument.slice(0, start)}${wrapReportBlock(reportMarkdown)}${existingDocument.slice(afterEnd)}`;
}

export function wrapReportBlock(reportMarkdown: string): string {
  const content = reportMarkdown.trim();
  return `${REPORT_BLOCK_START}\n${content}\n${REPORT_BLOCK_END}`;
}

function splitFrontmatter(template: string): {
  frontmatter: string;
  body: string;
} {
  const normalized = template.replace(/^\uFEFF/u, "").replace(/\r\n/gu, "\n");
  if (!normalized.startsWith("---\n")) {
    throw new ReportTemplateError("The report template must begin with YAML frontmatter");
  }
  const end = normalized.indexOf("\n---", 4);
  if (end === -1) {
    throw new ReportTemplateError("The report template frontmatter is not closed");
  }
  const closingEnd = end + "\n---".length;
  const frontmatter = normalized.slice(4, end);
  const body = normalized.slice(closingEnd).replace(/^\n+/u, "");
  return { frontmatter, body };
}

function populateFrontmatter(
  frontmatter: string,
  createdDate: string,
  areaLink: string
): string {
  const entries = splitYamlEntries(frontmatter);
  for (const required of ["type", "area", "resource", "is digested", "created"]) {
    if (!entries.some(({ key }) => key === required)) {
      throw new ReportTemplateError(
        `The report template is missing required frontmatter key: ${required}`
      );
    }
  }

  return entries
    .map((entry) => {
      switch (entry.key) {
        case "area":
          return areaLink.trim().length === 0
            ? "area:"
            : `area:\n  - "${escapeYamlDoubleQuoted(areaLink.trim())}"`;
        case "is digested":
          return "is digested: false";
        case "created":
          return `created: ${createdDate}`;
        default:
          return entry.lines.join("\n");
      }
    })
    .join("\n");
}

function splitYamlEntries(frontmatter: string): Array<{
  key: string;
  lines: string[];
}> {
  const entries: Array<{ key: string; lines: string[] }> = [];
  for (const line of frontmatter.split("\n")) {
    const match = /^([^\s#][^:]*):/u.exec(line);
    if (match !== null) {
      entries.push({ key: (match[1] ?? "").trim(), lines: [line] });
      continue;
    }
    const current = entries.at(-1);
    if (current === undefined) {
      if (line.trim().length !== 0) {
        throw new ReportTemplateError(
          "The report template contains unsupported YAML before its first property"
        );
      }
      continue;
    }
    current.lines.push(line);
  }
  return entries;
}

function fillWhyTakeaway(body: string, whyTakeaway: string): string {
  const lines = body.split("\n");
  const whyIndex = lines.findIndex((line) =>
    /^>\s*###\s+Why did I take this note\?\s*$/u.test(line)
  );
  const whenIndex = lines.findIndex((line, index) =>
    index > whyIndex && /^>\s*###\s+When will this note be useful\?\s*$/u.test(line)
  );
  if (whyIndex === -1 || whenIndex === -1) {
    throw new ReportTemplateError(
      "The report template is missing the expected My Takeaways prompts"
    );
  }

  const takeawayLine = `> ${whyTakeaway.trim()}`;
  lines.splice(whyIndex + 1, whenIndex - whyIndex - 1, takeawayLine);
  return lines.join("\n");
}

function escapeYamlDoubleQuoted(value: string): string {
  return value.replace(/\\/gu, "\\\\").replace(/"/gu, '\\"');
}

function assertDayKey(dayKey: string): void {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(dayKey)) {
    throw new ReportTemplateError(`Invalid report creation date: ${dayKey}`);
  }
  const parsed = new Date(`${dayKey}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== dayKey) {
    throw new ReportTemplateError(`Invalid report creation date: ${dayKey}`);
  }
}
