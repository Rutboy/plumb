import { Autosave } from "@/autosave";
import { createMarkdownPersistenceController, createReliableMarkdownListener } from "@/lib/editor/milkdown-reliability";
import { occurrences } from "../../connections/plugin";
import { tasksIn } from "../list-item/tasks";
import { setLanguage } from "@/i18n";
setLanguage("ru");
import { fireEvent } from "@testing-library/dom";
import { aiComposerKey } from "./composer-state";
import { getKakDelaFeatures } from "../../core/slice";
import { KakDelaFeature } from "../index";
import { getAIComposerAPI } from "./composer";
import { commandsCtx, editorViewCtx, serializerCtx } from "@milkdown/kit/core";
import { acceptDiffChunkCmd, rejectDiffChunkCmd, clearDiffReviewCmd, diffPluginKey } from "@milkdown/kit/plugin/diff";
import { streamingPluginKey } from "@milkdown/kit/plugin/streaming";
import { TextSelection } from "@milkdown/kit/prose/state";
import { undo, redo } from "@milkdown/kit/prose/history";
import { waitFor } from "@testing-library/dom";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { KakDelaEditor } from "@/lib/editor/kakdela-editor";
import { acceptAIResultCmd, abortAICmd, aiSessionCtx, runAICmd } from "./commands";
import type { AIPromptContext, EditorAIProvider } from "./types";

const editors: KakDelaEditor[] = [];
const roots: HTMLElement[] = [];

it("publishes the real composer lifecycle and releases the host after context teardown", async () => {
  const root = document.createElement("div");
  root.className = "kakdela-editor";
  document.body.append(root);
  roots.push(root);
  const changed = vi.fn();
  const instance = new KakDelaEditor({
    root,
    initialValue: "Текст",
    ai: {
      provider: async function* () {
        yield "Результат";
      },
      onComposerChange: changed,
    },
  });
  editors.push(instance);
  await instance.create();
  instance.editor.action((ctx) => getAIComposerAPI(ctx).show());
  expect(changed).toHaveBeenCalledWith(
    root.ownerDocument.querySelector(".kakdela-ai-surface"),
    expect.objectContaining({ scope: "document" }),
  );
  await instance.destroy();
  editors.splice(editors.indexOf(instance), 1);
  expect(changed).toHaveBeenLastCalledWith(null);
});
const nativeSetTimeout = globalThis.setTimeout;
const nativeClearTimeout = globalThis.clearTimeout;
const pendingTimeouts = new Set<ReturnType<typeof setTimeout>>();
let timeoutSpy: { mockRestore(): void };

function clearFixtureTimeouts() {
  for (const timeout of pendingTimeouts) nativeClearTimeout(timeout);
  pendingTimeouts.clear();
}

beforeAll(() => {
  // Milkdown 7.22.1 leaves a native 3s timeout even after a ready timer resolves.
  // Own those handles so they cannot call removed DOM globals after JSDOM closes.
  timeoutSpy = vi.spyOn(globalThis, "setTimeout").mockImplementation(((...args: Parameters<typeof setTimeout>) => {
    const handle = nativeSetTimeout(...args);
    pendingTimeouts.add(handle);
    return handle;
  }) as typeof setTimeout);
  vi.stubGlobal("scrollBy", vi.fn());
  vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) =>
    window.setTimeout(() => fn(performance.now()), 10),
  );
  vi.stubGlobal("cancelAnimationFrame", (id: number) => window.clearTimeout(id));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  if (!(Range.prototype as Range & { getClientRects?: () => DOMRect[] }).getClientRects) {
    Object.defineProperty(Range.prototype, "getClientRects", {
      configurable: true,
      value: () => [new DOMRect(0, 0, 10, 18)],
    });
  }
});

afterAll(() => {
  clearFixtureTimeouts();
  timeoutSpy.mockRestore();
  vi.unstubAllGlobals();
});

afterEach(async () => {
  try {
    await Promise.all(editors.splice(0).map((editor) => editor.destroy()));
  } finally {
    roots.splice(0).forEach((root) => root.remove());
    clearFixtureTimeouts();
    vi.useRealTimers();
  }
});

async function createEditor(
  provider?: EditorAIProvider,
  onError = vi.fn(),
  experience: "desktop" | "mobile" = "desktop",
  scrollPadding?: string,
  initialValue = "Секретное начало. Выбранный текст. Секретный конец.",
) {
  const root = document.createElement("div");
  root.className = "kakdela-editor";
  if (scrollPadding !== undefined) {
    root.dataset.editorScrollContainer = "true";
    root.style.scrollPaddingBottom = scrollPadding;
  }
  document.body.append(root);
  roots.push(root);
  const editor = new KakDelaEditor({
    root,
    initialValue,
    experience,
    tasks: { getBindings: () => [{ ordinal: 0, id: "scheduled-task" }] },
    ai: provider ? { provider, onError } : undefined,
  });
  editors.push(editor);
  await editor.create();
  return { editor, onError, root };
}

function selectText(editor: KakDelaEditor, text: string) {
  editor.editor.action((ctx) => {
    const view = ctx.get(editorViewCtx);
    let from = -1;
    view.state.doc.descendants((node, position) => {
      if (from >= 0 || !node.isText || !node.text) return;
      const offset = node.text.indexOf(text);
      if (offset >= 0) from = position + offset;
    });
    if (from < 0) throw new Error(`Text not found: ${text}`);
    // Match user selection in a focused editor. TooltipProvider's leading
    // throttle can check hasFocus() synchronously during dispatch; focusing
    // afterwards only worked when its initialization throttle was still pending.
    view.focus();
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, from, from + text.length)));
  });
}

function markdown(editor: KakDelaEditor): string {
  return editor.editor.action((ctx) => ctx.get(serializerCtx)(ctx.get(editorViewCtx).state.doc));
}

function run(editor: KakDelaEditor, instruction = "Улучши текст"): boolean {
  return editor.editor.action((ctx) => ctx.get(commandsCtx).call(runAICmd.key, { instruction, label: "Улучшаю" }));
}

function activeDiff(editor: KakDelaEditor): boolean {
  return editor.editor.action((ctx) => Boolean(diffPluginKey.getState(ctx.get(editorViewCtx).state)?.active));
}

it("does not pass a touch rejection through to an underlying control and releases its document guard", async () => {
  const { editor } = await createEditor(
    async function* () {
      yield "Исправленный текст";
    },
    vi.fn(),
    "mobile",
  );
  selectText(editor, "Выбранный текст");
  run(editor);
  await waitFor(() => expect(activeDiff(editor)).toBe(true));
  const underlay = document.createElement("button");
  const activate = vi.fn();
  underlay.addEventListener("click", activate);
  document.body.append(underlay);
  try {
    const reject = document.querySelector<HTMLButtonElement>(".milkdown-ai-diff-actions-btn-reject")!;
    for (const type of ["pointerdown", "pointerup"])
      reject.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          cancelable: true,
          pointerType: "touch",
          pointerId: 7,
          isPrimary: true,
          button: 0,
          clientX: 20,
          clientY: 20,
        }),
      );
    expect(activeDiff(editor)).toBe(false);
    underlay.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
    expect(activate).not.toHaveBeenCalled();
    underlay.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse" }));
    underlay.click();
    expect(activate).toHaveBeenCalledTimes(1);
    selectText(editor, "Выбранный текст");
    run(editor);
    await waitFor(() => expect(activeDiff(editor)).toBe(true));
    for (const type of ["pointerdown", "pointerup"])
      reject.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          cancelable: true,
          pointerType: "touch",
          pointerId: 8,
          isPrimary: true,
          button: 0,
          clientX: 20,
          clientY: 20,
        }),
      );
    expect(activeDiff(editor)).toBe(false);
    await editor.destroy();
    editors.splice(editors.indexOf(editor), 1);
    underlay.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
    expect(activate).toHaveBeenCalledTimes(2);
  } finally {
    underlay.remove();
  }
});

