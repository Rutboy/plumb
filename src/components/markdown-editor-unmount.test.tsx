import { fireEvent, waitFor } from "@testing-library/dom";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { MarkdownEditor } from "@/components/markdown-editor";
import { KakDelaEditor } from "@/lib/editor/kakdela-editor";
import {
  configureReliableImageBlockSchema,
  configureReliableImageClipboardSchema,
  createReliableMarkdownListener,
} from "@/lib/editor/milkdown-reliability";

const mounted = new Set<() => void>();
async function renderEditor(initialValue: string, onChange = vi.fn(), onDirty = vi.fn()) {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const unmount = () => {
    act(() => root.unmount());
    container.remove();
    mounted.delete(unmount);
  };
  mounted.add(unmount);
  await act(async () =>
    root.render(
      <MarkdownEditor
        initialValue={initialValue}
        label="Notes"
        readOnly={false}
        onChange={onChange}
        create={(root, persistence) => ({
          instance: new KakDelaEditor({
            root,
            initialValue,
            images: { enabled: true, upload: async () => null },
            configure(ctx) {
              configureReliableImageBlockSchema(ctx);
              configureReliableImageClipboardSchema(ctx);
            },
            extensions: [createReliableMarkdownListener(persistence, () => ({ onChange, onDirty }))],
          }),
          dispose() {},
        })}
        onReady={() => {}}
        onError={() => {
          throw new Error("Editor failed to mount");
        }}
        onDestroy={() => {}}
      />,
    ),
  );
  return { container, unmount };
}

beforeAll(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  Object.defineProperty(Range.prototype, "getClientRects", {
    configurable: true,
    value: () => [new DOMRect(0, 0, 10, 18)],
  });
});
afterAll(() => vi.unstubAllGlobals());

afterEach(() => {
  for (const unmount of mounted) unmount();
  vi.restoreAllMocks();
});

describe("MarkdownEditor React teardown", () => {
  it("hands the last edit to local persistence before a hidden tab can be frozen", async () => {
    const onChange = vi.fn(),
      onDirty = vi.fn();
    const rendered = await renderEditor("Original", onChange, onDirty);
    let editor: HTMLElement | null = null;
    await waitFor(() => {
      editor = rendered.container.querySelector<HTMLElement>(".ProseMirror");
      expect(editor).not.toBeNull();
      expect(editor!.querySelector("p")).not.toBeNull();
    });
    onChange.mockClear();
    onDirty.mockClear();
    editor!.querySelector("p")!.textContent = "Last edit before backgrounding";
    fireEvent.input(editor!);
    await waitFor(() => expect(onDirty).toHaveBeenCalled());
    expect(onChange).not.toHaveBeenCalled();
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    expect(onChange).toHaveBeenCalledWith("Last edit before backgrounding\n");
    const emitted = onChange.mock.calls.length;
    document.dispatchEvent(new Event("visibilitychange"));
    expect(onChange).toHaveBeenCalledTimes(emitted);
  }, 20_000);

  it("preserves pending Markdown synchronously before a browser navigation can be canceled", async () => {
    const onChange = vi.fn(),
      onDirty = vi.fn();
    const rendered = await renderEditor("Original", onChange, onDirty);
    let editor: HTMLElement | null = null;
    await waitFor(() => {
      editor = rendered.container.querySelector<HTMLElement>(".ProseMirror");
      expect(editor).not.toBeNull();
      expect(editor!.querySelector("p")).not.toBeNull();
    });
    onChange.mockClear();
    onDirty.mockClear();
    editor!.querySelector("p")!.textContent = "Last edit before canceled navigation";
    fireEvent.input(editor!);
    await waitFor(() => expect(onDirty).toHaveBeenCalled());
    expect(onChange).not.toHaveBeenCalled();
    const unload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);
    expect(onChange).toHaveBeenCalledWith("Last edit before canceled navigation\n");
  }, 20_000);
  it("emits the pending document synchronously before React teardown returns", async () => {
    const onChange = vi.fn(),
      onDirty = vi.fn();
    const rendered = await renderEditor("Original", onChange, onDirty);
    let editor: HTMLElement | null = null;
    await waitFor(() => {
      editor = rendered.container.querySelector<HTMLElement>(".ProseMirror");
      expect(editor).not.toBeNull();
      expect(editor!.querySelector("p")).not.toBeNull();
    });
    onChange.mockClear();
    onDirty.mockClear();
    editor!.querySelector("p")!.textContent = "Last edit before navigation";
    fireEvent.input(editor!);
    await waitFor(() => expect(onDirty).toHaveBeenCalled());
    expect(onChange).not.toHaveBeenCalled();
    rendered.unmount();
    expect(onChange).toHaveBeenCalledWith("Last edit before navigation\n");
  }, 20_000);
  it("blocks unload for an unserialized caption draft and releases it after emission", async () => {
    const onChange = vi.fn();
    const rendered = await renderEditor('![Описание](https://example.test/photo.webp "Старая подпись")\n', onChange);

    let caption: HTMLInputElement | null = null;
    let editor: HTMLElement | null = null;
    await waitFor(() => {
      caption = rendered.container.querySelector<HTMLInputElement>("input.caption-input");
      editor = rendered.container.querySelector<HTMLElement>(".ProseMirror");
      expect(caption).not.toBeNull();
      expect(editor).not.toBeNull();
    });
    onChange.mockClear();

    caption!.focus();
    caption!.value = "Новая подпись";
    caption!.dispatchEvent(new Event("input", { bubbles: true }));

    const dirtyUnload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(dirtyUnload);
    expect(dirtyUnload.defaultPrevented).toBe(true);

    editor!.focus();
    await waitFor(() => {
      expect(onChange).toHaveBeenCalledWith(
        expect.stringContaining('![Новая подпись](https://example.test/photo.webp "Новая подпись")'),
      );
    });
    await waitFor(() => {
      const settledUnload = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(settledUnload);
      expect(settledUnload.defaultPrevented).toBe(false);
    });
  }, 20_000);

  it("commits an active ImageBlock caption before React removes its DOM", async () => {
    const onChange = vi.fn();
    const rendered = await renderEditor('![Описание](https://example.test/photo.webp "Старая подпись")\n', onChange);

    let caption: HTMLInputElement | null = null;
    await waitFor(() => {
      caption = rendered.container.querySelector<HTMLInputElement>("input.caption-input");
      expect(caption).not.toBeNull();
    });
    onChange.mockClear();

    caption!.focus();
    caption!.value = "Новая подпись";
    caption!.dispatchEvent(new Event("input", { bubbles: true }));
    rendered.unmount();

    await waitFor(() => {
      expect(onChange).toHaveBeenCalledWith(
        expect.stringContaining('![Новая подпись](https://example.test/photo.webp "Новая подпись")'),
      );
    });
  }, 20_000);
});
