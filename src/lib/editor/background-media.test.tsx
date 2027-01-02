import { act, type ReactNode, StrictMode, useEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  BackgroundMediaStatus,
  mediaSourcesActive,
  type NoteMediaSource,
  NoteMediaSlot,
  NoteMediaStage,
  useNoteMedia,
} from "./background-media";

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

it("preserves the original editor through note and workspace changes, with activity until save finishes", async () => {
  const first = { workspace: "work", id: "same-id", title: "Original" };
  const second = { workspace: "personal", id: "same-id", title: "Other space" };
  const navigate = vi.fn();
  const removed = vi.fn();
  let save!: () => void;
  let done!: () => void;
  function Editor({ source, paused }: { source: NoteMediaSource; paused: boolean }) {
    const media = useNoteMedia()!;
    const [instance] = useState(() => crypto.randomUUID());
    useEffect(() => () => removed(instance), [instance]);
    return (
      <div data-editor={source.workspace} data-instance={instance} data-paused={paused}>
        <input aria-label={source.title} defaultValue="Initial text" />
        <button
          type="button"
          onClick={() => {
            const update = media.begin({ phase: "importing", inline: true, label: "source.pdf" });
            save = () => update({ phase: "saving" });
            done = () => update({ phase: "done" });
          }}
        >
          Import
        </button>
      </div>
    );
  }
  const panel = (source?: NoteMediaSource, layout: "journal" | "peek" = "journal"): ReactNode => (
    <StrictMode>
      <NoteMediaStage>
        <BackgroundMediaStatus language="en" navigate={navigate} />
        <div key={layout} data-layout={layout}>
          {source && (
            <NoteMediaSlot source={source}>{(paused) => <Editor source={source} paused={paused} />}</NoteMediaSlot>
          )}
        </div>
      </NoteMediaStage>
    </StrictMode>
  );
  await act(async () => root.render(panel(first)));
  const original = host.querySelector<HTMLElement>('[data-editor="work"]')!;
  const input = original.querySelector("input")!;
  input.value = "Edited while importing";
  await act(async () => original.querySelector("button")!.click());
  expect(mediaSourcesActive()).toBe(true);
  expect(host.querySelector("section")).toBeNull();

  await act(async () => root.render(panel(second, "journal")));
  expect(original.isConnected).toBe(false);
  expect(host.querySelector('[data-editor="work"]')).toBeNull();
  expect(original.dataset.paused).toBe("true");
  expect(host.querySelector<HTMLInputElement>('[data-editor="personal"] input')?.value).toBe("Initial text");
  expect(host.textContent).toContain("Original");
  expect(host.textContent).toContain("source.pdf");
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Open note: Original"]')!.click());
  expect(navigate).toHaveBeenCalledWith(first);

  await act(async () => root.render(panel(first, "peek")));
  expect(host.querySelector('[data-editor="work"]')).toBe(original);
  expect(input.value).toBe("Edited while importing");
  expect(original.dataset.paused).toBe("false");
  expect(host.querySelector("section")).toBeNull();
  await act(async () => root.render(panel(second, "peek")));
  await act(async () => save());
  expect(mediaSourcesActive()).toBe(true);
  expect(host.textContent).toContain("Saving to the original note");
  await act(async () => done());
  expect(mediaSourcesActive()).toBe(false);
  expect(host.textContent).toContain("File added");
  expect(removed).toHaveBeenCalledWith(original.dataset.instance);
});

it("keeps a journal draft under its original identifier and never attaches it to a new note for the same day", async () => {
  const source = { workspace: "work", id: "draft", day: "2026-03-19" };
  const panel = (id: string, title?: string) => (
    <NoteMediaStage>
      <NoteMediaSlot source={{ ...source, id, title }}>{() => <input aria-label="Journal text" />}</NoteMediaSlot>
    </NoteMediaStage>
  );
  await act(async () => root.render(panel(source.id)));
  const input = host.querySelector("input")!;
  input.value = "Unsent text";
  await act(async () => root.render(panel("draft", "Saved")));
  expect(host.querySelector("input")).toBe(input);
  expect(input.value).toBe("Unsent text");
  await act(async () => root.render(panel("another-note", "Replacement")));
  expect(host.querySelector("input")).not.toBe(input);
  expect(host.querySelector("input")?.value).toBe("");
});

it("keeps a cancelled native transfer active until the transport acknowledges it", async () => {
  let settle!: () => void;
  const source = { workspace: "work", id: "original" };
  function Editor() {
    const media = useNoteMedia()!;
    return (
      <button
        type="button"
        onClick={() => {
          const update = media.begin({
            phase: "importing",
            cancel: () => {
              update({ phase: "importing" });
            },
          });
          settle = () => update({ phase: "cancelled" });
        }}
      >
        Start
      </button>
    );
  }
  const panel = (attached: boolean) => (
    <NoteMediaStage>
      <BackgroundMediaStatus language="en" navigate={vi.fn()} canNavigate={() => false} />
      {attached && <NoteMediaSlot source={source}>{() => <Editor />}</NoteMediaSlot>}
    </NoteMediaStage>
  );
  await act(async () => root.render(panel(true)));
  await act(async () => [...host.querySelectorAll("button")].find((button) => button.textContent === "Start")?.click());
  await act(async () => root.render(panel(false)));
  await act(async () =>
    [...host.querySelectorAll("button")].find((button) => button.textContent === "Cancel")?.click(),
  );
  expect(mediaSourcesActive()).toBe(true);
  expect(host.querySelectorAll("button")).toHaveLength(0);
  await act(async () => settle());
  expect(mediaSourcesActive()).toBe(false);
  expect(host.textContent).toContain("Import cancelled");
});