describe("native KakDela Editor AI", () => {
  it("keeps a readonly editor from executing an AI command even when the feature is mounted", async () => {
    const provider = vi.fn(async function* () {
      yield "Недопустимое изменение";
    });
    const { editor } = await createEditor(provider);
    const original = markdown(editor);
    editor.setReadonly(true);
    const executed = editor.editor.action((ctx) =>
      ctx.get(commandsCtx).call(runAICmd.key, { instruction: "Измени заметку" }),
    );
    expect(executed).toBe(false);
    expect(provider).not.toHaveBeenCalled();
    expect(markdown(editor)).toBe(original);
  });
  it("retains a refused instruction for an explicit retry without changing Markdown or selection", async () => {
    const contexts: AIPromptContext[] = [];
    const { editor, onError } = await createEditor(async function* (context) {
      contexts.push(context);
      throw new Error("Недостаточно средств у ИИ-провайдера");
    });
    selectText(editor, "Выбранный текст");
    const original = markdown(editor);
    editor.editor.action((ctx) => getAIComposerAPI(ctx).show());
    const input = document.querySelector<HTMLTextAreaElement>("textarea")!;
    fireEvent.change(input, { target: { value: "Сохрани мою инструкцию" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(onError).toHaveBeenCalledOnce());
    expect(markdown(editor)).toBe(original);
    editor.editor.action((ctx) => getAIComposerAPI(ctx).show());
    const retry = document.querySelector<HTMLTextAreaElement>("textarea")!;
    expect(retry).toHaveValue("Сохрани мою инструкцию");
    fireEvent.keyDown(retry, { key: "Enter" });
    await waitFor(() => expect(contexts).toHaveLength(2));
    expect(contexts[1]).toEqual(contexts[0]);
    expect(markdown(editor)).toBe(original);
  });
  it.each(["desktop", "mobile"] as const)(
    "%s: continues in an empty paragraph between blocks, accepts and undoes the insertion",
    async (experience) => {
      const contexts: AIPromptContext[] = [];
      const { editor } = await createEditor(
        async function* (context) {
          contexts.push(context);
          yield "Первый новый абзац.\n\n";
          yield "## Вывод\n\n- Один\n- **Два**\n\n> Цитата";
        },
        vi.fn(),
        experience,
        undefined,
        "До **курсора**.\n\nПосле курсора.",
      );
      const view = editor.editor.action((ctx) => ctx.get(editorViewCtx));
      const boundary = view.state.doc.firstChild!.nodeSize;
      const transaction = view.state.tr.insert(boundary, view.state.schema.nodes.paragraph!.create());
      view.dispatch(
        transaction.setSelection(TextSelection.create(transaction.doc, boundary + 1)).setMeta("addToHistory", false),
      );
      const original = view.state.doc;
      editor.editor.action((ctx) => getAIComposerAPI(ctx).show());
      expect(document.querySelector("textarea")).toHaveAttribute("placeholder", "Что написать здесь?");
      expect(document.querySelector(".kakdela-ai-scope-label")).toHaveTextContent("Написать здесь");
      expect(document.querySelector(".kakdela-ai-scope-document")).toBeNull();
      expect(document.querySelector(".kakdela-ai-scope-cursor")).not.toBeNull();
      Array.from(document.querySelectorAll<HTMLButtonElement>(".kakdela-ai-command"))
        .find((button) => button.textContent === "Продолжить мысль")!
        .click();
      await waitFor(() => expect(activeDiff(editor)).toBe(true));
      expect(editor.editor.action((ctx) => ctx.get(aiSessionCtx.key).lastKind)).toBe("continuation");
      expect(contexts[0]!.text).toMatch(/До \*\*курсора\*\*\.[\s\S]*KAKDELACURSOR0[\s\S]*После курсора\./);
      expect(view.state.doc.eq(original)).toBe(true);
      editor.editor.action((ctx) => ctx.get(commandsCtx).call(acceptAIResultCmd.key));
      expect(markdown(editor)).toBe(
        "До **курсора**.\n\nПервый новый абзац.\n\n## Вывод\n\n* Один\n* **Два**\n\n> Цитата\n\nПосле курсора.\n",
      );
      const accepted = view.state.doc;
      expect(accepted.firstChild!.eq(original.firstChild!)).toBe(true);
      expect(accepted.lastChild!.eq(original.lastChild!)).toBe(true);
      expect(undo(view.state, view.dispatch)).toBe(true);
      expect(view.state.doc.eq(original)).toBe(true);
      expect(redo(view.state, view.dispatch)).toBe(true);
      expect(view.state.doc.eq(accepted)).toBe(true);
    },
  );

  it.each(["start", "middle", "end"])(
    "custom continuation inserts at %s without replacing existing content",
    async (position) => {
      const { editor } = await createEditor(async function* () {
        yield "Новый текст";
      });
      const view = editor.editor.action((ctx) => ctx.get(editorViewCtx));
      const cursor = position === "start" ? 1 : position === "middle" ? 10 : view.state.doc.content.size - 1;
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, cursor)));
      const original = view.state.doc;
      editor.editor.action((ctx) => getAIComposerAPI(ctx).show());
      fireEvent.click(document.querySelector(".kakdela-ai-mode")!);
      await waitFor(() => expect(document.querySelector(".kakdela-ai-mode-menu")).not.toBeNull());
      fireEvent.click(document.querySelector(".kakdela-ai-mode-menu button:last-child")!);
      const input = document.querySelector<HTMLTextAreaElement>("textarea")!;
      fireEvent.change(input, { target: { value: "Предложи решение" } });
      fireEvent.keyDown(input, { key: "Enter" });
      await waitFor(() => expect(activeDiff(editor)).toBe(true));
      expect(editor.editor.action((ctx) => ctx.get(aiSessionCtx.key).lastKind)).toBe("continuation");
      editor.editor.action((ctx) => ctx.get(commandsCtx).call(acceptAIResultCmd.key));
      const before = original.textBetween(0, cursor);
      const after = original.textBetween(cursor, original.content.size);
      expect(view.state.doc.textContent).toBe(`${before}Новый текст${after}`);
    },
  );

  it.each(["abort", "reject", "retry"])(
    "continuation %s preserves the source and insertion identity",
    async (action) => {
      let attempt = 0;
      const contexts: AIPromptContext[] = [];
      const { editor } = await createEditor(async function* (context, signal) {
        contexts.push(context);
        attempt += 1;
        const cancelled = new Promise<void>((resolve) =>
          signal.addEventListener("abort", () => resolve(), { once: true }),
        );
        yield attempt === 1 ? "Первый результат" : "Второй результат";
        if (action === "abort") await cancelled;
      });
      const view = editor.editor.action((ctx) => ctx.get(editorViewCtx));
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 10)));
      const original = view.state.doc;
      editor.editor.action((ctx) =>
        ctx.get(commandsCtx).call(runAICmd.key, { instruction: "Продолжи", kind: "continuation" }),
      );
      if (action === "abort") {
        await waitFor(() =>
          expect(document.querySelector(".kakdela-ai-preview")).toHaveTextContent("Первый результат"),
        );
        expect(view.state.doc.eq(original)).toBe(true);
        editor.editor.action((ctx) => ctx.get(commandsCtx).call(abortAICmd.key));
      } else {
        await waitFor(() => expect(activeDiff(editor)).toBe(true));
        if (action === "retry") {
          document.querySelector<HTMLButtonElement>(".milkdown-ai-diff-actions-btn-retry")!.click();
          await waitFor(() => expect(attempt).toBe(2));
          await waitFor(() => expect(activeDiff(editor)).toBe(true));
          expect(contexts[1]).toEqual(contexts[0]);
          expect(editor.editor.action((ctx) => ctx.get(aiSessionCtx.key).lastFrom)).toBe(10);
        }
        editor.editor.action((ctx) => ctx.get(commandsCtx).call(clearDiffReviewCmd.key));
      }
      expect(view.state.doc.eq(original)).toBe(true);
      expect(activeDiff(editor)).toBe(false);
    },
  );

  it.each(["mobile", "desktop"] as const)(
    "%s: only a visible AI panel constrains native caret reveal",
    async (experience) => {
      const { editor, root } = await createEditor(
        async function* () {
          yield "Готово";
        },
        vi.fn(),
        experience,
        "11px",
      );
      const space = root.querySelector<HTMLElement>(".kakdela-ai-scroll-space")!;
      const surface = document.querySelector<HTMLElement>(".kakdela-ai-surface")!;
      await waitFor(() => expect(space.style.height).toBe("240px"));
      expect(space.hidden).toBe(experience === "desktop");
      expect(root.style.scrollPaddingBottom).toBe("11px");

      const bounds = vi.spyOn(surface, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 300, 320));
      editor.editor.action((ctx) => getAIComposerAPI(ctx).show());
      const clearance = experience === "mobile" ? 64 : 24;
      await waitFor(() => expect(root.style.scrollPaddingBottom).toBe(`${320 + 12 + clearance}px`));
      expect(space.hidden).toBe(false);
      const reserved = space.style.height;

      bounds.mockReturnValue(new DOMRect(0, 0, 300, 100));
      editor.editor.action((ctx) => {
        const view = ctx.get(editorViewCtx);
        view.dispatch(view.state.tr.setMeta("panel-resized", true));
      });
      await waitFor(() => expect(root.style.scrollPaddingBottom).toBe(`${100 + 12 + clearance}px`));
      expect(space.style.height).toBe(reserved);

      editor.editor.action((ctx) => getAIComposerAPI(ctx).hide());
      // Restored synchronously, including the focus handoff before the next RAF.
      expect(root.style.scrollPaddingBottom).toBe("11px");
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      expect(root.style.scrollPaddingBottom).toBe("11px");
      expect(space.style.height).toBe(reserved);

      expect(space.hidden).toBe(experience === "desktop");
      editor.editor.action((ctx) => getAIComposerAPI(ctx).show());
      expect(space.hidden).toBe(false);
      editor.setReadonly(true);
      expect(space.hidden).toBe(experience === "desktop");
    },
  );

  it("does not render any AI control when the capability is absent", async () => {
    await createEditor();
    expect(document.querySelector('[data-toolbar-item="ai"]')).toBeNull();
    expect(document.querySelector(".kakdela-ai-surface")).toBeNull();
    expect(document.querySelector(".kakdela-ai-floating-trigger")).toBeNull();
  });

  it("renders the AI affordance and the documented action palette when enabled", async () => {
    const { editor } = await createEditor(async function* () {
      yield "Готово";
    });
    expect(document.querySelector('[data-toolbar-item="ai"]')).not.toBeNull();
    expect(document.querySelector(".kakdela-ai-floating-trigger")).not.toBeNull();
    selectText(editor, "Выбранный текст");
    const button = document.querySelector<HTMLButtonElement>('[data-toolbar-item="ai"]')!;
    button.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true }));
    await waitFor(() => expect(document.querySelector(".kakdela-ai-surface")?.getAttribute("data-show")).toBe("true"));
    expect(document.querySelector(".kakdela-ai-commands")).toHaveTextContent("Улучшить текст");
    expect(document.querySelector(".kakdela-ai-commands")).toHaveTextContent("Исправить ошибки");
    fireEvent.click(document.querySelector('[aria-label="Ещё действия ИИ"]')!);
    await waitFor(() => expect(document.querySelector(".kakdela-ai-submenu")).not.toBeNull());
    expect(document.querySelector(".kakdela-ai-submenu")).toHaveTextContent("Сделать короче");
    expect(document.querySelector(".kakdela-ai-submenu")).toHaveTextContent("Сделать подробнее");
    expect(document.querySelector(".kakdela-ai-submenu")).toHaveTextContent("Изменить тон");
    expect(document.querySelector(".kakdela-ai-submenu")).toHaveTextContent("Перевести");

    Array.from(document.querySelectorAll<HTMLButtonElement>(".kakdela-ai-submenu button"))
      .find((item) => item.textContent?.includes("Изменить тон"))
      ?.click();
    await waitFor(() => expect(document.querySelector(".kakdela-ai-submenu")).not.toBeNull());
    for (const tone of ["Профессиональный", "Непринуждённый", "Уверенный", "Дружелюбный", "Прямой", "Формальный"]) {
      expect(document.querySelector(".kakdela-ai-submenu")).toHaveTextContent(tone);
    }
    fireEvent.click(document.querySelector('[aria-label="Ещё действия ИИ"]')!);
    await waitFor(() => expect(document.querySelector(".kakdela-ai-submenu")).toBeNull());
    fireEvent.click(document.querySelector('[aria-label="Ещё действия ИИ"]')!);
    await waitFor(() => expect(document.querySelector('[aria-label="Перевести…"]')).not.toBeNull());
    fireEvent.click(document.querySelector('[aria-label="Перевести…"]')!);
    await waitFor(() => expect(document.querySelector(".kakdela-ai-submenu")).not.toBeNull());
    for (const language of [
      "Английский",
      "Китайский (упрощённый)",
      "Японский",
      "Корейский",
      "Испанский",
      "Французский",
      "Немецкий",
    ]) {
      expect(document.querySelector(".kakdela-ai-submenu")).toHaveTextContent(language);
    }
  });

  it.each([0, 500])("opens AI from the mobile top bar without collapsing selection (after %i ms)", async (elapsed) => {
    // Delayed selection must stay closed until the explicit touch action.
    vi.useFakeTimers();
    const { editor } = await createEditor(
      async function* () {
        yield "Готово";
      },
      vi.fn(),
      "mobile",
    );
    await vi.advanceTimersByTimeAsync(elapsed);
    selectText(editor, "Выбранный текст");
    const view = editor.editor.action((ctx) => ctx.get(editorViewCtx));
    const selectionBefore = view.state.selection;
    expect(view.hasFocus()).toBe(true);
    expect(selectionBefore).toBeInstanceOf(TextSelection);
    expect(selectionBefore.empty).toBe(false);
    expect(view.state.doc.textBetween(selectionBefore.from, selectionBefore.to)).toBe("Выбранный текст");

    await vi.advanceTimersByTimeAsync(500);
    expect(document.querySelector(".milkdown-toolbar")).toBeNull();
    const button = document.querySelector<HTMLButtonElement>('.milkdown-top-bar [aria-label="ИИ"]')!;
    const pointerDown = new PointerEvent("pointerdown", {
      bubbles: true,
      cancelable: true,
      button: 0,
      clientX: 20,
      clientY: 20,
      isPrimary: true,
      pointerId: 7,
      pointerType: "touch",
    });
    button.dispatchEvent(pointerDown);
    expect(pointerDown.defaultPrevented).toBe(true);
    expect(view.hasFocus()).toBe(true);
    expect(view.state.selection.eq(selectionBefore)).toBe(true);
    expect(document.querySelector(".kakdela-ai-surface")).toHaveAttribute("data-show", "false");
    button.dispatchEvent(
      new PointerEvent("pointerup", {
        bubbles: true,
        cancelable: true,
        button: 0,
        clientX: 20,
        clientY: 20,
        isPrimary: true,
        pointerId: 7,
        pointerType: "touch",
      }),
    );

    await vi.waitFor(() => {
      expect(document.querySelector(".kakdela-ai-surface")?.getAttribute("data-show")).toBe("true");
      // Include the palette's deferred focus, not just its synchronous show().
      expect(document.querySelector(".kakdela-ai-prompt-input")).toHaveFocus();
    });
    const selectionAfter = editor.editor.action((ctx) => ctx.get(editorViewCtx).state.selection);
    expect(selectionAfter.eq(selectionBefore)).toBe(true);
  });

  it("runs a one-time custom instruction without changing system settings", async () => {
    const contexts: AIPromptContext[] = [];
    const { editor } = await createEditor(async function* (context) {
      contexts.push(context);
      yield "Готово";
    });
    const original = markdown(editor);
    document.querySelector<HTMLButtonElement>(".kakdela-ai-floating-trigger")!.click();
    await waitFor(() => expect(document.querySelector(".kakdela-ai-surface")?.getAttribute("data-show")).toBe("true"));
    expect(document.querySelector<HTMLTextAreaElement>(".kakdela-ai-prompt-input")?.placeholder).toBe(
      "Что сделать с заметкой?",
    );
    const input = document.querySelector<HTMLTextAreaElement>(".kakdela-ai-prompt-input")!;
    fireEvent.change(input, { target: { value: "Перепиши в стиле телеграммы" } });
    document.querySelector<HTMLButtonElement>(".kakdela-ai-submit")!.click();

    await waitFor(() => expect(contexts).toHaveLength(1));
    expect(contexts[0]).toEqual({
      instruction: "Перепиши в стиле телеграммы",
      text: original,
    });
  });

  it("keeps one AI palette available from a collapsed cursor on desktop and mobile", async () => {
    await createEditor(async function* () {
      yield "Готово";
    });
    const trigger = document.querySelector<HTMLButtonElement>(".kakdela-ai-floating-trigger")!;
    expect(trigger.hidden).toBe(false);
    trigger.click();
    await waitFor(() => expect(document.querySelector(".kakdela-ai-surface")?.getAttribute("data-show")).toBe("true"));

    const mobile = await createEditor(
      async function* () {
        yield "Готово";
      },
      vi.fn(),
      "mobile",
    );
    expect(mobile.editor).toBeDefined();
    await waitFor(() => {
      const mobileRoot = roots.at(-1)!;
      expect(mobileRoot.querySelector<HTMLButtonElement>('.milkdown-top-bar [aria-label="ИИ"]')).not.toBeNull();
    });
  });

  it("opens the desktop floating trigger with document decoration and prompt focus", async () => {
    const provider = vi.fn(async function* () {
      yield "Готово";
    });
    const { editor } = await createEditor(provider);
    const original = markdown(editor);
    const trigger = document.querySelector<HTMLButtonElement>(".kakdela-ai-floating-trigger")!;
    expect(trigger).toHaveAccessibleName("Открыть ИИ");
    expect(trigger.closest(".milkdown")).toBeNull();
    trigger.click();
    expect(document.querySelector("textarea")).toHaveFocus();
    expect(document.querySelector(".kakdela-ai-scope-label")).toHaveTextContent("Вся заметка");
    expect(document.querySelector(".ProseMirror .kakdela-ai-scope-document")).toHaveTextContent("Секретное начало");
    selectText(editor, "Выбранный текст");
    expect(document.querySelector(".kakdela-ai-scope-label")).toHaveTextContent("Выделенный текст");
    expect(markdown(editor)).toBe(original);
    expect(provider).not.toHaveBeenCalled();
  });

  it.each(["desktop", "mobile"] as const)(
    "selectionchange on %s stays closed until explicit show",
    async (experience) => {
      vi.useFakeTimers();
      const provider = vi.fn(async function* () {
        yield "Готово";
      });
      const { editor } = await createEditor(provider, vi.fn(), experience);
      const original = markdown(editor);
      const view = editor.editor.action((ctx) => ctx.get(editorViewCtx));
      fireEvent.pointerDown(view.dom);
      selectText(editor, "Выбранный");
      fireEvent(document, new Event("selectionchange"));
      await vi.advanceTimersByTimeAsync(500);
      selectText(editor, "Выбранный текст");
      fireEvent.pointerUp(view.dom);
      fireEvent(document, new Event("selectionchange"));
      await vi.advanceTimersByTimeAsync(500);
      const selection = view.state.selection;
      expect(selection).toBeInstanceOf(TextSelection);
      expect(selection.empty).toBe(false);
      expect(aiComposerKey.getState(view.state)).toEqual({ phase: "closed" });
      expect(document.querySelector("textarea")).toBeNull();
      expect(view.dom).toHaveFocus();
      if (experience === "mobile") {
        expect(document.querySelector(".milkdown-toolbar")).toBeNull();
        expect(editor.editor.action((ctx) => getKakDelaFeatures(ctx).get())).not.toContain(KakDelaFeature.Toolbar);
        expect(document.querySelector('.milkdown-top-bar [aria-label="ИИ"]')).not.toBeNull();
      } else expect(document.querySelector(".milkdown-toolbar")).toHaveAttribute("data-show", "true");
      expect(markdown(editor)).toBe(original);
      expect(provider).not.toHaveBeenCalled();

      editor.editor.action((ctx) => getAIComposerAPI(ctx).show());
      expect(aiComposerKey.getState(view.state)).toEqual({
        phase: "composing",
        kind: "transformation",
        range: { type: "selection", from: selection.from, to: selection.to },
      });
      expect(view.state.selection.eq(selection)).toBe(true);
      expect(document.querySelector("textarea")).toHaveFocus();
      expect(document.querySelector(".kakdela-ai-scope-selection")).toHaveTextContent(/^Выбранный текст$/);
      selectText(editor, "Секретное начало");
      fireEvent(document, new Event("selectionchange"));
      await vi.advanceTimersByTimeAsync(500);
      expect(document.querySelector(".kakdela-ai-scope-selection")).toHaveTextContent(/^Секретное начало$/);
    },
  );

  it("maps the decorated selection through document edits while the prompt has focus", async () => {
    const contexts: AIPromptContext[] = [];
    const { editor } = await createEditor(async function* (context) {
      contexts.push(context);
      yield "Новый текст";
    });
    selectText(editor, "Выбранный текст");
    editor.editor.action((ctx) => getAIComposerAPI(ctx).show());
    await waitFor(() => expect(document.querySelector("textarea")).not.toBeNull());
    const input = document.querySelector<HTMLTextAreaElement>("textarea")!;
    input.focus();
    expect(document.querySelector(".kakdela-ai-scope-selection")).toHaveTextContent(/^Выбранный текст$/);
    const view = editor.editor.action((ctx) => ctx.get(editorViewCtx));
    view.dispatch(view.state.tr.insertText("Вставка. ", 1));
    expect(document.querySelector(".kakdela-ai-scope-selection")).toHaveTextContent(/^Выбранный текст$/);
    fireEvent.change(input, { target: { value: "Улучши" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(activeDiff(editor)).toBe(true));
    expect(contexts).toEqual([{ instruction: "Улучши", text: "Выбранный текст\n" }]);
    editor.editor.action((ctx) => ctx.get(commandsCtx).call(acceptAIResultCmd.key));
    expect(markdown(editor)).toContain("Вставка. Секретное начало. Новый текст. Секретный конец.");
  });

  it.each(["desktop", "mobile"] as const)(
    "keeps prompt and live scope across focus changes on %s",
    async (experience) => {
      const contexts: AIPromptContext[] = [];
      const { editor } = await createEditor(
        async function* (context) {
          contexts.push(context);
          yield "Новый текст";
        },
        vi.fn(),
        experience,
      );
      const view = editor.editor.action((ctx) => ctx.get(editorViewCtx));
      editor.editor.action((ctx) => getAIComposerAPI(ctx).show());
      const input = document.querySelector<HTMLTextAreaElement>("textarea")!;
      fireEvent.change(input, { target: { value: "Перепиши проще" } });

      for (const text of ["Выбранный текст", "Секретный конец"]) {
        selectText(editor, text);
        expect(aiComposerKey.getState(view.state)).toEqual({
          phase: "composing",
          kind: "transformation",
          range: {
            type: "selection",
            from: view.state.selection.from,
            to: view.state.selection.to,
          },
        });
        expect(document.querySelector("textarea")).toBe(input);
        expect(input).toHaveValue("Перепиши проще");
        expect(input).toHaveAttribute("placeholder", "Что сделать с текстом?");
        expect(document.querySelector(".kakdela-ai-scope-selection")).toHaveTextContent(text);
        input.focus();
        input.setSelectionRange(0, 5);
        fireEvent(document, new Event("selectionchange"));
        expect(document.querySelector(".kakdela-ai-scope-selection")).toHaveTextContent(text);
      }

      view.focus();
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1)));
      expect(aiComposerKey.getState(view.state)).toEqual({
        phase: "composing",
        kind: "transformation",
        range: { type: "document", cursor: 1 },
      });
      expect(document.querySelector(".kakdela-ai-scope-selection")).toBeNull();
      expect(document.querySelector(".kakdela-ai-scope-document")).not.toBeNull();
      expect(document.querySelector("textarea")).toBe(input);
      expect(input).toHaveValue("Перепиши проще");
      expect(input).toHaveAttribute("placeholder", "Что сделать с заметкой?");
      const original = markdown(editor);
      input.focus();
      fireEvent.keyDown(input, { key: "Enter" });
      await waitFor(() => expect(contexts).toEqual([{ instruction: "Перепиши проще", text: original }]));
    },
  );

  it("preserves submenu query on scope updates and runs its preset on the latest selection", async () => {
    const contexts: AIPromptContext[] = [];
    const { editor } = await createEditor(async function* (context) {
      contexts.push(context);
      yield "Result";
    });
    editor.editor.action((ctx) => getAIComposerAPI(ctx).show());
    fireEvent.click(document.querySelector('[aria-label="Ещё действия ИИ"]')!);
    await waitFor(() => expect(document.querySelector('[aria-label="Перевести…"]')).not.toBeNull());
    fireEvent.click(document.querySelector('[aria-label="Перевести…"]')!);
    await waitFor(() => expect(document.querySelector(".kakdela-ai-submenu input")).not.toBeNull());
    const query = document.querySelector<HTMLInputElement>(".kakdela-ai-submenu input")!;
    fireEvent.change(query, { target: { value: "Англ" } });
    selectText(editor, "Выбранный текст");
    expect(document.querySelector(".kakdela-ai-submenu input")).toBe(query);
    expect(query).toHaveValue("Англ");
    query.focus();
    query.select();
    fireEvent(document, new Event("selectionchange"));
    expect(document.querySelector(".kakdela-ai-scope-selection")).toHaveTextContent("Выбранный текст");
    document.querySelector<HTMLButtonElement>(".kakdela-ai-submenu-options button")!.click();
    await waitFor(() => expect(contexts).toHaveLength(1));
    expect(contexts[0]!.text).toBe("Выбранный текст\n");
  });

  it.each(["document", "selection"] as const)(
    "freezes the submitted %s through generating and review",
    async (scope) => {
      let finish!: () => void;
      const gate = new Promise<void>((resolve) => {
        finish = resolve;
      });
      const contexts: AIPromptContext[] = [];
      const { editor } = await createEditor(async function* (context) {
        contexts.push(context);
        await gate;
        yield "Новый текст";
      });
      editor.editor.action((ctx) => getAIComposerAPI(ctx).show());
      const input = document.querySelector<HTMLTextAreaElement>("textarea")!;
      fireEvent.change(input, { target: { value: "Улучши" } });
      if (scope === "selection") selectText(editor, "Выбранный текст");
      const view = editor.editor.action((ctx) => ctx.get(editorViewCtx));
      const captured =
        scope === "selection"
          ? { type: "selection", from: view.state.selection.from, to: view.state.selection.to }
          : { type: "document", cursor: view.state.selection.head };
      const source = scope === "selection" ? "Выбранный текст\n" : markdown(editor);
      input.focus();
      fireEvent.keyDown(input, { key: "Enter" });
      try {
        selectText(editor, "Секретное начало");
        expect(aiComposerKey.getState(view.state)).toEqual({
          phase: "generating",
          kind: "transformation",
          range: captured,
        });
      } finally {
        finish();
      }
      await waitFor(() => expect(activeDiff(editor)).toBe(true));
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1)));
      expect(aiComposerKey.getState(view.state)).toEqual({ phase: "review", kind: "transformation", range: captured });
      expect(contexts).toEqual([{ instruction: "Улучши", text: source }]);
      editor.editor.action((ctx) => ctx.get(commandsCtx).call(acceptAIResultCmd.key));
      expect(markdown(editor)).toBe(
        scope === "selection" ? "Секретное начало. Новый текст. Секретный конец.\n" : "Новый текст\n",
      );
    },
  );

  it("opens the same composer explicitly from the mobile top bar", async () => {
    const { editor } = await createEditor(
      async function* () {
        yield "Готово";
      },
      vi.fn(),
      "mobile",
    );
    document.querySelector<HTMLButtonElement>('.milkdown-top-bar [aria-label="ИИ"]')!.click();
    expect(document.querySelector("textarea")).toHaveFocus();
    expect(document.querySelector(".kakdela-ai-scope-label")).toHaveTextContent("Вся заметка");
    expect(editor.editor.action((ctx) => aiComposerKey.getState(ctx.get(editorViewCtx).state))).toMatchObject({
      phase: "composing",
      kind: "transformation",
      range: { type: "document" },
    });
  });

  it("Escape removes presentation state, restores editor focus and does not reopen the dismissed selection", async () => {
    const { editor } = await createEditor(async function* () {
      yield "Готово";
    });
    const original = markdown(editor);
    selectText(editor, "Выбранный текст");
    editor.editor.action((ctx) => getAIComposerAPI(ctx).show());
    await waitFor(() => expect(document.querySelector("textarea")).not.toBeNull());
    const input = document.querySelector<HTMLTextAreaElement>("textarea")!;
    input.focus();
    fireEvent.change(input, { target: { value: "Не отправлять" } });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(document.querySelector(".ProseMirror")).toHaveFocus();
    expect(document.querySelector(".kakdela-ai-scope-selection")).toBeNull();
    fireEvent(document, new Event("selectionchange"));
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(document.querySelector(".kakdela-ai-surface")).toHaveAttribute("data-show", "false");
    expect(markdown(editor)).toBe(original);
  });

  it("preserves Shift+Enter and IME Enter, submits Enter once and rejects parallel AI operations", async () => {
    const provider = vi.fn(async function* (_context: AIPromptContext, signal: AbortSignal) {
      yield "Черновик";
      await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
    });
    const { editor } = await createEditor(provider);
    editor.editor.action((ctx) => getAIComposerAPI(ctx).show());
    const input = document.querySelector<HTMLTextAreaElement>("textarea")!;
    expect(document.querySelector(".kakdela-ai-mic")).toBeNull();
    expect(document.querySelector('[aria-label="Отправить инструкцию"]')).toBeNull();
    fireEvent.change(input, { target: { value: "Строка один\nСтрока два" } });
    const newline = new KeyboardEvent("keydown", { key: "Enter", shiftKey: true, bubbles: true, cancelable: true });
    input.dispatchEvent(newline);
    expect(newline.defaultPrevented).toBe(false);
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    expect(provider).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(provider).toHaveBeenCalledTimes(1);
    expect(run(editor)).toBe(false);
    editor.editor.action((ctx) => getAIComposerAPI(ctx).show());
    expect(document.querySelector(".kakdela-ai-surface")).toHaveAttribute("data-phase", "generating");
    expect(document.querySelector(".kakdela-ai-surface")).toHaveAttribute("aria-busy", "true");
    expect(document.querySelector("textarea")).toBeNull();
    expect(document.querySelector(".kakdela-ai-loading button")).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(document.querySelector(".kakdela-ai-surface")).toHaveAttribute("data-show", "false");
  });

  it("keeps composing with document scope when editing deletes the selection", async () => {
    const provider = vi.fn(async function* () {
      yield "Готово";
    });
    const { editor } = await createEditor(provider);
    selectText(editor, "Выбранный текст");
    editor.editor.action((ctx) => getAIComposerAPI(ctx).show());
    editor.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      view.dispatch(view.state.tr.delete(view.state.selection.from, view.state.selection.to));
    });
    expect(document.querySelector(".kakdela-ai-surface")).toHaveAttribute("data-show", "true");
    expect(document.querySelector(".kakdela-ai-scope-label")).toHaveTextContent("Вся заметка");
    expect(provider).not.toHaveBeenCalled();
  });

  it("sends selection-only Markdown context, streams a preview and applies it only on Accept", async () => {
    const contexts: AIPromptContext[] = [];
    const provider: EditorAIProvider = async function* (context) {
      contexts.push(context);
      yield "Новый ";
      yield "текст";
    };
    const { editor } = await createEditor(provider);
    const original = markdown(editor);
    selectText(editor, "Выбранный текст");
    expect(run(editor)).toBe(true);
    await waitFor(() => expect(activeDiff(editor)).toBe(true));
    expect(contexts).toEqual([{ instruction: "Улучши текст", text: "Выбранный текст\n" }]);
    expect(contexts[0]!.text).not.toContain("Секретное начало");
    expect(markdown(editor)).toBe(original);
    expect(document.querySelector(".milkdown-ai-diff-actions")?.getAttribute("data-show")).toBe("true");

    editor.editor.action((ctx) => ctx.get(commandsCtx).call(acceptAIResultCmd.key));
    await waitFor(() => expect(markdown(editor)).toContain("Новый текст"));
    expect(markdown(editor)).not.toContain("Выбранный текст");
  });

  it("keeps Lucide review controls named and preserves native pan cancellation and keyboard activation", async () => {
    const { editor } = await createEditor(async function* () {
      yield "Новый текст";
    });
    const original = markdown(editor);
    const trigger = document.querySelector<HTMLButtonElement>(".kakdela-ai-floating-trigger")!;
    await waitFor(() => expect(trigger.querySelector("svg.lucide-sparkles")).not.toBeNull());
    expect(trigger).toHaveAccessibleName("Открыть ИИ");
    expect(document.querySelector(".kakdela-ai-loading button")).toHaveAccessibleName("Отменить");

    selectText(editor, "Выбранный текст");
    expect(run(editor)).toBe(true);
    await waitFor(() => expect(activeDiff(editor)).toBe(true));
    const panel = document.querySelector<HTMLElement>(".milkdown-ai-diff-actions")!;
    const controls = [
      ["retry", "Повторить", "rotate-cw"],
      ["reject", "Отклонить", "x"],
      ["accept", "Принять", "check"],
    ];
    for (const [variant, label, icon] of controls) {
      const button = panel.querySelector<HTMLButtonElement>(`.milkdown-ai-diff-actions-btn-${variant}`)!;
      expect(button).toHaveAccessibleName(label);
      await waitFor(() => expect(button.querySelector(`svg.lucide-${icon}[aria-hidden="true"]`)).not.toBeNull());
    }

    const reject = panel.querySelector<HTMLButtonElement>(".milkdown-ai-diff-actions-btn-reject")!;
    const touch = { pointerId: 7, pointerType: "touch", isPrimary: true, button: 0, clientX: 20, clientY: 20 };
    fireEvent.pointerDown(reject, touch);
    fireEvent.pointerMove(reject, { ...touch, clientX: 40 });
    fireEvent.pointerUp(reject, { ...touch, clientX: 40 });
    fireEvent.click(reject, { detail: 1 });
    expect(activeDiff(editor)).toBe(true);
    expect(markdown(editor)).toBe(original);

    // Native keyboard activation is a detail=0 click and remains available
    // after the suppressed compatibility click from the cancelled touch pan.
    panel.querySelector<HTMLButtonElement>(".milkdown-ai-diff-actions-btn-accept")!.click();
    await waitFor(() => expect(markdown(editor)).toContain("Новый текст"));
    expect(markdown(editor)).not.toContain("Выбранный текст");
    expect(activeDiff(editor)).toBe(false);
  });

  it("uses the whole current note without a selection and replaces it only on Accept", async () => {
    const contexts: AIPromptContext[] = [];
    const { editor } = await createEditor(async function* (context) {
      contexts.push(context);
      yield "Полностью новый документ";
    });
    const original = markdown(editor);

    expect(run(editor)).toBe(true);
    await waitFor(() => expect(activeDiff(editor)).toBe(true));
    expect(contexts).toEqual([{ instruction: "Улучши текст", text: original }]);
    expect(markdown(editor)).toBe(original);

    editor.editor.action((ctx) => ctx.get(commandsCtx).call(acceptAIResultCmd.key));
    await waitFor(() => expect(markdown(editor)).toContain("Полностью новый документ"));
    expect(markdown(editor)).not.toContain("Секретное начало");
    expect(markdown(editor)).not.toContain("Секретный конец");
  });

  it("keeps the whole original document on Reject without a selection", async () => {
    const { editor } = await createEditor(async function* () {
      yield "Замена всего документа";
    });
    const original = markdown(editor);
    run(editor);
    await waitFor(() => expect(activeDiff(editor)).toBe(true));
    editor.editor.action((ctx) => ctx.get(commandsCtx).call(clearDiffReviewCmd.key));
    expect(markdown(editor)).toBe(original);
  });

  it("refuses to apply a document result when its source snapshot is stale", async () => {
    const { editor, onError } = await createEditor(async function* () {
      yield "Устаревшая замена";
    });
    const original = markdown(editor);
    run(editor);
    await waitFor(() => expect(activeDiff(editor)).toBe(true));

    const accepted = editor.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      const session = ctx.get(aiSessionCtx.key);
      ctx.set(aiSessionCtx.key, {
        ...session,
        resultDoc: view.state.schema.topNodeType.createAndFill(),
      });
      return ctx.get(commandsCtx).call(acceptAIResultCmd.key);
    });

    expect(accepted).toBe(false);
    expect(activeDiff(editor)).toBe(false);
    expect(markdown(editor)).toBe(original);
    expect(onError).toHaveBeenCalledWith(
      expect.objectContaining({
        message: "Текст заметки изменился. Запусти ИИ ещё раз.",
      }),
    );
  });

  it("Reject keeps the original text", async () => {
    const { editor } = await createEditor(async function* () {
      yield "Замена";
    });
    const original = markdown(editor);
    selectText(editor, "Выбранный текст");
    run(editor);
    await waitFor(() => expect(activeDiff(editor)).toBe(true));
    editor.editor.action((ctx) => ctx.get(commandsCtx).call(clearDiffReviewCmd.key));
    expect(markdown(editor)).toBe(original);
  });

  it("Abort cancels the provider and restores the original text", async () => {
    let aborted = false;
    const provider: EditorAIProvider = async function* (_context, signal) {
      const cancelled = new Promise<void>((resolve) =>
        signal.addEventListener(
          "abort",
          () => {
            aborted = true;
            resolve();
          },
          { once: true },
        ),
      );
      yield "Частичный ответ";
      await cancelled;
    };
    const { editor } = await createEditor(provider);
    const original = markdown(editor);
    run(editor);
    await waitFor(() =>
      expect(
        editor.editor.action((ctx) => Boolean(streamingPluginKey.getState(ctx.get(editorViewCtx).state)?.active)),
      ).toBe(true),
    );
    editor.editor.action((ctx) => ctx.get(commandsCtx).call(abortAICmd.key));
    await waitFor(() => expect(aborted).toBe(true));
    expect(markdown(editor)).toBe(original);
    expect(activeDiff(editor)).toBe(false);
  });

  it("aborts an in-flight request when the editor identity is destroyed", async () => {
    let aborted = false;
    const provider: EditorAIProvider = async function* (_context, signal) {
      const cancelled = new Promise<void>((resolve) =>
        signal.addEventListener(
          "abort",
          () => {
            aborted = true;
            resolve();
          },
          { once: true },
        ),
      );
      yield "Частичный ответ";
      await cancelled;
    };
    const { editor } = await createEditor(provider);
    selectText(editor, "Выбранный текст");
    run(editor);
    await waitFor(() =>
      expect(
        editor.editor.action((ctx) => Boolean(streamingPluginKey.getState(ctx.get(editorViewCtx).state)?.active)),
      ).toBe(true),
    );

    editors.splice(editors.indexOf(editor), 1);
    await editor.destroy();
    await waitFor(() => expect(aborted).toBe(true));
  });

  it("provider errors leave the original text untouched and surface through the host boundary", async () => {
    const provider: EditorAIProvider = async function* () {
      throw new Error("Безопасная ошибка");
    };
    const { editor, onError } = await createEditor(provider);
    const original = markdown(editor);
    run(editor);
    await waitFor(() => expect(onError).toHaveBeenCalledOnce());
    expect(markdown(editor)).toBe(original);
    expect(activeDiff(editor)).toBe(false);
  });

  it("Retry regenerates the same original selection before review acceptance", async () => {
    let attempt = 0;
    const provider: EditorAIProvider = async function* () {
      attempt += 1;
      yield attempt === 1 ? "Первая версия" : "Вторая версия";
    };
    const { editor } = await createEditor(provider);
    selectText(editor, "Выбранный текст");
    run(editor);
    await waitFor(() => expect(activeDiff(editor)).toBe(true));
    document.querySelector<HTMLButtonElement>(".milkdown-ai-diff-actions-btn-retry")!.click();
    await waitFor(() => expect(attempt).toBe(2));
    await waitFor(() => expect(activeDiff(editor)).toBe(true));
    editor.editor.action((ctx) => ctx.get(commandsCtx).call(acceptAIResultCmd.key));
    await waitFor(() => expect(markdown(editor)).toContain("Вторая версия"));
  });
});

