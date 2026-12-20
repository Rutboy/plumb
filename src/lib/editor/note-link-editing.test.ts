import { editorViewCtx } from "@milkdown/kit/core";
import { TextSelection } from "@milkdown/kit/prose/state";
import { afterEach, expect, it } from "vitest";
import { parseDateKey } from "../date";
import { KakDelaEditor } from "./kakdela-editor";
import { createInternalNoteLinkSupport } from "./date-link-plugin";

const target = "/notes/04a90af5-bf47-4d2e-8b4d-fc1ca724c857";
const workspace = "f212bc62-7cd1-4d81-90c9-22a9d647c949";
let editor: KakDelaEditor | undefined;

afterEach(async () => {
  await editor?.destroy();
  document.body.replaceChildren();
});

async function setup(markdown: string) {
  const links = createInternalNoteLinkSupport({
    referenceDate: parseDateKey("2026-07-16"),
    workspace,
    autoDateLinks: { current: true },
    navigate: () => undefined,
    resolveRegularNoteTitle: async () => "Linked note",
  });
  editor = new KakDelaEditor({
    root: document.body.appendChild(document.createElement("div")),
    initialValue: markdown,
    extensions: [links.extension],
  });
  await editor.create();
  const view = editor.editor.action((ctx) => ctx.get(editorViewCtx));
  view.setProps({ handleScrollToSelection: () => true });
  const paste = (text: string, html = "") =>
    links.handlePaste(view, {
      clipboardData: { getData: (type: string) => (type === "text/html" ? html : text) },
    } as ClipboardEvent);
  return { editor, view, paste };
}

it("keeps pasted internal URLs literal in code blocks", async () => {
  const { view, paste } = await setup("```text\nBefore\n```");
  const before = view.state.doc;
  expect(paste(target)).toBe(false);
  expect(view.state.doc).toBe(before);
});

it("leaves the rich clipboard slice intact while enriching a plain URL", async () => {
  const { editor, view, paste } = await setup("Before");
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 7)));
  expect(paste("Встреча завтра.", "<strong>Встреча завтра.</strong>")).toBe(false);
  expect(paste(target, `<em>${target}</em>`)).toBe(false);
  expect(paste(target)).toBe(true);
  await expect.poll(() => editor.getMarkdown()).toContain(`[Linked note](${target})`);
});
