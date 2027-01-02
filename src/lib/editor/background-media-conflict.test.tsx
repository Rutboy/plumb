import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import type { Attachment, Note, Snapshot } from "@/model";
import { NoteView } from "@/note-view";
import { setLanguage } from "@/i18n";
import { local } from "@/platform";
import { KakDelaEditor } from "./kakdela-editor/editor";
import { runBlockInsert } from "./kakdela-editor/commands/block";
import { BackgroundMediaStatus, mediaSourcesActive, NoteMediaSlot, NoteMediaStage } from "./background-media";

vi.mock("@/components/journal/shared/journal-controller", () => ({
  useJournalController: () => ({}),
}));
vi.mock("./native-file-drop", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./native-file-drop")>();
  const captureNativeDrop: typeof actual.captureNativeDrop = (view, { ticket }) => {
    const position = view.state.doc.content.size;
    return {
      audioOnly: false,
      block: { id: ticket, kind: "file", from: position, to: position },
      image: { id: ticket, kind: "images", from: position, to: position },
      widget: undefined,
    };
  };
  return { ...actual, captureNativeDrop };
});

beforeEach(() => {
  setLanguage("en");
  Object.defineProperty(Range.prototype, "getClientRects", {
    configurable: true,
    value: () => [],
  });
  Object.defineProperty(Range.prototype, "getBoundingClientRect", {
    configurable: true,
    value: () => new DOMRect(),
  });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});
