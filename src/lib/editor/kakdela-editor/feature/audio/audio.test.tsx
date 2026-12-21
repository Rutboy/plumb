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

const assetUrl = "http://asset.localhost/recording.webm";
vi.mock("@/platform", async (load) => ({
  ...(await load<typeof import("@/platform")>()),
  attachmentUrl: async () => assetUrl,
  local: { exportAttachment: vi.fn(async () => true) },
}));

const id = "11111111-1111-4111-8111-111111111111";

const href = `/api/audio/${id}`;

const markdown = `[Аудиозапись](${href})`;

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
    upload: vi.fn(async () => {}),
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

async function openAudioMenu(root: HTMLElement) {
  const trigger = root.querySelector('[aria-label="Действия с аудио"]')!;
  fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: "mouse" });
  await waitFor(() => expect(document.querySelector('[role="menu"]')).not.toBeNull());
}

async function create(
  markdown = "",
  canCreate = true,
  experience: "desktop" | "mobile" = "desktop",
  extensions?: KakDelaEditorConfig["extensions"],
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
    audio: {
      canCreate: () => canCreate,
      onEntitlementRequired: required,
      createSession(src, onPersisted) {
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
  expect(app.sessions.every(({ session }) => vi.mocked(session.upload).mock.calls.length === 0)).toBe(true);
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
    await waitFor(() => expect(app.root).toHaveTextContent("Запись до 3 часов · аудиофайл"));
    expect(app.root).toHaveTextContent("до 3 часов");
    const mock = app.sessions[0]!;
    mock.update({ phase: "requesting" });
    await waitFor(() => expect(app.root).toHaveTextContent("Подключаем микрофон"));
    expect(app.root.querySelector('[aria-label="Начать запись"]')).toBeNull();
    mock.update({ phase: "recording", elapsed: 134 });
    await waitFor(() => expect(app.root.querySelector("output")).toHaveTextContent("02:14"));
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
  mock.update({ phase: "upload-error", error: "Не удалось загрузить аудио" });
  await waitFor(() => expect(app.root).toHaveTextContent("Не удалось загрузить аудио"));
  expect(app.root.querySelector('[aria-label="Начать запись"]')).toBeNull();
  fireEvent.click([...app.root.querySelectorAll("button")].find((el) => el.textContent === "Скачать запись")!);
  expect(mock.session.downloadDraft).toHaveBeenCalledOnce();
  fireEvent.click([...app.root.querySelectorAll("button")].find((el) => el.textContent === "Повторить")!);
  expect(mock.session.retryUpload).toHaveBeenCalledOnce();
});

it("accepts a dropped audio file in the empty block", async () => {
  const app = await create();
  app.editor.editor.action((ctx) => runBlockInsert(ctx, "audio"));
  await waitFor(() => expect(app.root.querySelector(".kakdela-audio")).not.toBeNull());
  const file = new File(["recording"], "meeting.wav", { type: "audio/wav" });
  fireEvent.drop(app.root.querySelector(".kakdela-audio")!, { dataTransfer: { files: [file], types: ["Files"] } });
  expect(app.sessions[0]!.session.upload).toHaveBeenCalledWith(file);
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
  expect(app.sessions[0]!.session.upload).not.toHaveBeenCalled();
  app.sessions[0]!.update({ src: href, phase: "ready" });
  expect(app.persisted[0]!(href)).toBe(false);
  expect(app.markdown()).toBe(before);
  app.editor.setReadonly(false);
  expect(app.persisted[0]!(href)).toBe(true);
  expect(app.markdown()).toContain(href);
  expect(app.markdown().trim()).toMatch(/"kakdela-audio:[0-9a-f-]{36}"\)$/);
});
