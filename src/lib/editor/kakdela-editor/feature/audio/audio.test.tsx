import { createLocalAudio } from "@/local-audio";
import { captureNativeDrop, nativeDropTracking } from "@/lib/editor/native-file-drop";
import { dropIntoAudioBlock } from "./index";
import { setLanguage } from "@/i18n";
import { createMarkdownPersistenceController, createReliableMarkdownListener } from "@/lib/editor/milkdown-reliability";
import { local } from "@/platform";
import { editorViewCtx, parserCtx, serializerCtx } from "@milkdown/kit/core";

import { fireEvent, waitFor, within } from "@testing-library/dom";

import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";

import { KakDelaEditor, type KakDelaEditorConfig } from "../../editor";

import { runBlockInsert } from "../../commands/block";

import type { AudioBlockSnapshot, AudioBlockSession } from "./types";

import { getBlockActionItems, openBlockActions, runBlockAction } from "../block-edit/block-actions";

import { redo, undo, undoDepth } from "@milkdown/kit/prose/history";

vi.mock("sonner", () => ({
  toast: Object.assign(
    vi.fn(() => "recovery-toast"),
    { success: vi.fn(), error: vi.fn(), dismiss: vi.fn() },
  ),
}));

const assetUrl = "http://asset.localhost/recording.m4a";
const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", async (load) => ({
  ...(await load<typeof import("@tauri-apps/api/core")>()),
  invoke,
}));
vi.mock("@/platform", async (load) => {
  const actual = await load<typeof import("@/platform")>();
  return {
    ...actual,
    attachmentUrl: async () => assetUrl,
    local: { ...actual.local, exportAttachment: vi.fn(async () => true) },
  };
});

const id = "11111111-1111-4111-8111-111111111111";

const href = `/api/audio/${id}`;

const markdown = `[Аудиозапись](${href})`;
const imported = { id, kind: "audio", filename: `${id}.m4a`, name: "capture.m4a", size: 15 };

const editors: KakDelaEditor[] = [];

const fixtureTimeouts = vi.spyOn(globalThis, "setTimeout");
beforeEach(() => setLanguage("ru"));

