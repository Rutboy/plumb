import { editorViewCtx } from "@milkdown/kit/core";
import { DecorationSet, type NodeView } from "@milkdown/kit/prose/view";
import { fireEvent } from "@testing-library/dom";
import { afterEach, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { ImageInput } from "./components";
import { KakDelaEditorBuilder } from "../../core";
import { imageBlock } from "./index";

const editors: KakDelaEditorBuilder[] = [];
const nodeViews: NodeView[] = [];

afterEach(async () => {
  vi.unstubAllGlobals();
  nodeViews.splice(0).forEach((nodeView) => nodeView.destroy?.());
  await Promise.all(editors.splice(0).map((editor) => editor.destroy()));
  document.body.replaceChildren();
});

it("allows choosing the same image again after a rejected upload", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  let attempts = 0,
    attached = "";
  try {
    await act(async () =>
      root.render(
        createElement(ImageInput, {
          readonly: false,
          src: "",
          setLink: (value) => {
            attached = value;
          },
          imageIcon: "",
          uploadButton: "Загрузить",
          confirmButton: "Подтвердить",
          uploadPlaceholderText: "Ссылка",
          onUpload: async () => (++attempts === 1 ? "" : "/api/images/retried"),
        }),
      ),
    );
    const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;
    const file = new File(["image"], "same.png", { type: "image/png" });
    let selection = "";
    Object.defineProperty(input, "value", {
      get: () => selection,
      set: (value: string) => {
        selection = value;
      },
    });
    // A native picker emits change for the same file only when its input was cleared.
    const chooseFile = async () => {
      if (selection === file.name) return;
      selection = file.name;
      await act(async () => fireEvent.change(input, { target: { files: [file] } }));
    };
    await chooseFile();
    expect(attached).toBe("");
    expect(input.value).toBe("");
    await chooseFile();
    expect(attached).toBe("/api/images/retried");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it.each(["image-block", "image"])(
  "%s isolates picker presses without cancelling native events or blocking drop",
  async (nodeName) => {
    const root = document.body.appendChild(document.createElement("div"));
    const editor = new KakDelaEditorBuilder({ root });
    editors.push(editor);
    editor.addFeature(imageBlock);
    await editor.create();
    const view = editor.editor.action((ctx) => ctx.get(editorViewCtx));
    const createView = view.someProp("nodeViews", (views) => views[nodeName]);
    if (!createView) throw new Error(`Missing ${nodeName} view`);
    const makeView = (attrs = {}) => {
      const nodeView = createView(
        view.state.schema.nodes[nodeName].create(attrs),
        view,
        () => undefined,
        [],
        DecorationSet.empty,
      );
      nodeViews.push(nodeView);
      root.appendChild(nodeView.dom);
      return nodeView;
    };
    const picker = makeView();
    for (const selector of [".uploader", ".uploader .milkdown-icon", ".text", ".image-edit"]) {
      const target = (picker.dom as HTMLElement).querySelector(selector)!;
      expect(target).not.toBeNull();
      for (const type of ["pointerdown", "mousedown", "touchstart", "touchend", "touchmove", "drop", "dragstart"]) {
        const event = new Event(type, { bubbles: true, cancelable: true });
        target.dispatchEvent(event);
        expect(picker.stopEvent?.(event)).toBe(!["touchmove", "drop", "dragstart"].includes(type));
        expect(event.defaultPrevented).toBe(false);
      }
    }
    const input = (picker.dom as HTMLElement).querySelector(".link-input-area")!;
    const key = new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true });
    input.dispatchEvent(key);
    expect(picker.stopEvent?.(key)).toBe(true);
    expect(key.defaultPrevented).toBe(false);

    const loaded = makeView({ src: "/photo.png", caption: "Editable caption" });
    const imagePress = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    (loaded.dom as HTMLElement).querySelector("img")!.dispatchEvent(imagePress);
    expect(loaded.stopEvent?.(imagePress)).toBe(false);
    if (nodeName === "image-block") {
      const captionKey = new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true });
      (loaded.dom as HTMLElement).querySelector(".caption-input")!.dispatchEvent(captionKey);
      expect(loaded.stopEvent?.(captionKey)).toBe(true);
      expect(captionKey.defaultPrevented).toBe(false);
    }
  },
);