it("releases the composer when proofreading finds no changes", async () => {
  const { editor } = await createEditor(async function* ({ text }) {
    yield text;
  });
  run(editor);
  const view = editor.editor.action((ctx) => ctx.get(editorViewCtx));
  await waitFor(() => expect(aiComposerKey.getState(view.state)?.phase).toBe("closed"));
  expect(run(editor)).toBe(true);
});

it("retains the original source during a partial failure and retires a review before external replacement", async () => {
  let failed = false;
  const { editor, onError } = await createEditor(async function* () {
    if (!failed) {
      failed = true;
      yield "Partial";
      throw new Error("UNAVAILABLE");
    }
    yield "Complete";
  });
  const original = markdown(editor);
  run(editor);
  await waitFor(() => expect(onError).toHaveBeenCalledOnce());
  expect(markdown(editor)).toEqual(original);
  expect(activeDiff(editor)).toBe(false);
  run(editor);
  await waitFor(() => expect(activeDiff(editor)).toBe(true));
  editor.retireAI();
  const view = editor.editor.action((ctx) => ctx.get(editorViewCtx));
  view.dispatch(view.state.tr.insertText("External ", 1));
  expect(editor.editor.action((ctx) => ctx.get(commandsCtx).call(acceptAIResultCmd.key))).toBe(false);
  expect(markdown(editor)).toBe("External " + original);
});