beforeAll(() => {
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

afterAll(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

afterEach(async () => {
  setLanguage("en");
  vi.mocked(local.exportAttachment).mockClear();
  invoke.mockReset();
  await Promise.all(editors.splice(0).map((editor) => editor.destroy()));
  // Milkdown retains resolved initialization timeouts. Cancel this fixture's
  // callbacks after editor teardown, before the jsdom globals are removed.
  for (const timeout of fixtureTimeouts.mock.results) {
    if (timeout.type === "return") clearTimeout(timeout.value);
  }
  fixtureTimeouts.mockClear();
  document.body.replaceChildren();
});

function sessionMock(src: string) {
  let snapshot: AudioBlockSnapshot = { src, phase: src ? "ready" : "empty", elapsed: 0 };
  const listeners = new Set<() => void>();
  const session: AudioBlockSession = {
    getSnapshot: () => snapshot,
    subscribe(fn) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    record: vi.fn(async () => {}),
    pause: vi.fn(),
    resume: vi.fn(),
    finish: vi.fn(),
    drop: vi.fn(async () => {}),
    cancelImport: vi.fn(),
    retryUpload: vi.fn(async () => {}),
    pick: vi.fn(async () => {}),
    destroy: vi.fn(),
  };
  return {
    session,
    update(patch: Partial<AudioBlockSnapshot>) {
      snapshot = { ...snapshot, ...patch };
      listeners.forEach((fn) => fn());
    },
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function openAudioMenu(root: HTMLElement) {
  const trigger = await within(root).findByRole("button", { name: "Действия с аудио" });
  fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: "mouse" });
  await waitFor(() => expect(document.querySelector('[role="menu"]')).not.toBeNull());
}

async function create(
  markdown = "",
  canCreate = true,
  experience: "desktop" | "mobile" = "desktop",
  extensions?: KakDelaEditorConfig["extensions"],
  useNativeSession = false,
  ai?: KakDelaEditorConfig["ai"],
) {
  const root = document.createElement("div");
  root.className = "kakdela-editor";
  document.body.append(root);
  const sessions: ReturnType<typeof sessionMock>[] = [];
  const persisted: ((src: string) => boolean)[] = [];
  const required = vi.fn();
  const editor = new KakDelaEditor({
    root,
    initialValue: markdown,
    experience,
    extensions,
    ai,
    audio: {
      canCreate: () => canCreate,
      onEntitlementRequired: required,
      createSession(src, onPersisted) {
        if (useNativeSession) return createLocalAudio(src, onPersisted, "ru", () => {});
        const mock = sessionMock(src);
        sessions.push(mock);
        persisted.push(onPersisted);
        return mock.session;
      },
    },
  });
  editors.push(editor);
  await editor.create();
  const view = editor.editor.action((ctx) => ctx.get(editorViewCtx));
  view.setProps({ handleScrollToSelection: () => true });
  return {
    editor,
    root,
    view,
    sessions,
    persisted,
    required,
    markdown: () => editor.editor.action((ctx) => ctx.get(serializerCtx)(view.state.doc)),
  };
}

it("keeps the floating AI action clear of audio controls through scrolling, menu dismissal, and phase changes", async () => {
  const provider = vi.fn(async function* () {
    yield "Результат";
  });
  const app = await create(`Текст рядом\n\n${markdown}\n\n${markdown}`, true, "desktop", undefined, false, {
    provider,
  });
  const original = app.markdown();
  const trigger = document.querySelector<HTMLButtonElement>(".kakdela-ai-floating-trigger")!;
  await waitFor(() => expect(app.root.querySelectorAll(".kakdela-audio")).toHaveLength(2));
  const cards = [...app.root.querySelectorAll<HTMLElement>(".kakdela-audio")];
  let scroll = 0;
  const baseTop = 424;
  const more = cards.map((card) => within(card).getByRole("button", { name: "Действия с аудио" }));
  vi.spyOn(trigger, "getBoundingClientRect").mockImplementation(() => {
    const translated = Number.parseFloat(trigger.style.translate.split(" ")[1] ?? "0");
    return new DOMRect(596, baseTop + translated, 44, 44);
  });
  const nativeBounds = HTMLElement.prototype.getBoundingClientRect;
  const bounds = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    // Install geometry before the phase change so its first animation frame
    // sees the new controls even if React commits before the role query.
    const index = cards.findIndex((card) => card.contains(this));
    if (
      index >= 0 &&
      this.matches(
        ".kakdela-audio-more, .kakdela-audio-recorder-controls > button:last-child, .kakdela-audio-status > button",
      )
    ) {
      return new DOMRect(578, 362 + index * 57 - scroll, 44, 44);
    }
    return nativeBounds.call(this);
  });
  const hit = vi.fn((x: number, y: number) => {
    if (document.body.style.pointerEvents === "none") return [];
    return cards.filter((_, index) => {
      const top = 346 + index * 57 - scroll;
      return x >= 24 && x < 640 && y >= top && y < top + 72;
    });
  });
  const originalHit = Object.getOwnPropertyDescriptor(document, "elementsFromPoint");
  Object.defineProperty(document, "elementsFromPoint", { configurable: true, value: hit });
  try {
    fireEvent.scroll(window);
    await waitFor(() => expect(trigger.style.translate).toBe("0px -110px"));
    // A second positioning frame reads a translated rectangle but must still
    // calculate from the unshifted trigger, even without any geometry changes.
    hit.mockClear();
    fireEvent.scroll(window);
    await waitFor(() => expect(hit).toHaveBeenCalled());
    expect(trigger.style.translate).toBe("0px -110px");

    await openAudioMenu(cards[1]!);
    await waitFor(() => expect(document.body.style.pointerEvents).toBe("none"));
    scroll = 30;
    fireEvent.scroll(window);
    await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
    expect(trigger.style.translate).toBe("0px -110px");
    fireEvent.keyDown(document.querySelector('[role="menu"]')!, { key: "Escape" });
    await waitFor(() => expect(more[1]).toHaveFocus());
    await waitFor(() => expect(trigger.style.translate).toBe("0px -140px"));
    await openAudioMenu(cards[1]!);
    fireEvent.keyDown(document.querySelector('[role="menu"]')!, { key: "Escape" });
    await waitFor(() => expect(more[1]).toHaveFocus());

    scroll = 160;
    fireEvent.scroll(window);
    await waitFor(() => expect(trigger.style.translate).toBe(""));
    scroll = 0;
    app.sessions[1]!.update({ phase: "recording" });
    const stop = await within(cards[1]!).findByRole("button", { name: "Завершить запись" });
    await waitFor(() => expect(trigger.style.translate).toBe("0px -110px"));

    stop.focus();
    expect(stop).toHaveFocus();
    hit.mockClear();
    app.sessions[1]!.update({ phase: "importing" });
    await within(cards[1]!).findByRole("button", { name: "Отменить импорт" });
    await waitFor(() => {
      expect(hit).toHaveBeenCalled();
      expect(trigger.style.translate).toBe("0px -110px");
    });
    trigger.click();
    expect(document.querySelector(".kakdela-ai-prompt-input")).toHaveFocus();
    expect(app.markdown()).toBe(original);
    expect(provider).not.toHaveBeenCalled();
  } finally {
    bounds.mockRestore();
    if (originalHit) Object.defineProperty(document, "elementsFromPoint", originalHit);
    else Reflect.deleteProperty(document, "elementsFromPoint");
  }
});

it("marks async recording completion dirty, emits the portable link, and reopens it after remount", async () => {
  const persistence = createMarkdownPersistenceController("");
  const onDirty = vi.fn();
  const onSettled = vi.fn();
  const onChange = vi.fn<(markdown: string) => void>();
  const app = await create("", true, "desktop", [
    createReliableMarkdownListener(persistence, () => ({ onDirty, onChange, onSettled })),
  ]);

  app.editor.editor.action((ctx) => runBlockInsert(ctx, "audio"));
  expect(app.markdown().trim()).toBe("");
  await waitFor(() => expect(onSettled).toHaveBeenCalledOnce());
  expect(onChange).not.toHaveBeenCalled();
  onDirty.mockClear();

  let finish!: (src: string) => void;
  const recording = new Promise<string>((resolve) => {
    finish = resolve;
  });
  const result = recording.then((src) => {
    // The local session becomes ready before committing so the view keeps this occurrence.
    app.sessions[0]!.update({ phase: "ready", src });
    return app.persisted[0]!(src);
  });
  app.sessions[0]!.update({ phase: "uploading" });
  finish(href);
  await expect(result).resolves.toBe(true);
  expect(persistence.dirtySinceEmit).toBe(true);
  expect(onDirty).toHaveBeenCalledOnce();
  await waitFor(() => expect(onChange).toHaveBeenCalledWith(expect.stringContaining(href)));
  const saved = onChange.mock.calls[0]![0];
  expect(saved.trim()).toMatch(/"kakdela-audio:[0-9a-f-]{36}"\)$/);

  await app.editor.destroy();
  editors.splice(editors.indexOf(app.editor), 1);
  const reopened = await create(saved);
  expect(reopened.view.state.doc.firstChild?.type.name).toBe("audio-block");
  expect(reopened.view.state.doc.firstChild?.attrs.src).toBe(href);
  await waitFor(() => expect(reopened.root.querySelector("audio")).toHaveAttribute("src", assetUrl));
});

