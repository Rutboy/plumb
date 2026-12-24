// @vitest-environment node
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import postcss from "postcss";
import { type ESTree, parseSync, Visitor } from "rolldown/utils";
import { describe, expect, it } from "vitest";

function files(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const file = join(directory, entry.name).replaceAll("\\", "/");
    if (entry.isDirectory()) return files(file);
    return /\.(tsx?|css)$/.test(file) && !file.includes(".test.") ? [file] : [];
  });
}

// The inherited ProseMirror engine, NodeViews and theme have an independent geometry contract.
// Product integrations such as note-view.tsx and note-view.css are included below.
const sources = files("src").filter((file) => !file.startsWith("src/lib/editor/kakdela-editor/"));
const primitives = "src/components/ui/";
const css = sources.filter((file) => file.endsWith(".css"));
const modules = sources
  .filter((file) => /\.tsx?$/.test(file))
  .map((file) => {
    const text = readFileSync(file, "utf8");
    const parsed = parseSync(file, text);
    expect(parsed.errors, file).toEqual([]);
    return { file, text, program: parsed.program };
  });

function attr(node: ESTree.JSXOpeningElement, name: string) {
  return node.attributes.find(
    (item): item is ESTree.JSXAttribute =>
      item.type === "JSXAttribute" && item.name.type === "JSXIdentifier" && item.name.name === name,
  )?.value;
}

function sourceOf(text: string, node?: { start: number; end: number } | null) {
  return node ? text.slice(node.start, node.end) : "";
}

function lineAt(text: string, node: { start: number }) {
  return text.slice(0, node.start).split("\n").length;
}

const nativeExceptions = [
  [
    "src/components.tsx",
    "className={`modal ",
    "Wiki candidates use the browser top layer above the editor’s floating widgets.",
  ],
  [
    "src/note-view.tsx",
    'className="regular-note-title-input"',
    "The legacy journal title uses single-line IME-aware input and its measured header layout.",
  ],
  [
    "src/note-header.tsx",
    'className="regular-note-back-link"',
    "The breadcrumb is part of the measured compact header.",
  ],
  [
    "src/journal-meetings.tsx",
    "journal-meeting-link",
    "The event hit area shares grid geometry with its noninteractive counterpart.",
  ],
  [
    "src/components/folder-note-card-content.tsx",
    'className="kanban-card-note-open"',
    "Opening a card shares its drag surface and document preview.",
  ],
] as const;

const standardControls =
  /^(Button|Input|InputGroup|ComboboxInput|SelectTrigger|ToggleGroupItem|Toggle|TabsTrigger|AlertDialogAction|AlertDialogCancel|DropdownMenu(Item|CheckboxItem|RadioItem|SubTrigger)|ContextMenu(Item|CheckboxItem|RadioItem|SubTrigger)|CommandItem|ComboboxItem)$/;