afterEach(async () => {
  cleanup();
  await Promise.resolve();
  Reflect.deleteProperty(Range.prototype, "getClientRects");
  Reflect.deleteProperty(Range.prototype, "getBoundingClientRect");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const original: Note = {
  id: "original",
  title: "Original",
  markdown: "Original text",
  revision: 1,
  updatedAt: "",
  area: "notes",
  deletedAt: null,
  day: null,
  folderId: null,
};
const file: Attachment = {
  id: "00000000-0000-4000-8000-000000000001",
  filename: "receipt.pdf",
  name: "receipt.pdf",
  size: 12,
  kind: "file",
};

async function mountNote(note: Note, ensureNote?: () => Promise<string>) {
  const guard: ComponentProps<typeof NoteView>["guard"] = { current: undefined };
  const dropFiles: ComponentProps<typeof NoteView>["dropFiles"] = { current: undefined };
  const onRecovered = vi.fn();
  const panel = (source?: Note) => (
    <NoteMediaStage>
      <BackgroundMediaStatus language="en" navigate={vi.fn()} canNavigate={() => Boolean(source)} />
      {source ? (
        <NoteMediaSlot source={{ workspace: "workspace-a", id: source.id, day: source.day, title: source.title }}>
          {(paused) => (
            <NoteView
              note={source}
              workspace="workspace-a"
              language="en"
              paused={paused}
              draft={source.id === note.id && Boolean(ensureNote)}
              ensureNote={source.id === note.id ? ensureNote : undefined}
              folders={[]}
              references={[]}
              notes={[source]}
              guard={guard}
              dropFiles={dropFiles}
              onSaved={vi.fn()}
              onRecovered={onRecovered}
              onOpen={vi.fn()}
              onOpenDay={vi.fn()}
              onCreateWikiNote={vi.fn()}
              onSymbol={vi.fn()}
              onInternalLink={vi.fn()}
              onAction={vi.fn()}
              onError={vi.fn()}
            />
          )}
        </NoteMediaSlot>
      ) : (
        <main>Other workspace</main>
      )}
    </NoteMediaStage>
  );
  const mounted = render(panel(note));
  await waitFor(() => expect(mounted.container.querySelector('[data-editor-state="ready"]')).toBeTruthy());
  return { mounted, panel, onRecovered, guard, dropFiles };
}

const banner = () => screen.queryByRole("region", { name: "Media imports" });

async function insertBlock(kind: "audio" | "file") {
  const editor = vi.spyOn(KakDelaEditor.prototype, "editor", "get");
  const result = await mountNote({ ...original, markdown: "" });
  const instance: KakDelaEditor["editor"] = editor.mock.results.at(-1)!.value;
  await act(async () => {
    instance.action((ctx) => runBlockInsert(ctx, kind));
  });
  return result;
}

it("keeps repeated audio picker dismissals out of the media banner", async () => {
  const pick = vi.spyOn(local, "pickAttachments");
  const { mounted, panel } = await insertBlock("audio");
  for (let attempt = 0; attempt < 3; attempt++) {
    let dismiss!: (files: Attachment[]) => void;
    const pending = new Promise<Attachment[]>((resolve) => {
      dismiss = resolve;
    });
    pick.mockReturnValueOnce(pending);
    fireEvent.click(await screen.findByRole("button", { name: "Upload" }));
    expect(await screen.findByRole("button", { name: "Cancel import" })).toBeVisible();
    expect(mediaSourcesActive()).toBe(true);
    expect(banner()).toBeNull();
    await act(async () => dismiss([]));
    expect(mediaSourcesActive()).toBe(false);
    expect(banner()).toBeNull();
  }
  mounted.rerender(panel());
  expect(banner()).toBeNull();
});

it("keeps file block cancellation and a subsequent successful selection in the note", async () => {
  let finish!: (item: Attachment) => void;
  const pending = new Promise<Attachment>((resolve) => {
    finish = resolve;
  });
  vi.spyOn(local, "putFile").mockReturnValueOnce(pending).mockResolvedValue(file);
  const save = vi.spyOn(local, "saveNote").mockResolvedValue(2);
  const { mounted } = await insertBlock("file");
  const editor = mounted.container.querySelector<HTMLElement>(".ProseMirror")!;
  const files = [new File(["synthetic"], file.name)];
  const choose = () => fireEvent.change(editor.querySelector('input[type="file"]')!, { target: { files } });
  choose();
  const cancel = await within(editor).findByRole("button", { name: "Cancel" });
  expect(banner()).toBeNull();
  fireEvent.click(cancel);
  expect(mediaSourcesActive()).toBe(true);
  await act(async () => finish(file));
  expect(mediaSourcesActive()).toBe(false);
  expect(banner()).toBeNull();
  choose();
  await within(editor).findByTitle(file.name);
  await waitFor(() => expect(mediaSourcesActive()).toBe(false));
  expect(save.mock.calls.at(-1)?.[1].markdown).toContain(`/api/note-files/${file.id}`);
  expect(banner()).toBeNull();
});

async function parkWithPendingImport(note = original, ensureNote?: () => Promise<string>, replacement?: Note) {
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("Test profile denies writes", "SecurityError");
  });
  let finishImport!: (files: Attachment[]) => void;
  const importPending = new Promise<Attachment[]>((resolve) => {
    finishImport = resolve;
  });
  vi.spyOn(local, "importDrop").mockReturnValue(importPending);
  const { mounted, panel, onRecovered, guard, dropFiles } = await mountNote(note, ensureNote);
  act(() => dropFiles.current?.({ ticket: "native-file", x: 0, y: 0 }));
  expect(mediaSourcesActive()).toBe(true);
  expect(await guard.current?.("navigation")).toBe(true);
  mounted.rerender(panel(replacement));
  await act(async () => finishImport([file]));
  await screen.findByText("Could not save to the original note.");
  return { mounted, panel, onRecovered };
}

