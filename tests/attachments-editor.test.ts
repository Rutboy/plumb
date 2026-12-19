import { editorViewCtx } from "@milkdown/kit/core";
import { expect, it } from "vitest";
import { KakDelaEditor } from "../src/lib/editor/kakdela-editor";
import { prepareMarkdownForMilkdown } from "../src/lib/editor/markdown-compat";

it("renders an untitled Markdown image block through the local media adapter", async () => {
  const root = document.body.appendChild(document.createElement("div"));
  const href = "/api/images/04a90af5-bf47-4d2e-8b4d-fc1ca724c857";
  const initialValue = prepareMarkdownForMilkdown(
    "# Local smoke\n\n- [ ] Offline task\n\n#work\n\n![Smoke](" + href + ")",
  );
  const editor = new KakDelaEditor({
    root,
    initialValue,
    images: { enabled: true, upload: async () => null, proxyDomURL: async () => "asset://localhost/smoke.png" },
  });
  try {
    await editor.create();
    const doc = editor.editor.action((ctx) => ctx.get(editorViewCtx).state.doc);
    const block = doc.children.find((node) => node.type.name === "image-block");
    expect(block?.attrs).toMatchObject({ src: href, alt: "Smoke" });
    expect(editor.getMarkdown()).toContain("![Smoke](" + href + ")");
    await expect.poll(() => root.querySelector("img")?.getAttribute("src")).toBe("asset://localhost/smoke.png");
  } finally {
    await editor.destroy();
    root.remove();
  }
});