it("parses and serializes a stable portable link, including Markdown reference links", async () => {
  const app = await create(markdown);
  expect(app.view.state.doc.firstChild?.type.name).toBe("audio-block");
  expect(app.markdown().trim()).toBe(markdown);
  app.editor.editor.action((ctx) => {
    const next = ctx.get(parserCtx)(app.markdown())!;
    expect(ctx.get(serializerCtx)(next)).toBe(app.markdown());
  });
  const reference = await create(`[Запись][audio]\n\n[audio]: ${href}`);
  expect(reference.view.state.doc.firstChild?.type.name).toBe("audio-block");
  expect(reference.markdown().trim()).toBe(`[Запись](${href})\n\n[audio]: ${href}`);
});

it("round-trips occurrence identity and never gives a copy inserted before its source the original job identity", async () => {
  const occurrenceId = "22222222-2222-4222-8222-222222222222";
  const marked = `[Аудиозапись](${href} "kakdela-audio:${occurrenceId}")`;
  const app = await create(marked);
  expect(app.markdown().trim()).toBe(marked);
  const original = app.view.state.doc.firstChild!;
  const copy = original.type.create({ ...original.attrs });
  app.view.dispatch(app.view.state.tr.insert(0, copy));
  expect(app.view.state.doc.child(1).attrs.occurrenceId).toBe(occurrenceId);
  expect(app.view.state.doc.child(0).attrs.occurrenceId).not.toBe(occurrenceId);
});

it("leaves ready and in-progress audio occurrences untouched by block duplication", async () => {
  const occurrenceId = "22222222-2222-4222-8222-222222222222";
  const source = `[Audio](${href} "kakdela-audio:${occurrenceId}")`;
  const app = await create(`${source}\n\nTail`);
  const { view } = app;
  const before = view.state.doc;
  app.sessions[0]!.update({ phase: "uploading" });
  expect(openBlockActions(view, "desktop", 0)).toBe(true);
  expect(getBlockActionItems(view).find(({ id }) => id === "duplicate")).toMatchObject({ disabled: true });
  expect(runBlockAction(view, "duplicate")).toBe(false);
  expect(view.state.doc).toBe(before);
  expect(view.state.doc.firstChild?.attrs.occurrenceId).toBe(occurrenceId);
  expect(app.sessions).toHaveLength(1);
  expect(undoDepth(view.state)).toBe(0);
});