const fixedControlSize =
  /(?:^|[\s:"'`])!?(?:h|min-h|max-h|size)-(?:[1-9]\d*(?:\.\d+)?|\[(?:-?\d*\.?\d+)(?:px|rem|em)\])!?(?=[\s"'`]|$)/g;
const cssSpacing =
  /^margin(?:-(?:top|right|bottom|left|block|inline)(?:-(?:start|end))?)?$|^(?:gap|row-gap|column-gap)$/;
const utilitySpacing =
  /(?:^|[\s:"'`])!?-?(?:m[trblxyse]?|gap(?:-[xy])?|space-[xy])-((?:\[[^\]]+\])|(?:\d*\.)?\d+)(?=$|[\s!"'`])/g;
const arbitrarySpacing = /\[((?:margin(?:-[\w-]+)?|gap|row-gap|column-gap)):([^\]]+)\]/g;
const hasOffGridLength = (text: string) =>
  [...text.matchAll(/(?<![\w-])(-?(?:\d*\.)?\d+)(px|rem)\b/g)].some(
    ([, number, unit]) => (Number(number) * (unit === "rem" ? 16 : 1)) % 4 !== 0,
  );

const literalColor = /#[a-f\d]{3,8}\b|\b(?:rgb|hsl|oklch|oklab|lch|lab)a?\(/i;
const paletteUtility =
  /\b(?:bg|text|border|ring|fill|stroke|outline|decoration)-(?:red|blue|gray|zinc|slate|green|amber|emerald|orange|purple|rose|neutral|stone|sky|indigo|teal|violet|yellow|pink|cyan|fuchsia|lime)-\d+\b/;
const iconScale = new Set([12, 16, 20, 24]);

describe("application design contracts", () => {
  it("uses shared UI primitives for native controls", () => {
    const violations: string[] = [];
    for (const { file, text, program } of modules) {
      if (file.startsWith(primitives)) continue;
      new Visitor({
        JSXOpeningElement(node) {
          if (node.name.type !== "JSXIdentifier" || !/^(button|input|select|textarea|dialog)$/.test(node.name.name))
            return;
          const type = sourceOf(text, attr(node, "type"));
          if (node.name.name === "input" && /^["'](?:file|hidden)["']$/.test(type)) return;
          const fragment = sourceOf(text, node);
          if (nativeExceptions.some(([path, needle]) => file === path && fragment.includes(needle))) return;
          violations.push(`${file}:${lineAt(text, node)} ${fragment.slice(0, 220)}`);
        },
      }).visit(program);
    }
    expect(violations).toEqual([]);
  });

  it("keeps standard control dimensions in primitives and root tokens", () => {
    const violations: string[] = [];
    for (const { file, text, program } of modules) {
      if (file.startsWith(primitives)) continue;
      new Visitor({
        JSXOpeningElement(node) {
          if (node.name.type !== "JSXIdentifier" || !standardControls.test(node.name.name)) return;
          const size = sourceOf(text, attr(node, "size"));
          const overrides = [...sourceOf(text, attr(node, "className")).matchAll(fixedControlSize)];
          if (/^["'](?:xs|sm|icon-xs|icon-sm)["']$/.test(size) || overrides.length) {
            violations.push(
              `${file}:${lineAt(text, node)} ${node.name.name} ${size} ${overrides.map(([value]) => value.trim()).join(" ")}`,
            );
          }
        },
      }).visit(program);
    }
    for (const file of css) {
      if (file === "src/tokens.css") continue;
      postcss.parse(readFileSync(file, "utf8")).walkDecls((declaration) => {
        const selector = declaration.parent?.type === "rule" ? declaration.parent.selector : "";
        const sizesPrimitive = /\[data-slot=["']?(?:button|input|select-trigger|combobox-input)["']?\]/.test(selector);
        const fixedHeight =
          /^(?:height|min-height|max-height)$/.test(declaration.prop) &&
          /^\d+(?:\.\d+)?(?:px|rem)$/.test(declaration.value);
        if (/^--control(?:-compact|-touch)?-height$/.test(declaration.prop) || (sizesPrimitive && fixedHeight)) {
          violations.push(`${file} ${selector} ${declaration.prop}: ${declaration.value}`);
        }
      });
    }
    expect(violations).toEqual([]);
    const tokens = readFileSync("src/tokens.css", "utf8");
    expect(tokens).toMatch(/--control-height:\s*40px;/);
    expect(tokens).toMatch(/--control-compact-height:\s*32px;/);
    expect(tokens).toMatch(/--control-touch-height:\s*44px;/);
    expect(tokens).toMatch(
      /@media \(max-width: 767px\), \(any-pointer: coarse\)\s*\{\s*:root\s*\{\s*--control-height: var\(--control-touch-height\);\s*--control-compact-height: var\(--control-touch-height\);/,
    );
  });

  it("keeps interface spacing on the 4 px grid", () => {
    const violations: string[] = [];
    for (const file of css) {
      postcss.parse(readFileSync(file, "utf8")).walkDecls((declaration) => {
        if (!cssSpacing.test(declaration.prop) || !hasOffGridLength(declaration.value)) return;
        const selector = declaration.parent?.type === "rule" ? declaration.parent.selector : "";
        // The logo crop is optically centered while its combined vertical margin stays 16 px.
        if (
          file === "src/styles.css" &&
          selector === ".empty > .brand-mark" &&
          declaration.prop === "margin" &&
          declaration.value === "1px 0 15px"
        )
          return;
        violations.push(`${file} | ${selector} | ${declaration.prop}: ${declaration.value}`);
      });
    }
    for (const { file, text, program } of modules) {
      function checkUtilities(textValue: string, node: { start: number }) {
        for (const [utility, value] of textValue.matchAll(utilitySpacing)) {
          if (value.startsWith("[") ? hasOffGridLength(value) : !Number.isInteger(Number(value))) {
            violations.push(`${file}:${lineAt(text, node)} | ${utility.trim()}`);
          }
        }
        for (const [utility, property, value] of textValue.matchAll(arbitrarySpacing)) {
          if (cssSpacing.test(property) && hasOffGridLength(value))
            violations.push(`${file}:${lineAt(text, node)} | ${utility}`);
        }
      }
      new Visitor({
        Literal(node) {
          if (typeof node.value === "string") checkUtilities(node.value, node);
        },
        TemplateElement(node) {
          checkUtilities(node.value.raw, node);
        },
        Property(node) {
          if (node.key.type !== "Identifier" || node.value.type !== "Literal") return;
          const property = node.key.name.replace(/[A-Z]/g, (letter) => "-" + letter.toLowerCase());
          if (!cssSpacing.test(property)) return;
          const value = node.value.value;
          if (typeof value === "number" ? value % 4 !== 0 : typeof value === "string" && hasOffGridLength(value)) {
            violations.push(`${file}:${lineAt(text, node)} | ${sourceOf(text, node)}`);
          }
        },
      }).visit(program);
    }
    expect(violations).toEqual([]);
  });

  it("uses semantic colors across application CSS and JSX", () => {
    const violations: string[] = [];
    for (const file of css) {
      if (file === "src/tokens.css") continue;
      postcss.parse(readFileSync(file, "utf8")).walkDecls((declaration) => {
        const selector = declaration.parent?.type === "rule" ? declaration.parent.selector : "";
        // User-selected calendar identities have their own fixed light/dark palette.
        if (
          file === "src/components/meetings/meetings.module.css" &&
          (selector === ".colors" || selector === ':global([data-journal-theme="dark"]) .colors') &&
          /^--calendar-(red|orange|amber|teal|cyan|indigo|violet|pink|brown)$/.test(declaration.prop)
        )
          return;
        if (literalColor.test(declaration.value))
          violations.push(`${file} | ${declaration.prop}: ${declaration.value}`);
      });
    }
    for (const { file, text, program } of modules) {
      function checkColors(value: string, node: { start: number }) {
        if (literalColor.test(value) || paletteUtility.test(value))
          violations.push(`${file}:${lineAt(text, node)} | ${value}`);
      }
      new Visitor({
        Literal(node) {
          if (typeof node.value === "string") checkColors(node.value, node);
        },
        TemplateElement(node) {
          checkColors(node.value.raw, node);
        },
      }).visit(program);
    }
    expect(violations).toEqual([]);
  });

  it("uses the Lucide size scale for fixed interface icons", () => {
    const violations: string[] = [];
    for (const { file, text, program } of modules) {
      const icons = new Set(
        program.body.flatMap((item) =>
          item.type === "ImportDeclaration" && item.source.value === "lucide-react"
            ? item.specifiers.map((specifier) => specifier.local.name)
            : [],
        ),
      );
      new Visitor({
        JSXOpeningElement(node) {
          if (node.name.type !== "JSXIdentifier" || !icons.has(node.name.name)) return;
          const size = sourceOf(text, attr(node, "size")).replace(/[{}"']/g, "");
          const utilities = [
            ...sourceOf(text, attr(node, "className")).matchAll(
              /(?:^|[\s:"'`])(?:size|h|w)-(?:\[([\d.]+)(px|rem)\]|([\d.]+))(?=$|[\s"'`])/g,
            ),
          ];
          const values = utilities.map(([, number, unit, step]) =>
            number ? Number(number) * (unit === "rem" ? 16 : 1) : Number(step) * 4,
          );
          if (/^\d+(?:\.\d+)?$/.test(size)) values.push(Number(size));
          if (values.some((pixels) => !iconScale.has(pixels)))
            violations.push(`${file}:${lineAt(text, node)} | ${sourceOf(text, node)}`);
        },
      }).visit(program);
    }
    expect(violations).toEqual([]);
  });
});