it("preserves a parked revision conflict without localStorage until the editor saves the draft to history", async () => {
  const updated = { ...original, revision: 2, markdown: "Another writer's text" };
  vi.spyOn(local, "readVersion").mockResolvedValue(updated);
  vi.spyOn(local, "saveNote").mockRejectedValue("conflict");
  const keepSaved = vi.spyOn(local, "keepSaved").mockResolvedValue(4);
  const { mounted, panel } = await parkWithPendingImport();
  expect(mediaSourcesActive()).toBe(true);
  expect(screen.queryByRole("button", { name: "Close" })).toBeNull();
  expect(screen.queryByRole("alertdialog")).toBeNull();
  mounted.rerender(panel(updated));
  const decision = await screen.findByRole("button", { name: "Keep saved version" });
  await waitFor(() => expect(decision).not.toBeDisabled());
  expect((screen.getByLabelText("Local version text") as HTMLTextAreaElement).value).toContain(file.name);
  fireEvent.click(decision);
  await screen.findByText("Draft kept in note history");
  expect(keepSaved).toHaveBeenCalledOnce();
  expect(keepSaved.mock.calls[0]?.[2].markdown).toContain(file.name);
  expect(mediaSourcesActive()).toBe(false);
  expect(screen.queryByRole("alertdialog")).toBeNull();
});

it("retains a failed save without localStorage and retries only the note write", async () => {
  const save = vi.spyOn(local, "saveNote").mockRejectedValueOnce("file").mockResolvedValue(2);
  const { mounted } = await parkWithPendingImport();
  expect(mediaSourcesActive()).toBe(true);
  expect(screen.queryByRole("button", { name: "Close" })).toBeNull();
  expect(mounted.container.querySelector('[data-editor-state="ready"]')).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await screen.findByText("File added");
  expect(local.importDrop).toHaveBeenCalledOnce();
  expect(save).toHaveBeenCalledTimes(2);
  expect(save.mock.calls[0]?.[1]).toEqual(save.mock.calls[1]?.[1]);
  expect(mediaSourcesActive()).toBe(false);
});

it.each(["deleted", "day-already-exists"] as const)(
  "never saves to a replacement note and creates one copy only when asked (%s)",
  async (kind) => {
    const save = vi.spyOn(local, "saveNote").mockRejectedValue("missing");
    const read = vi.spyOn(local, "readVersion").mockResolvedValue(undefined);
    const recover = vi.spyOn(local, "recoverCopy").mockResolvedValue(undefined);
    vi.spyOn(local, "snapshot").mockImplementation(async () => {
      const [, id, draft] = recover.mock.calls[0]!;
      return {
        notes: [{ ...original, ...draft, id, revision: 1 }],
        folders: [],
        references: [],
        calendars: [],
        events: [],
      } satisfies Snapshot;
    });
    const draft = { ...original, id: "draft", day: "2026-03-19", revision: 0 };
    const ensureNote = vi.fn(async () => "replacement-note");
    const sameDay = { ...original, day: draft.day };
    const replacement = { ...sameDay, id: "replacement-note", title: "Replacement" };
    const { onRecovered, mounted } =
      kind === "deleted"
        ? await parkWithPendingImport(sameDay, undefined, replacement)
        : await parkWithPendingImport(draft, ensureNote);
    expect(mediaSourcesActive()).toBe(true);
    expect(recover).not.toHaveBeenCalled();
    if (kind === "deleted") {
      expect(save).toHaveBeenCalledOnce();
      expect(save.mock.calls[0]?.[1].id).toBe(original.id);
      expect(read).toHaveBeenCalledWith("workspace-a", original.id);
    } else {
      expect(ensureNote).toHaveBeenCalledOnce();
      expect(save).not.toHaveBeenCalled();
    }
    fireEvent.click(screen.getByRole("button", { name: "Save a copy" }));
    await screen.findByText("Draft saved as a copy");
    expect(recover).toHaveBeenCalledOnce();
    expect(recover.mock.calls[0]?.[2].markdown).toContain(file.name);
    expect(onRecovered).not.toHaveBeenCalled();
    if (kind === "deleted")
      expect(mounted.container.querySelector<HTMLTextAreaElement>("textarea.regular-note-title-input")?.value).toBe(
        "Replacement",
      );
    else expect(screen.getByText("Other workspace")).toBeVisible();
    expect(mediaSourcesActive()).toBe(false);
  },
);