it("blocks an audio draft move and moves the ready audio with its original occurrence", async () => {
  const occurrenceId = "22222222-2222-4222-8222-222222222222";
  const marked = `[Запись](${href} "kakdela-audio:${occurrenceId}")`;
  const app = await create(`Before\n\n${marked}\n\nAfter`, true, "mobile");
  const { view } = app;
  const original = view.state.doc.child(1);
  const position = view.state.doc.child(0).nodeSize;
  expect(openBlockActions(view, "desktop", position)).toBe(true);
  app.sessions[0].update({ phase: "uploading" });
  expect(runBlockAction(view, "move-up")).toBe(false);
  expect(undoDepth(view.state)).toBe(0);
  expect(view.state.doc.child(1)).toBe(original);
  app.sessions[0].update({ phase: "ready" });
  expect(runBlockAction(view, "move-up")).toBe(true);
  expect(view.state.doc.firstChild).toBe(original);
  expect(app.markdown()).toMatch(/^\[Запись\]/);
  expect(undo(view.state, view.dispatch)).toBe(true);
  expect(view.state.doc.child(1).attrs.occurrenceId).toBe(occurrenceId);
  expect(redo(view.state, view.dispatch)).toBe(true);
  const reopened = await create(app.markdown());
  expect(reopened.view.state.doc.firstChild?.attrs).toEqual(original.attrs);
  expect(app.sessions.every(({ session }) => vi.mocked(session.drop).mock.calls.length === 0)).toBe(true);
});

it.each([
  "[Ссылка](https://example.com)",
  "[Аудио](/api/audio/../secret)",
  "[Аудио](/api/audio/not-a-uuid)",
  `До [Аудио](${href}) после`,
  `[Аудио](${href}?download=1)`,
])("does not promote an ordinary or malformed link: %s", async (source) => {
  const app = await create(source);
  expect(app.view.state.doc.firstChild?.type.name).toBe("paragraph");
  expect(app.sessions).toHaveLength(0);
});

it("keeps an unsaved empty picker transient, then stores the canonical link with stable occurrence identity", async () => {
  const app = await create();
  app.editor.editor.action((ctx) => runBlockInsert(ctx, "audio"));
  expect(app.markdown().trim()).toBe("");
  app.sessions[0]!.update({ src: href, phase: "ready" });
  app.persisted[0]!(href);
  expect(app.markdown()).toContain(href);
  expect(app.markdown().trim()).toMatch(/"kakdela-audio:[0-9a-f-]{36}"\)$/);
});

it.each(["desktop", "mobile"] as const)(
  "shows only relevant %s controls through recording and upload",
  async (experience) => {
    const app = await create("", true, experience);
    app.editor.editor.action((ctx) => runBlockInsert(ctx, "audio"));
    await waitFor(() => expect(app.root).toHaveTextContent("Запись до 3 часов · аудио или видео"));
    expect(app.root).toHaveTextContent("до 3 часов");
    const mock = app.sessions[0]!;
    mock.update({ phase: "requesting" });
    await waitFor(() => expect(app.root).toHaveTextContent("Подключаем микрофон"));
    expect(app.root.querySelector('[aria-label="Начать запись"]')).toBeNull();
    mock.update({ phase: "recording", elapsed: 134 });
    await waitFor(() => expect(app.root.querySelector("output")).toHaveTextContent("00:02:14"));
    expect(app.root.querySelector('[aria-label="Действия с аудио"]')).toBeNull();
    fireEvent.click(app.root.querySelector('[aria-label="Приостановить запись"]')!);
    expect(mock.session.pause).toHaveBeenCalledOnce();
    mock.update({ phase: "paused" });
    await waitFor(() => expect(app.root).toHaveTextContent("На паузе"));
    fireEvent.click(app.root.querySelector('[aria-label="Продолжить запись"]')!);
    expect(mock.session.resume).toHaveBeenCalledOnce();
    fireEvent.click(app.root.querySelector('[aria-label="Завершить запись"]')!);
    expect(mock.session.finish).toHaveBeenCalledOnce();
    mock.update({ phase: "uploading" });
    await waitFor(() => expect(app.root).toHaveTextContent("Сохраняем аудио"));
    expect(app.root.querySelector('[aria-label="Завершить запись"]')).toBeNull();
    mock.update({ phase: "ready", src: href });
    await waitFor(() => expect(app.root.querySelector(".kakdela-audio-player")).not.toBeNull());
    expect(app.root.querySelector(".kakdela-audio-heading")).toBeNull();
  },
);

