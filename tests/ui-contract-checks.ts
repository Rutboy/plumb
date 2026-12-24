import { dirname, posix } from "node:path";
import postcss from "postcss";
import { type ESTree, parseSync, Visitor } from "rolldown/utils";

type Range = { start: number; end: number };
type Report = (rule: Rule, node: Range | number, detail: string) => void;
export type Rule = "native" | "size" | "spacing" | "color" | "icon";
type Value = ESTree.Node | undefined | null;
const primitivePath = "src/components/ui/";
const nativeExceptions = [
  [
    "src/components.tsx",
    "<dialog",
    "className={`modal ",
    "Wiki candidates use the browser top layer above editor widgets.",
  ],
  [
    "src/note-view.tsx",
    "<textarea",
    'className="regular-note-title-input"',
    "The legacy journal title owns its IME and header geometry.",
  ],
  [
    "src/note-header.tsx",
    "<button",
    'className="regular-note-back-link"',
    "The breadcrumb is part of the measured compact header.",
  ],
  [
    "src/journal-meetings.tsx",
    "<button",
    "journal-meeting-link",
    "The event action shares geometry with its noninteractive row.",
  ],
  [
    "src/components/folder-note-card-content.tsx",
    "<button",
    'className="kanban-card-note-open"',
    "The card shares its drag surface and document preview.",
  ],
] as const;

const controls =
  /^(Button|Input(?:Group(?:Button|Input)?)?|Combobox(?:Input|Item|Trigger)|Select(?:Trigger|Item)|Toggle(?:GroupItem)?|TabsTrigger|AlertDialog(?:Action|Cancel)|(?:DropdownMenu|ContextMenu|Menubar)(?:Item|CheckboxItem|RadioItem|SubTrigger)|MenubarTrigger|NavigationMenuTrigger|CommandItem|PaginationLink)$/;