it.each(["- [ ] Planned", "[[Target]]", "![Picture](/api/images/fixture)", "[File](/api/note-files/fixture)"])(
  "blocks loss of %s",
  async (block) => {
    const { editor, onError } = await createEditor(
      async function* () {
        yield "Only text";
      },
      vi.fn(),
      "desktop",
      undefined,
      "Original\n\n" + block,
    );
    const original = markdown(editor);
    run(editor);
    await waitFor(() => expect(onError).toHaveBeenCalledOnce());
    expect(markdown(editor)).toEqual(original);
    expect(activeDiff(editor)).toBe(false);
  },
);

it("retains task and wiki identity on full-note accept and undo", async () => {
  const { editor, onError } = await createEditor(
    async function* ({ text }) {
      yield text.replace("Original", "Improved");
    },
    vi.fn(),
    "desktop",
    undefined,
    "Original [[Same]]\n\n- [ ] Planned",
  );
  const view = editor.editor.action((ctx) => ctx.get(editorViewCtx));
  const links = occurrences(view.state.doc);
  expect(links).toHaveLength(1);
  const link = links[0]!;
  view.dispatch(
    view.state.tr.addMark(link.from, link.to, link.mark!.type.create({ target: "Same", targetId: "pinned" })),
  );
  const before = view.state.doc;
  const id = tasksIn(before)[0]!.node.attrs.taskId;
  expect(id).toBe("scheduled-task");
  run(editor);
  await waitFor(() => expect(activeDiff(editor) || onError.mock.calls.length > 0).toBe(true));
  expect(onError).not.toHaveBeenCalled();
  editor.editor.action((ctx) => ctx.get(commandsCtx).call(acceptAIResultCmd.key));
  expect(markdown(editor)).toContain("Improved");
  expect(occurrences(view.state.doc)[0]!.mark!.attrs.targetId).toBe("pinned");
  expect(tasksIn(view.state.doc)[0]!.node.attrs.taskId).toBe(id);
  expect(undo(view.state, view.dispatch)).toBe(true);
  expect(view.state.doc.eq(before)).toBe(true);
});