it("keeps a failed local recording downloadable and retryable", async () => {
  const app = await create();
  app.editor.editor.action((ctx) => runBlockInsert(ctx, "audio"));
  const mock = app.sessions[0]!;
  mock.session.downloadDraft = vi.fn();
  mock.update({ phase: "upload-error", error: "Не удалось загрузить аудио", canDownloadDraft: true });
  await waitFor(() => expect(app.root).toHaveTextContent("Не удалось загрузить аудио"));
  expect(app.root.querySelector('[aria-label="Начать запись"]')).toBeNull();
  fireEvent.click([...app.root.querySelectorAll("button")].find((el) => el.textContent === "Скачать запись")!);
  expect(mock.session.downloadDraft).toHaveBeenCalledOnce();
  fireEvent.click([...app.root.querySelectorAll("button")].find((el) => el.textContent === "Повторить")!);
  expect(mock.session.retryUpload).toHaveBeenCalledOnce();
});

it("routes a native drop into the existing empty block and saves one managed audio link", async () => {
  const response = deferred<(typeof imported)[]>();
  invoke.mockReturnValueOnce(response.promise);
  const app = await create("", true, "desktop", [nativeDropTracking], true);
  app.editor.editor.action((ctx) => runBlockInsert(ctx, "audio"));
  const block = await within(app.root).findByRole("region", { name: "Аудиозапись" });
  const rawVideo = new File(["synthetic"], "capture.mp4", { type: "video/mp4" });
  const readBytes = vi.spyOn(rawVideo, "arrayBuffer");
  fireEvent.drop(block, { dataTransfer: { types: ["Files"], files: [rawVideo] } });
  expect(readBytes).not.toHaveBeenCalled();
  expect(invoke).not.toHaveBeenCalled();
  const ticket = { ticket: "native-ticket", x: 10, y: 10 };
  const oldHitTest = Object.getOwnPropertyDescriptor(document, "elementFromPoint");
  Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => block });
  try {
    const target = captureNativeDrop(app.view, ticket);
    expect(target).toEqual({ audioOnly: true, position: 0 });
    if (target?.audioOnly) dropIntoAudioBlock(app.view, target.position, ticket.ticket);
  } finally {
    Reflect.deleteProperty(document, "elementFromPoint");
    if (oldHitTest) Object.defineProperty(document, "elementFromPoint", oldHitTest);
  }
  expect(invoke).toHaveBeenCalledExactlyOnceWith("import_drop", {
    ticket: ticket.ticket,
    audioOnly: true,
    operation: expect.any(String),
  });
  expect(await within(block).findByRole("status")).toHaveTextContent("Импортируем аудио…");
  expect(app.markdown().trim()).toBe("");
  response.resolve([imported]);
  await waitFor(() => expect(app.markdown()).toContain(href));
  expect(app.view.state.doc.childCount).toBe(1);
  expect(app.view.state.doc.firstChild?.attrs.label).toBe("capture.m4a");
  expect(block.querySelector("video")).toBeNull();
  const reopened = await create(app.markdown());
  await waitFor(() => expect(reopened.root.querySelector("audio")).toHaveAttribute("src", assetUrl));
});

it("cancels picker import from its action, restores focus, and allows a second selection", async () => {
  setLanguage("en");
  const pending = deferred<(typeof imported)[]>();
  invoke.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(undefined).mockResolvedValueOnce([imported]);
  const app = await create("", true, "mobile", undefined, true);
  app.editor.editor.action((ctx) => runBlockInsert(ctx, "audio"));
  const ui = within(app.root);
  const choose = await ui.findByRole("button", { name: "Upload" });
  choose.focus();
  fireEvent.click(choose);
  const cancel = await ui.findByRole("button", { name: "Cancel import" });
  expect(cancel).toHaveFocus();
  expect(ui.getByRole("status")).toHaveTextContent("Importing audio…");
  const pick = invoke.mock.calls[0][1];
  expect(invoke).toHaveBeenNthCalledWith(1, "pick_attachments", { kind: "audio", operation: expect.any(String) });
  fireEvent.click(cancel);
  const retry = await ui.findByRole("button", { name: "Upload" });
  expect(retry).toHaveFocus();
  expect(invoke).toHaveBeenNthCalledWith(2, "cancel_audio_import", { operation: pick.operation });
  expect(app.markdown().trim()).toBe("");
  fireEvent.click(retry);
  pending.resolve([imported]);
  await waitFor(() => expect(app.markdown()).toContain(href));
  expect(invoke.mock.calls[2][1].operation).not.toBe(pick.operation);
  expect(app.view.state.doc.childCount).toBe(1);
});

