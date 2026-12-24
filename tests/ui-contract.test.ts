// @vitest-environment node
import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { inspectDesign, type Rule } from "./ui-contract-checks";

function sources(directory: string): Array<[string, string]> {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const file = directory + "/" + entry.name;
    // The inherited editor toolkit owns its own NodeViews, toolbar and geometry.
    // Product integrations, including note-view.tsx, remain in scope.
    if (file === "src/lib/editor/kakdela-editor") return [];
    if (entry.isDirectory()) return sources(file);
    return /\.(tsx?|css)$/.test(file) && !file.includes(".test.") ? [[file, readFileSync(file, "utf8")]] : [];
  });
}

describe("application design contracts", () => {
  const violations = inspectDesign(Object.fromEntries(sources("src")));
  it.each(Object.keys(violations) as Rule[])("passes the %s guard", (rule) => {
    expect(violations[rule]).toEqual([]);
  });

  it("keeps the approved responsive control sizes", () => {
    const tokens = readFileSync("src/tokens.css", "utf8");
    expect(tokens).toMatch(/--control-height:\s*40px;/);
    expect(tokens).toMatch(/--control-compact-height:\s*32px;/);
    expect(tokens).toMatch(/--control-touch-height:\s*44px;/);
    expect(tokens).toMatch(
      /@media \(max-width: 767px\), \(any-pointer: coarse\)\s*\{\s*:root\s*\{\s*--control-height: var\(--control-touch-height\);\s*--control-compact-height: var\(--control-touch-height\);/,
    );
  });
});

describe("design guard fixtures", () => {
  it.each([
    [
      "direct and responsive classes",
      '<Button className="md:h-[37px]! [height:39px]" />',
      ["md:h-[37px]!", "[height:39px]"],
    ],
    ["conditional class", '<Button className={enabled ? "h-auto" : "min-h-7"} />', ["min-h-7"]],
    [
      "static class map",
      'const classes = { compact: "max-h-8" }; const trigger = <SelectTrigger className={classes.compact} />;',
      ["max-h-8"],
    ],
    [
      "interpolated template",
      "const height = 6; const b = <Button className={`hover:size-${height}`} />;",
      ["hover:size-6"],
    ],
    ["grouped class object", '<Input className={cn("h-control", { "h-9": compact })} />', ["h-9"]],
    [
      "inline and spread styles",
      'const tiny = { blockSize: 13 }; const b = <Button style={{ ...tiny, height: "2em" }} />;',
      ["blockSize: 13", 'height: "2em"'],
    ],
    [
      "aliased import",
      'import { Button as Action } from "@/components/ui/button"; const b = <Action size="xs" />;',
      ["size=xs"],
    ],
    ["CSS variable utility", '<Input className="h-(--custom-size)" />', ["h-(--custom-size)"]],
    [
      "spread control props",
      'const props = { className: "h-8", style: { maxHeight: 34 } }; const field = <Input {...props} />;',
      ["h-8", "maxHeight: 34"],
    ],
  ])("detects control dimensions in %s", (_, code, expected) => {
    const findings = inspectDesign({ "src/example.tsx": code }).size.join("\n");
    for (const token of expected) expect(findings).toContain(token);
  });

  it("detects CSS module, global class, slot and token overrides", () => {
    const { size } = inspectDesign({
      "src/example.tsx":
        'import css from "./example.module.css"; const a = <Button className={cn("tiny", css.tight)} />;',
      "src/example.module.css": ".tight { min-height: calc(2rem + 1px) }",
      "src/local.css":
        ".tiny { block-size: 30px } [data-slot='input'] { height: 75% } .group { --control-height: 31px }",
    });
    expect(size).toHaveLength(4);
    expect(size.join("\n")).toMatch(/\.tight min-height: calc\(2rem \+ 1px\)/);
  });

  it("supports declared variants, theme variables and normal wrapping", () => {
    const report = inspectDesign({
      "src/example.tsx": `
        import styles from "./example.module.css";
        const variants = { wide: "w-full", wrap: "h-auto" };
        const sized = { height: "var(--control-height)" };
        const a = <Button size="compact" className={cn(styles.action, variants.wrap, variants.wide)} style={sized} />;
        const b = <Input density="compact" size={40} className="min-h-control-compact" />;
        const c = <SelectTrigger className="h-[var(--control-height)]" />;
      `,
      "src/example.module.css": ".action { min-height: var(--control-height) } .action > span { height: 18px }",
      "src/tokens.css": ":root { --control-height: 40px; --brand: #123abc; }",
    });
    expect(report.size).toEqual([]);
    expect(report.color).toEqual([]);
  });

  it("detects control token overrides on containers and descendant CSS rules", () => {
    const { size } = inspectDesign({
      "src/example.tsx":
        '<div style={{ "--control-height": "20px" }} className="[--control-touch-height:32px]"><Input /></div>',
      "src/example.css": ".form input { height: 24px }",
    });
    expect(size).toHaveLength(3);
    expect(size).toContain("src/example.css:1 | .form input | height: 24px");
  });

  it("recognizes native control exceptions by role and exact module", () => {
    const fragment = '<button className="kanban-card-note-open" />';
    const result = inspectDesign({
      "src/components/folder-note-card-content.tsx": fragment,
      "src/unrelated.tsx": `<div>${fragment}<input type="file" /><input type="hidden" /><select /><Button /></div>`,
      "src/components/ui/input.tsx": '<input type="text" />',
    });
    expect(result.native).toEqual([
      'src/unrelated.tsx:1 <button className="kanban-card-note-open" />',
      "src/unrelated.tsx:1 <select />",
    ]);
  });

  it("detects fixed spacing, raw colors and Lucide sizing in CSS and compositions", () => {
    const result = inspectDesign({
      "src/example.tsx": `
        import { ChevronDown as Chevron } from "lucide-react";
        const styles = { marginTop: 6, gap: 8 };
        const dim = "size-3.5";
        const valid = <Chevron size={20} className="w-5" />;
        const invalid = <Chevron className={dim} style={{width: 14}} />;
        const a = <div className="mt-1.5 gap-[6px] text-blue-900 bg-[#123abc]" style={styles} />;
        const b = <div className="gap-2 text-muted-foreground" />;
      `,
      "src/example.css":
        ".bad { row-gap: 6px; color: rgb(1 2 3); } .correct { gap: var(--space-2); color: var(--foreground); }",
    });
    expect(result.spacing).toHaveLength(4);
    expect(result.color).toHaveLength(2);
    expect(result.icon).toHaveLength(1);
    expect(result.icon[0]).toContain("className={dim}");
  });

  it("allows only the declared logo alignment and calendar palette", () => {
    const result = inspectDesign({
      "src/styles.css": ".empty > .brand-mark { margin: 1px 0 15px; } .other { margin: 1px 0 15px; }",
      "src/components/meetings/meetings.module.css": ".colors { --calendar-red: #ab1234; color: #ab1234; }",
    });
    expect(result.spacing).toHaveLength(1);
    expect(result.spacing[0]).toContain(".other");
    expect(result.color).toHaveLength(1);
    expect(result.color[0]).toContain("color: #ab1234");
  });
});