const controlSlots =
  /\[data-slot\s*=\s*["']?(?:button|input|input-group(?:-control|-button)?|select-(?:trigger|item)|combobox-(?:input|item|trigger)|toggle(?:-group-item)?|tabs-trigger|alert-dialog-(?:action|cancel)|(?:dropdown-menu|context-menu|menubar)-(?:item|checkbox-item|radio-item|sub-trigger)|menubar-trigger|navigation-menu-trigger|command-item|pagination-link)["']?\]/;
const controlToken = /^--control(?:-compact|-touch)?-height$/;
const heightProperty = /^(?:height|min-height|max-height|block-size|min-block-size|max-block-size)$/;
const allowedHeight =
  /^(?:auto|none|fit-content|max-content|min-content|initial|inherit|revert(?:-layer)?|unset|0|var\(--control(?:-compact|-touch)?-height\))(?:\s*!important)?$/;
const heightUtility = /^(?:(?:min-|max-)?h|size)-(?:\d+(?:\.\d+)?(?:\/\d+)?|px|full|screen|[sld]v[wh]|\[.+\]|\(.+\))$/;
const conditionalHeight = /^\[(?:height|(?:min-|max-)?block-size|(?:min-|max-)height):(.+)\]$/;
const inlineTokenUtility = /\[(--control(?:-compact|-touch)?-height):[^\]]+\]/;
const nativeControlSelector = /^(?:button|input|select|textarea)(?![\w-])/;
const cssSpacing =
  /^margin(?:-(?:top|right|bottom|left|block|inline)(?:-(?:start|end))?)?$|^(?:gap|row-gap|column-gap)$/;
const utilitySpacing =
  /(?:^|[\s:"'`])!?-?(?:m[trblxyse]?|gap(?:-[xy])?|space-[xy])-((?:\[[^\]]+\])|(?:\d*\.)?\d+)(?=$|[\s!"'`])/g;
const arbitrarySpacing = /\[((?:margin(?:-[\w-]+)?|gap|row-gap|column-gap)):([^\]]+)\]/g;
const literalColor = /#[a-f\d]{3,8}\b|\b(?:rgb|hsl|oklch|oklab|lch|lab)a?\(/i;
const paletteUtility =
  /\b(?:bg|text|border|ring|fill|stroke|outline|decoration)-(?:red|blue|gray|zinc|slate|green|amber|emerald|orange|purple|rose|neutral|stone|sky|indigo|teal|violet|yellow|pink|cyan|fuchsia|lime)-\d+\b/;
const iconSizes = new Set([12, 16, 20, 24]);

const cssName = (name: string) => name.replace(/[A-Z]/g, (letter) => "-" + letter.toLowerCase());
const offGrid = (text: string) =>
  [...text.matchAll(/(?<![\w-])(-?(?:\d*\.)?\d+)(px|rem)\b/g)].some(
    ([, value, unit]) => (Number(value) * (unit === "rem" ? 16 : 1)) % 4 !== 0,
  );
const propertyName = (key: ESTree.Node) =>
  key.type === "Identifier" ? key.name : key.type === "Literal" && typeof key.value === "string" ? key.value : "";

// Split variants at top-level colons only. Arbitrary selectors and values can contain colons.
function utilityToken(token: string) {
  return (
    token
      .split(/:(?![^\[\]]*\])/)
      .at(-1)
      ?.replace(/^!|!$/g, "") ?? ""
  );
}
function heightOverride(token: string) {
  const utility = utilityToken(token);
  const property = utility.match(conditionalHeight);
  if (property) return !allowedHeight.test(property[1]);
  if (/(?:\[var\(|\()--control(?:-compact|-touch)?-height(?:\)\]|\))$/.test(utility)) return false;
  return heightUtility.test(utility);
}

type CssHeight = { file: string; selector: string; line: number; property: string; value: string };
export function inspectDesign(sources: Record<string, string>) {
  const result: Record<Rule, string[]> = { native: [], size: [], spacing: [], color: [], icon: [] };
  const heights = new Map<string, CssHeight[]>();
  const bindHeight = (className: string, detail: CssHeight) =>
    heights.set(className, [...(heights.get(className) ?? []), detail]);

  for (const [file, text] of Object.entries(sources)) {
    if (!file.endsWith(".css")) continue;
    postcss.parse(text, { from: file }).walkDecls((decl) => {
      const selector = decl.parent?.type === "rule" ? decl.parent.selector : "";
      const line = decl.source?.start?.line ?? 1;
      const label = `${file}:${line} | ${selector} | ${decl.prop}: ${decl.value}`;
      const isToken = file === "src/tokens.css";
      if (!isToken && controlToken.test(decl.prop)) result.size.push(label);
      if (heightProperty.test(decl.prop) && !allowedHeight.test(decl.value)) {
        for (const part of selector.split(",")) {
          // A class on an ancestor is not a class on the sized element.
          const subject =
            part
              .trim()
              .split(/\s+(?![^\[\]]*\])/)
              .at(-1) ?? "";
          if (controlSlots.test(subject) || nativeControlSelector.test(subject)) {
            result.size.push(label);
            continue;
          }
          for (const [, name] of subject.matchAll(/\.([\w-]+)/g)) {
            const cssPath = file.endsWith(".module.css") ? file + "#" : "";
            bindHeight(cssPath + name, { file, selector, line, property: decl.prop, value: decl.value });
          }
        }
      }
      const logoAlignment =
        file === "src/styles.css" &&
        selector === ".empty > .brand-mark" &&
        decl.prop === "margin" &&
        decl.value === "1px 0 15px";
      if (cssSpacing.test(decl.prop) && offGrid(decl.value) && !logoAlignment) result.spacing.push(label);
      const calendarPalette =
        file === "src/components/meetings/meetings.module.css" &&
        (selector === ".colors" || selector === ':global([data-journal-theme="dark"]) .colors') &&
        /^--calendar-(red|orange|amber|teal|cyan|indigo|violet|pink|brown)$/.test(decl.prop);
      if (!isToken && !calendarPalette && literalColor.test(decl.value)) result.color.push(label);
    });
  }

  for (const [file, text] of Object.entries(sources)) {
    if (!/\.tsx?$/.test(file)) continue;
    const parsed = parseSync(file, text);
    if (parsed.errors.length) throw new Error(`${file}: ${JSON.stringify(parsed.errors)}`);
    const report: Report = (rule, node, detail) =>
      result[rule].push(
        `${file}:${typeof node === "number" ? node : text.slice(0, node.start).split("\n").length} ${detail}`,
      );
    inspectModule(file, text, parsed.program, heights, report);
  }
  return result;
}