it.each(["change", "remove"])("cancels an import after confirming a conflicting %s to the block", async (change) => {
  const pending = deferred<(typeof imported)[]>();
  invoke.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(undefined);
  const app = await create("", true, "desktop", undefined, true);
  app.editor.editor.action((ctx) => runBlockInsert(ctx, "audio"));
  fireEvent.click(await within(app.root).findByRole("button", { name: "Загрузить" }));
  const { view } = app;
  const before = view.state.doc;
  view.dispatch(
    change === "remove"
      ? view.state.tr.delete(0, before.firstChild!.nodeSize)
      : view.state.tr.setNodeAttribute(0, "label", "Другое"),
  );
  expect(view.state.doc).toBe(before);
  const prompt = await within(document.body).findByRole("alertdialog", { name: "Отменить импорт аудио?" });
  fireEvent.click(within(prompt).getByRole("button", { name: "Отменить импорт" }));
  await waitFor(() => expect(view.state.doc).not.toBe(before));
  expect(invoke).toHaveBeenNthCalledWith(2, "cancel_audio_import", { operation: invoke.mock.calls[0][1].operation });
  pending.resolve([imported]);
  await pending.promise;
  expect(app.markdown().trim()).toBe("");
});

it("keeps a native replacement attached to the same block through unrelated edits", async () => {
  const pending = deferred<(typeof imported)[]>();
  invoke.mockReturnValueOnce(pending.promise);
  const old = "/api/audio/22222222-2222-4222-8222-222222222222";
  const app = await create(`[Старая запись](${old})`, true, "desktop", undefined, true);
  await openAudioMenu(app.root);
  fireEvent.click(within(document.body).getByRole("menuitem", { name: "Заменить файл" }));
  expect(app.markdown()).toContain(old);
  const { view } = app;
  view.dispatch(
    view.state.tr.insert(0, view.state.schema.nodes.paragraph!.create(null, view.state.schema.text("Before"))),
  );
  pending.resolve([imported]);
  await waitFor(() => expect(app.markdown()).toContain(href));
  expect(app.markdown()).toMatch(/^Before/);
  expect(app.markdown()).not.toContain(old);
  expect(view.state.doc.child(1).attrs.src).toBe(href);
  expect(app.root.querySelectorAll(".kakdela-audio")).toHaveLength(1);
});

it("clears a playback failure after successful retry without changing the saved audio", async () => {
  const app = await create(markdown);
  const media = await waitFor(() => {
    const audio = app.root.querySelector("audio");
    expect(audio).not.toBeNull();
    return audio!;
  });
  fireEvent.error(media);
  await waitFor(() => expect(within(app.root).getByRole("alert")).toHaveTextContent("Не удалось воспроизвести аудио"));
  fireEvent.play(media);
  await waitFor(() => expect(within(app.root).queryByRole("alert")).toBeNull());
  expect(media).toHaveAttribute("src", assetUrl);
  expect(app.markdown().trim()).toBe(markdown);
});

it("plays and downloads existing audio after Premium expires and removes the whole block with a normal transaction", async () => {
  const app = await create(markdown, false);
  await waitFor(() => expect(app.root.querySelector("audio")).not.toBeNull());
  expect(app.root.querySelector("audio")).toHaveAttribute("src", assetUrl);
  await openAudioMenu(app.root);
  await waitFor(() => expect(document.querySelector('[aria-label="Скачать аудио"]')).not.toBeNull());
  fireEvent.click(document.querySelector('[aria-label="Скачать аудио"]')!);
  await waitFor(() => expect(local.exportAttachment).toHaveBeenCalledWith(id));
  await waitFor(() => expect(document.querySelector('[role="menu"]')).toBeNull());
  const media = app.root.querySelector("audio")!;
  Object.defineProperty(media, "duration", { configurable: true, value: 120 });
  fireEvent.loadedMetadata(media);
  const seek = app.root.querySelector<HTMLElement>('[role="slider"][aria-label="Позиция воспроизведения"]')!;
  await waitFor(() => expect(seek).toHaveAttribute("aria-valuemax", "120"));
  expect(seek).not.toBeDisabled();
  seek.focus();
  fireEvent.keyDown(seek, { key: "End" });
  await waitFor(() => expect(seek).toHaveAttribute("aria-valuenow", "120"));
  expect(media.currentTime).toBe(120);
  await openAudioMenu(app.root);
  fireEvent.click(document.querySelector('[role="menuitem"][data-variant="destructive"]')!);
  expect(app.markdown().trim()).toBe("");
});

