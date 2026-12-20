const blocks = (count: number, render: (index: number) => string) =>
  Array.from({ length: count }, (_, index) => render(index + 1));

export const paragraphs = (count: number) =>
  blocks(count, (index) => `AUDIT-P${count}-${index}: Plan the next review and record the result.`).join("\n\n");

export const checklist = (count: number) => blocks(count, (index) => `- [ ] Work item ${index}`).join("\n");

export const table = (label: string, rows: number, columns: number) =>
  [
    `| ${blocks(columns, (column) => `${label} ${column}`).join(" | ")} |`,
    `| ${blocks(columns, (column) => (column % 2 === 0 ? ":---:" : "---")).join(" | ")} |`,
    ...blocks(
      rows,
      (row) => `| ${blocks(columns, (column) => (column === 2 ? "" : `${row}.${column}`)).join(" | ")} |`,
    ),
  ].join("\n");

export const externalImageHtml = '<p>FragmentAlpha</p><img src="/favicon.ico" alt="FigureBeta"><p>FragmentGamma</p>';
export const referenceSource = "https://example.invalid/reference-source";
export const unusedDefinition = `[forecast-source]: ${referenceSource}`;
export const footnoteDefinition = "[^f]: Synthetic explanation";
export const imageMarkdown = "![Audit illustration](/favicon.ico)";

export const corpus = {
  small: "Audit start with **bold**, *emphasis*, and `code`.\n\nAudit end.",
  p25: paragraphs(25),
  p100: paragraphs(100),
  p500: paragraphs(500),
  tasks500: checklist(500),
  tables12: blocks(12, (index) => table(`AUDIT-T${index}`, 12, 6)).join("\n\n"),
  long: blocks(5, (index) => `AUDIT-L${index} ${"Synthetic review text with several words. ".repeat(200).trim()}`).join(
    "\n\n",
  ),
  nested: "- Parent **marked**\n  1. First child\n     - [ ] Nested task\n  2. Second child\n- Next parent",
  images: blocks(24, (index) => `AUDIT-I${index}\n\n${imageMarkdown}`).join("\n\n"),
  references: `Start uses [one][used-source].\n\n[used-source]: https://example.invalid/used "Audit title"\n${unusedDefinition}\n\nEnd`,
  footnotes: `Reference[^f]\n\nOther paragraph.\n\n${footnoteDefinition}`,
  wiki: "AUDIT-Wiki [[Audit target]] and [[Audit target|shown label]].",
  mixed: [
    "## Audit mixed",
    "Text with **bold** and *emphasis*.",
    "> Quoted line",
    "- [ ] Audit task\n  - Nested item",
    "---",
    imageMarkdown,
    table("Audit", 2, 2),
    "```text\nAudit code\n```",
  ].join("\n\n"),
} as const;

export const journalFixture = {
  date: "2026-07-16",
  personal: "AUDIT PRIVATE A",
  workspace: "AUDIT WORK B",
  delayedImage: "before OLD after",
  unknown: "EXISTING UNOPENED CLOUD BODY",
} as const;

export const regularFixture = { title: "Audit regular note", markdown: corpus.mixed } as const;
export const boardFixture = {
  title: "Audit board",
  cards: [
    { title: "Audit card A", markdown: corpus.mixed },
    { title: "Audit card B", markdown: corpus.nested },
  ],
} as const;
