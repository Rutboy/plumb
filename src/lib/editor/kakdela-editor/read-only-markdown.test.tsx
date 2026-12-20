import { getByRole } from "@testing-library/dom";
import { afterEach, beforeEach, expect, it } from "vitest";
import { setLanguage } from "@/i18n";
import {
  configureReliableImageBlockSchema,
  configureReliableImageClipboardSchema,
} from "@/lib/editor/milkdown-reliability";
import { attachmentUrl } from "@/platform";
import { KakDelaEditor } from "./editor";

const editors: KakDelaEditor[] = [];

beforeEach(() => setLanguage("ru"));
afterEach(async () => {
  await Promise.all(editors.splice(0).map((editor) => editor.destroy()));
  document.body.replaceChildren();
  setLanguage("en");
});

async function preview(markdown: string) {
  const root = document.body.appendChild(document.createElement("div"));
  const editor = new KakDelaEditor({
    root,
    viewOnly: true,
    initialValue: markdown,
    configure(ctx) {
      configureReliableImageClipboardSchema(ctx);
      configureReliableImageBlockSchema(ctx);
    },
    images: {
      enabled: true,
      async upload() {
        return null;
      },
      proxyDomURL: (url) => attachmentUrl(url, "image"),
    },
  });
  editors.push(editor);
  editor.setReadonly(true);
  await editor.create();
  return root;
}

// The original standalone renderer is for streamed chat. History uses this
// read-only editor, whose rendering and asset limitations can be checked here.
it("keeps read-only code and task semantics without creating script or remote image elements", async () => {
  const root = await preview(
    '```js\nconst safe = true;\n```\n\n- [x] Готово\n\n<script type="text/plain">Untrusted markup</script>\n\n![внешнее](https://tracker.invalid/pixel)',
  );
  expect(root.querySelector("pre")).toHaveTextContent("const safe = true;");
  expect(getByRole(root, "checkbox", { name: "Завершённая задача" })).toHaveAttribute("aria-disabled", "true");
  expect(root.querySelector('.ProseMirror[contenteditable="false"]')).not.toBeNull();
  expect(root.querySelector('script, img[src^="https:"]')).toBeNull();
});

it("renders standalone paragraph separators as two read-only blocks", async () => {
  const root = await preview("Первый абзац\n\nВторой абзац");
  const textBlocks = root.querySelectorAll(".ProseMirror > p");
  expect([...textBlocks].map((element) => element.textContent)).toEqual(["Первый абзац", "Второй абзац"]);
});