it.each(["desktop", "mobile"] as const)(
  "cycles %s playback speed on the same audio without seeking or toggling playback",
  async (experience) => {
    const app = await create(markdown, true, experience);
    const media = await waitFor(() => {
      const element = app.root.querySelector("audio");
      expect(element).not.toBeNull();
      return element!;
    });
    const play = vi.spyOn(media, "play").mockResolvedValue();
    const pause = vi.spyOn(media, "pause").mockImplementation(() => {});
    media.currentTime = 23;
    Object.defineProperty(media, "duration", { configurable: true, value: 120 });
    fireEvent.loadedMetadata(media);
    fireEvent.timeUpdate(media);
    fireEvent.play(media);
    await waitFor(() => expect(app.root.querySelector(".kakdela-audio-time")).toHaveTextContent("00:23 / 02:00"));
    const speed = app.root.querySelector<HTMLButtonElement>(".kakdela-audio-speed")!;
    expect(speed).toHaveTextContent("1×");
    expect(speed).not.toHaveAttribute("aria-haspopup");

    for (const [rate, label] of [
      [1.5, "1,5×"],
      [2, "2×"],
      [0.5, "0,5×"],
      [1, "1×"],
      [1.5, "1,5×"],
    ] as const) {
      fireEvent.click(speed);
      await waitFor(() => expect(speed).toHaveTextContent(label));
      expect(media.playbackRate).toBe(rate);
      expect(app.root.querySelector("audio")).toBe(media);
      expect(media.currentTime).toBe(23);
      expect(app.root.querySelector(".kakdela-audio-time")).toHaveTextContent("00:23 / 02:00");
      expect(app.root.querySelector('[aria-label="Приостановить воспроизведение"]')).not.toBeNull();
      expect(document.querySelector('[role="menuitemradio"]')).toBeNull();
    }
    expect(play).not.toHaveBeenCalled();
    expect(pause).not.toHaveBeenCalled();
    expect(app.markdown().trim()).toBe(markdown);
  },
);

it("removes only the audio reference and keeps an empty reusable block", async () => {
  const app = await create(markdown);
  await waitFor(() => expect(app.root.querySelector('[aria-label="Действия с аудио"]')).not.toBeNull());
  await openAudioMenu(app.root);
  await waitFor(() => expect(document.querySelector('[role="menuitem"]')).not.toBeNull());
  fireEvent.click(
    [...document.querySelectorAll('[role="menuitem"]')].find((el) => el.textContent?.includes("Убрать файл"))!,
  );
  expect(app.markdown().trim()).toBe("");
  expect(app.view.state.doc.firstChild?.type.name).toBe("audio-block");
  await waitFor(() => expect(app.root.querySelector('[aria-label="Начать запись"]')).not.toBeNull());
});

it("replaces a saved audio reference through the same upload session", async () => {
  const app = await create(markdown);
  await waitFor(() => expect(app.root.querySelector('[aria-label="Действия с аудио"]')).not.toBeNull());
  await openAudioMenu(app.root);
  await waitFor(() => expect(document.querySelector('[role="menuitem"]')).not.toBeNull());
  fireEvent.click(
    [...document.querySelectorAll('[role="menuitem"]')].find((el) => el.textContent?.includes("Заменить файл"))!,
  );
  expect(app.sessions[0]!.session.pick).toHaveBeenCalledOnce();
  expect(app.markdown().trim()).toBe(markdown);
});

it("follows the first CommonMark definition even when a later duplicate is managed audio", async () => {
  const ordinary = await create(`[Голос][a]\n\n[a]: https://example.com\n[a]: ${href}`);
  expect(ordinary.view.state.doc.firstChild?.type.name).toBe("paragraph");
  const managed = await create(`[Голос][a]\n\n[a]: ${href}\n[a]: https://example.com`);
  expect(managed.view.state.doc.firstChild?.type.name).toBe("audio-block");
});

it("protects an unsaved recording from block drag while allowing harmless text insertion above it", async () => {
  const app = await create(markdown);
  const discard = vi.fn(() => false);
  app.sessions[0]!.session.confirmDiscard = discard;
  const original = app.view.state.doc;
  const paragraph = app.view.state.schema.nodes.paragraph!.create(null, app.view.state.schema.text("Выше"));
  app.view.dispatch(app.view.state.tr.insert(0, paragraph));
  expect(discard).not.toHaveBeenCalled();
  const audio = app.view.state.doc.nodeAt(paragraph.nodeSize)!;
  const transaction = app.view.state.tr
    .delete(paragraph.nodeSize, paragraph.nodeSize + audio.nodeSize)
    .insert(0, audio);
  app.view.dispatch(transaction);
  expect(discard).toHaveBeenCalledOnce();
  expect(app.view.state.doc.firstChild?.textContent).toBe("Выше");
  expect(app.view.state.doc.lastChild?.attrs.src ?? original.firstChild?.attrs.src).toBe(href);
});

it("does not replay a pending discard against an edited document", async () => {
  const app = await create(markdown);
  const confirm = vi.fn((_retry: () => void) => false);
  app.sessions[0]!.session.confirmDiscard = confirm;
  const original = app.view.state.doc;
  app.view.dispatch(app.view.state.tr.delete(0, original.firstChild!.nodeSize));
  expect(app.view.state.doc).toBe(original);
  const paragraph = app.view.state.schema.nodes.paragraph!.create(null, app.view.state.schema.text("Keep"));
  app.view.dispatch(app.view.state.tr.insert(0, paragraph));
  const edited = app.view.state.doc;
  confirm.mock.calls[0]![0]();
  expect(app.view.state.doc).toBe(edited);
  expect(app.markdown()).toContain(href);
});