it("never saves the stream or review and uses normal revisions on accept and undo", async () => {
  const initialValue = "Original";
  const root = document.createElement("div");
  roots.push(root);
  document.body.append(root);
  const persistence = createMarkdownPersistenceController(initialValue);
  const writes: { revision: number; markdown: string }[] = [];
  const queue = new Autosave(
    "fixture",
    { title: "", markdown: initialValue, revision: 8 },
    async (change) => {
      writes.push({ revision: change.revision, markdown: change.markdown });
      return change.revision + 1;
    },
    vi.fn(),
    vi.fn(),
  );
  let finish!: () => void;
  const gate = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const editor = new KakDelaEditor({
    root,
    initialValue,
    ai: {
      provider: async function* () {
        yield "Inter";
        await gate;
        yield "mediate";
      },
    },
    extensions: [
      createReliableMarkdownListener(persistence, () => ({
        onChange: (markdown) => queue.change({ markdown }),
        onDirty: vi.fn(),
      })),
    ],
  });
  editors.push(editor);
  await editor.create();
  const view = editor.editor.action((ctx) => ctx.get(editorViewCtx));
  run(editor);
  await waitFor(() => expect(document.querySelector(".kakdela-ai-preview")).toHaveTextContent("Inter"));
  await new Promise((resolve) => setTimeout(resolve, 560));
  expect(persistence.dirtySinceEmit).toBe(false);
  expect(markdown(editor).trim()).toBe(initialValue);
  expect(writes).toEqual([]);
  finish();
  await waitFor(() => expect(activeDiff(editor)).toBe(true));
  expect(persistence.dirtySinceEmit).toBe(false);
  expect(writes).toEqual([]);
  editor.editor.action((ctx) => ctx.get(commandsCtx).call(acceptAIResultCmd.key));
  await waitFor(() => expect(writes).toHaveLength(1), { timeout: 3000 });
  expect(writes[0]!.revision).toBe(8);
  expect(writes[0]!.markdown.trim()).toBe("Intermediate");
  await queue.flush();
  await queue.flush();
  expect(writes).toHaveLength(1);
  expect(undo(view.state, view.dispatch)).toBe(true);
  await waitFor(() => expect(writes).toHaveLength(2), { timeout: 3000 });
  expect(writes[1]!.revision).toBe(9);
  expect(writes[1]!.markdown.trim()).toBe(initialValue);
  const reopened = await createEditor(undefined, vi.fn(), "desktop", undefined, writes[1]!.markdown);
  expect(markdown(reopened.editor).trim()).toBe(initialValue);
});