function inspectModule(
  file: string,
  text: string,
  program: ESTree.Program,
  heights: Map<string, CssHeight[]>,
  report: Report,
) {
  const bindings = new Map<string, ESTree.Expression>();
  const iconImports = new Set<string>();
  const controlImports = new Map<string, string>();
  const cssModules = new Map<string, string>();
  new Visitor({
    VariableDeclarator(node) {
      if (node.id.type === "Identifier" && node.init) bindings.set(node.id.name, node.init);
    },
    ImportDeclaration(node) {
      const source = node.source.value;
      for (const item of node.specifiers) {
        if (typeof source !== "string") continue;
        if (source === "lucide-react") iconImports.add(item.local.name);
        if (source.endsWith(".module.css")) {
          cssModules.set(
            item.local.name,
            source.startsWith("@/")
              ? "src/" + source.slice(2)
              : posix.join(dirname(file).replaceAll("\\", "/"), source),
          );
        }
        if (item.type === "ImportSpecifier" && /(?:^|\/)ui\//.test(source)) {
          controlImports.set(item.local.name, propertyName(item.imported));
        }
      }
    },
  }).visit(program);

  // Evaluate static class/style fragments, following local bindings and each conditional
  // branch. Calls are inspected only as class composition, without executing any code.
  function fragments(value: Value, visited = new Set<string>()): string[] {
    if (!value) return [];
    switch (value.type) {
      case "Literal":
        return typeof value.value === "string" || typeof value.value === "number" ? [String(value.value)] : [];
      case "JSXExpressionContainer":
        return value.expression.type === "JSXEmptyExpression" ? [] : fragments(value.expression, visited);
      case "Identifier":
        return visited.has(value.name) ? [] : fragments(bindings.get(value.name), new Set([...visited, value.name]));
      case "TSAsExpression":
      case "TSSatisfiesExpression":
      case "TSNonNullExpression":
        return fragments(value.expression, visited);
      case "TemplateLiteral": {
        const parts = value.quasis.map((part) => part.value.raw);
        return value.expressions.reduce<string[]>(
          (prefixes, expression, index) => {
            const options = fragments(expression, visited);
            return prefixes
              .flatMap((prefix) =>
                (options.length ? options : [" "]).map((option) => prefix + option + parts[index + 1]),
              )
              .slice(0, 32);
          },
          [parts[0]],
        );
      }
      case "ConditionalExpression":
        return [...fragments(value.consequent, visited), ...fragments(value.alternate, visited)];
      case "LogicalExpression":
        return [...fragments(value.left, visited), ...fragments(value.right, visited)];
      case "ArrayExpression":
        return value.elements.flatMap((item) =>
          fragments(item?.type === "SpreadElement" ? item.argument : item, visited),
        );
      case "ObjectExpression":
        return value.properties.flatMap((item) =>
          item.type === "SpreadElement" ? fragments(item.argument, visited) : [propertyName(item.key)],
        );
      case "CallExpression":
        return value.arguments.flatMap((item) =>
          fragments(item.type === "SpreadElement" ? item.argument : item, visited),
        );
      case "MemberExpression": {
        if (value.object.type !== "Identifier") return [];
        const classes = cssModules.get(value.object.name);
        const map = bindings.get(value.object.name);
        const keys = value.computed ? fragments(value.property, visited) : [propertyName(value.property)];
        if (classes) return keys.map((key) => classes + "#" + key);
        return map?.type === "ObjectExpression"
          ? map.properties.flatMap((item) =>
              item.type === "Property" && (!keys.length || keys.includes(propertyName(item.key)))
                ? fragments(
                    item.value,
                    new Set([...visited, value.object.type === "Identifier" ? value.object.name : ""]),
                  )
                : [],
            )
          : [];
      }
      default:
        return [];
    }
  }

  function styles(
    value: Value,
    visited = new Set<string>(),
  ): Array<ESTree.ObjectProperty | ESTree.ObjectMethodProperty> {
    if (value?.type === "JSXExpressionContainer" && value.expression.type !== "JSXEmptyExpression")
      return styles(value.expression, visited);
    if (value?.type === "Identifier" && !visited.has(value.name))
      return styles(bindings.get(value.name), new Set([...visited, value.name]));
    if (value?.type === "ConditionalExpression")
      return [...styles(value.consequent, visited), ...styles(value.alternate, visited)];
    if (value?.type === "LogicalExpression") return [...styles(value.left, visited), ...styles(value.right, visited)];
    if (value?.type === "TSAsExpression" || value?.type === "TSSatisfiesExpression")
      return styles(value.expression, visited);
    return value?.type === "ObjectExpression"
      ? value.properties.flatMap((item) =>
          item.type === "SpreadElement" ? styles(item.argument, visited) : item.method ? [] : [item],
        )
      : [];
  }

  function checkText(value: string, node: Range) {
    if (inlineTokenUtility.test(value)) report("size", node, value);
    for (const [utility, size] of value.matchAll(utilitySpacing)) {
      if (size.startsWith("[") ? offGrid(size) : !Number.isInteger(Number(size)))
        report("spacing", node, utility.trim());
    }
    for (const [utility, property, length] of value.matchAll(arbitrarySpacing)) {
      if (cssSpacing.test(property) && offGrid(length)) report("spacing", node, utility);
    }
    // Chart uses Recharts' emitted stroke values as selectors, then applies semantic colors.
    const declarations =
      file === "src/components/ui/chart.tsx" ? value.replace(/\[stroke=['"]#(?:ccc|fff)['"]\]/g, "") : value;
    if (literalColor.test(declarations) || paletteUtility.test(declarations)) report("color", node, value);
  }

  function attributeValues(node: ESTree.JSXOpeningElement, name: string): Value[] {
    for (const item of [...node.attributes].reverse()) {
      if (item.type === "JSXSpreadAttribute") {
        const values = styles(item.argument)
          .filter((property) => propertyName(property.key) === name)
          .map((property) => property.value);
        if (values.length) return values;
      } else if (item.name.type === "JSXIdentifier" && item.name.name === name) {
        return [item.value];
      }
    }
    return [];
  }

  new Visitor({
    JSXOpeningElement(node) {
      if (node.name.type !== "JSXIdentifier") return;
      const name = node.name.name;
      const fragment = text.slice(node.start, node.end);
      if (!file.startsWith(primitivePath) && /^(button|input|select|textarea|dialog)$/.test(name)) {
        const type = attributeValues(node, "type").flatMap((value) => fragments(value));
        const technicalInput =
          name === "input" && type.length && type.every((value) => /^(?:file|hidden)$/.test(value));
        const exception = nativeExceptions.some(
          ([path, tag, needle]) => file === path && tag === "<" + name && fragment.includes(needle),
        );
        if (!technicalInput && !exception) report("native", node, fragment);
      }

      const classes = attributeValues(node, "className").flatMap((value) =>
        fragments(value).flatMap((text) => text.split(/\s+/)),
      );
      const inline = attributeValues(node, "style").flatMap((value) => styles(value));
      for (const property of inline) {
        if (controlToken.test(propertyName(property.key)))
          report("size", property, text.slice(property.start, property.end));
      }
      if (!file.startsWith(primitivePath) && controls.test(controlImports.get(name) ?? name)) {
        const size = attributeValues(node, "size").flatMap((value) => fragments(value));
        for (const shorthand of size.filter((value) => /^(xs|sm|icon-xs|icon-sm)$/.test(value)))
          report("size", node, `${name} size=${shorthand}`);
        for (const token of classes) {
          if (heightOverride(token)) report("size", node, `${name} ${token}`);
          for (const detail of heights.get(token) ?? []) {
            report(
              "size",
              node,
              `${name} ${detail.file}:${detail.line} ${detail.selector} ${detail.property}: ${detail.value}`,
            );
          }
        }
        for (const property of inline) {
          const key = cssName(propertyName(property.key));
          if (heightProperty.test(key) && fragments(property.value).some((value) => !allowedHeight.test(value))) {
            report("size", property, `${name} ${text.slice(property.start, property.end)}`);
          }
        }
      }

      if (iconImports.has(name)) {
        const sizes = attributeValues(node, "size").flatMap((value) => fragments(value));
        for (const token of classes.map(utilityToken)) {
          const match = token.match(/^(?:size|h|w)-(?:\[([\d.]+)(px|rem)\]|([\d.]+))$/);
          if (match)
            sizes.push(String(match[1] ? Number(match[1]) * (match[2] === "rem" ? 16 : 1) : Number(match[3]) * 4));
        }
        for (const property of inline) {
          if (/^(width|height)$/.test(propertyName(property.key))) sizes.push(...fragments(property.value));
        }
        const invalid = sizes.some((value) => {
          const match = value.match(/^(\d+(?:\.\d+)?)(px|rem)?$/);
          return match && !iconSizes.has(Number(match[1]) * (match[2] === "rem" ? 16 : 1));
        });
        if (invalid) report("icon", node, fragment);
      }
    },
    Literal(node) {
      if (typeof node.value === "string") checkText(node.value, node);
    },
    TemplateElement(node) {
      checkText(node.value.raw, node);
    },
    Property(node) {
      if (!cssSpacing.test(cssName(propertyName(node.key)))) return;
      if (node.value.type === "Literal" && typeof node.value.value === "number" && node.value.value % 4 !== 0) {
        report("spacing", node, text.slice(node.start, node.end));
      } else if (fragments(node.value).some(offGrid)) report("spacing", node, text.slice(node.start, node.end));
    },
  }).visit(program);
}