it("confirms each draft once when removing two audio blocks together", async () => {
  const app = await create(markdown + "\n\n" + markdown);
  const prompts: Array<() => void> = [];
  expect(app.sessions).toHaveLength(2);
  for (const entry of app.sessions)
    entry.session.confirmDiscard = (retry) => {
      prompts.push(retry);
      return false;
    };
  const original = app.view.state.doc;
  app.view.dispatch(app.view.state.tr.delete(0, original.content.size));
  expect(prompts).toHaveLength(1);
  prompts[0]!();
  expect(app.view.state.doc).toBe(original);
  expect(prompts).toHaveLength(2);
  prompts[1]!();
  expect(prompts).toHaveLength(2);
  expect(app.markdown()).not.toContain(href);
});

it("updates live readonly controls and rejects a late upload without changing persisted Markdown", async () => {
  const app = await create();
  app.editor.editor.action((ctx) => runBlockInsert(ctx, "audio"));
  await waitFor(() => expect(app.root.querySelector('[aria-label="Начать запись"]')).not.toBeNull());
  const before = app.markdown();
  app.editor.setReadonly(true);
  await waitFor(() => expect(app.root.querySelector('[aria-label="Начать запись"]')).toBeNull());
  fireEvent.drop(app.root.querySelector(".kakdela-audio")!, {
    dataTransfer: { types: ["Files"], files: [new File(["audio"], "a.wav", { type: "audio/wav" })] },
  });
  expect(app.sessions[0]!.session.drop).not.toHaveBeenCalled();
  app.sessions[0]!.update({ src: href, phase: "ready" });
  expect(app.persisted[0]!(href)).toBe(false);
  expect(app.markdown()).toBe(before);
  app.editor.setReadonly(false);
  expect(app.persisted[0]!(href)).toBe(true);
  expect(app.markdown()).toContain(href);
  expect(app.markdown().trim()).toMatch(/"kakdela-audio:[0-9a-f-]{36}"\)$/);
});

it("flushes a recorded fragment, applies the native audio link through ProseMirror and discards the draft", async () => {
  class Capture {
    static isTypeSupported = () => true;
    readonly mimeType = "audio/mp4";
    state = "inactive";
    ondataavailable?: (event: { data: Blob }) => void;
    onstop?: () => void;

    start() {
      this.state = "recording";
    }
    stop() {
      this.state = "inactive";
      queueMicrotask(() => {
        this.ondataavailable?.({ data: new Blob(["synthetic"], { type: this.mimeType }) });
        this.onstop?.();
      });
    }
  }
  const stop = vi.fn();
  const capture = vi.fn(async () => ({ getTracks: () => [{ stop }] }));
  const originalRecorder = globalThis.MediaRecorder;
  const originalDevices = Object.getOwnPropertyDescriptor(navigator, "mediaDevices");
  globalThis.MediaRecorder = Capture as unknown as typeof MediaRecorder;
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: capture } });
  const commands: string[] = [];
  invoke.mockImplementation(async (command: string) => {
    commands.push(command);
    if (command === "begin_recording") return id;
    if (command === "save_recording") return imported;
  });
  try {
    const app = await create("", true, "desktop", undefined, true);
    app.editor.editor.action((ctx) => runBlockInsert(ctx, "audio"));
    const record = await within(app.root).findByRole("button", { name: "Начать запись" });
    record.focus();
    fireEvent.click(record);
    expect(capture).toHaveBeenCalledOnce();
    const finish = await within(app.root).findByRole("button", { name: "Завершить запись" });
    expect(app.root.querySelector("output")?.textContent).toBe("00:00:00");
    finish.focus();
    fireEvent.click(finish);
    await waitFor(() => {
      expect(app.view.state.doc.firstChild?.attrs.src).toBe(href);
      expect(app.root.querySelector(".kakdela-audio-player")).not.toBeNull();
      expect(app.root.contains(document.activeElement)).toBe(true);
    });
    expect(commands).toEqual(["begin_recording", "append_recording", "save_recording", "discard_recording"]);
    expect(stop).toHaveBeenCalledOnce();
  } finally {
    Reflect.deleteProperty(navigator, "mediaDevices");
    if (originalDevices) Object.defineProperty(navigator, "mediaDevices", originalDevices);
    if (originalRecorder === undefined) Reflect.deleteProperty(globalThis, "MediaRecorder");
    else globalThis.MediaRecorder = originalRecorder;
  }
});