it.each(["accept", "reject"])("keeps an explicit single-hunk %s when accepting remaining edits", async (action) => {
  const { editor } = await createEditor(
    async function* () {
      yield "Alpha\n\nSeparate\n\nOmega";
    },
    vi.fn(),
    "desktop",
    undefined,
    "First\n\nSeparate\n\nLast",
  );
  run(editor);
  await waitFor(() => expect(activeDiff(editor)).toBe(true));
  editor.editor.action((ctx) =>
    ctx.get(commandsCtx).call(action === "accept" ? acceptDiffChunkCmd.key : rejectDiffChunkCmd.key, 0),
  );
  expect(activeDiff(editor)).toBe(true);
  editor.editor.action((ctx) => ctx.get(commandsCtx).call(acceptAIResultCmd.key));
  expect(markdown(editor)).toBe((action === "accept" ? "Alpha" : "First") + "\n\nSeparate\n\nOmega\n");
});

it("saves corrected task text on accept and restores task identity and text on undo", async () => {
  const initialValue = "* [ ] Originnal";
  const root = document.createElement("div");
  roots.push(root);
  document.body.append(root);
  const persistence = createMarkdownPersistenceController(initialValue);
  const writes: { revision: number; markdown: string }[] = [];
  const queue = new Autosave(
    "fixture",
    { title: "", markdown: initialValue, revision: 8 },
    async (change) => {
      writes.push({ revision: change.revision, markdown: change.markdown });
      return change.revision + 1;
    },
    vi.fn(),
    vi.fn(),
  );
  let finish!: () => void;
  const gate = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const editor = new KakDelaEditor({
    root,
    initialValue,
    tasks: { getBindings: () => [{ ordinal: 0, id: "scheduled-task" }] },
    ai: {
      provider: async function* () {
        yield "* [ ] Ori";
        await gate;
        yield "ginal";
      },
    },
    extensions: [
      createReliableMarkdownListener(persistence, () => ({
        onChange: (markdown) => queue.change({ markdown }),
        onDirty: vi.fn(),
      })),
    ],
  });
  editors.push(editor);
  await editor.create();
  const view = editor.editor.action((ctx) => ctx.get(editorViewCtx));
  run(editor);
  await waitFor(() => expect(document.querySelector(".kakdela-ai-preview")).toHaveTextContent("Ori"));
  await new Promise((resolve) => setTimeout(resolve, 560));
  expect(persistence.dirtySinceEmit).toBe(false);
  expect(markdown(editor).trim()).toBe(initialValue);
  expect(writes).toEqual([]);
  finish();
  await waitFor(() => expect(activeDiff(editor)).toBe(true));
  expect(persistence.dirtySinceEmit).toBe(false);
  expect(writes).toEqual([]);
  editor.editor.action((ctx) => ctx.get(commandsCtx).call(acceptAIResultCmd.key));
  await waitFor(() => expect(writes).toHaveLength(1), { timeout: 3000 });
  expect(writes[0]!.revision).toBe(8);
  expect(writes[0]!.markdown.trim()).toBe("* [ ] Original");
  expect(tasksIn(view.state.doc)[0]?.node.attrs.taskId).toBe("scheduled-task");
  await queue.flush();
  await queue.flush();
  expect(writes).toHaveLength(1);
  expect(undo(view.state, view.dispatch)).toBe(true);
  await waitFor(() => expect(writes).toHaveLength(2), { timeout: 3000 });
  expect(tasksIn(view.state.doc)[0]?.node.attrs.taskId).toBe("scheduled-task");
  expect(writes[1]!.revision).toBe(9);
  expect(writes[1]!.markdown.trim()).toBe(initialValue);
  const reopened = await createEditor(undefined, vi.fn(), "desktop", undefined, writes[1]!.markdown);
  expect(markdown(reopened.editor).trim()).toBe(initialValue);
});

it.each([
  "* [x] Buy bread\n* [ ] Call Sam",
  "* [ ] Call Sam!\n* [ ] Buy bread!",
  "* [ ] Call Sam\n* [ ] Call Sam",
  "* [ ] Buy bread\n* [ ] Call Sam\n* [ ] Extra",
  "* [ ] Buy bread\n  * [ ] Call Sam",
])("rejects unsafe task rewrite %s", async (response) => {
  const { editor, onError } = await createEditor(
    async function* () {
      yield response;
    },
    vi.fn(),
    "desktop",
    undefined,
    "* [ ] Buy bread\n* [ ] Call Sam",
  );
  const original = markdown(editor);
  run(editor);
  await waitFor(() => expect(onError).toHaveBeenCalledOnce());
  expect(markdown(editor)).toBe(original);
  expect(activeDiff(editor)).toBe(false);
});
