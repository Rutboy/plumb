import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { setLanguage } from "@/i18n";
import type { SpeechSettings } from "@/lib/ai/types";
import type { ChatDocumentDTO } from "@/lib/client/ai-chat";
import type { AudioJob } from "@/lib/editor/kakdela-editor";
import { aiPlatform } from "@/platform";
import { ChatDocumentDetails } from "./chat-documents";

const ready: SpeechSettings = {
  provider: "TINYASR",
  language: "auto",
  ready: true,
  hasKey: false,
  vaultError: false,
  model: { status: "installed", totalBytes: 39_215_808, downloadedBytes: 39_215_808, error: null },
};
const clip: ChatDocumentDTO = {
  id: "first",
  version: "v1",
  name: "A.mp4",
  format: "MP4",
  byteSize: 20_000,
  status: "READY",
  media: true,
  generated: false,
  canDownload: false,
};
const result: AudioJob = {
  id: "job",
  run: "run",
  status: "done",
  provider: "TINYASR",
  total: 1,
  completed: 1,
  result: "The caption",
};
const props = { mode: "draft", conversationId: "one", openSpeechSettings: vi.fn(), onClose: vi.fn() } as const;

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("waits for the visible speech provider before allowing a file to be sent", async () => {
  setLanguage("en");
  let resolveSettings!: (value: SpeechSettings) => void;
  vi.spyOn(aiPlatform, "speechSettings")
    .mockResolvedValue(ready)
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSettings = resolve;
        }),
    );
  const file = vi.spyOn(aiPlatform, "speechFile").mockResolvedValue(null);
  render(<ChatDocumentDetails {...props} document={clip} />);
  const button = await screen.findByRole("button", { name: "Transcribe audio track" });
  expect(button).toBeDisabled();
  fireEvent.click(button);
  expect(file.mock.calls.every(([command]) => command.action === "read")).toBe(true);
  await act(async () => resolveSettings(ready));
  expect(button).toBeEnabled();
  fireEvent.click(button);
  await waitFor(() => expect(file).toHaveBeenCalledWith(expect.objectContaining({ action: "start" })));
  expect(screen.queryByRole("alert")).toBeNull();
});

it("retries unavailable settings without losing access to an existing job", async () => {
  setLanguage("en");
  vi.spyOn(aiPlatform, "speechSettings").mockRejectedValueOnce("STORAGE").mockResolvedValue(ready);
  vi.spyOn(aiPlatform, "speechFile").mockResolvedValue({ ...result, status: "paused" });
  render(<ChatDocumentDetails {...props} document={clip} />);
  expect(await screen.findByText("The caption")).toBeVisible();
  const resume = screen.getByRole("button", { name: "Resume transcription" });
  expect(resume).toBeDisabled();
  fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
  await waitFor(() => expect(resume).toBeEnabled());
});

it("starts video transcription through the file action and keeps the text after reopening", async () => {
  setLanguage("en");
  vi.spyOn(aiPlatform, "speechSettings").mockResolvedValue(ready);
  let saved: AudioJob | null = null;
  const file = vi.spyOn(aiPlatform, "speechFile").mockImplementation(async (command) => {
    if (command.action === "start") saved = result;
    return saved;
  });
  const view = render(<ChatDocumentDetails {...props} document={clip} />);
  const button = await screen.findByRole("button", { name: "Transcribe audio track" });
  expect(file.mock.calls.every(([command]) => command.action === "read")).toBe(true);
  fireEvent.click(button);
  await screen.findByRole("region", { name: "Transcript text" });
  expect(file).toHaveBeenCalledWith(
    expect.objectContaining({
      action: "start",
      owner: "one",
      id: clip.id,
      version: clip.version,
      expectedProvider: "TINYASR",
    }),
  );
  expect(screen.getByText("The caption")).toBeVisible();
  view.rerender(<ChatDocumentDetails {...props} document={null} />);
  view.rerender(<ChatDocumentDetails {...props} document={clip} />);
  expect(await screen.findByText("The caption")).toBeVisible();
  expect(file.mock.calls.filter(([command]) => command.action === "start")).toHaveLength(1);
});

it("offers installed TinyASR after a transcription attempt with no configured provider", async () => {
  setLanguage("en");
  vi.spyOn(aiPlatform, "speechSettings").mockResolvedValue({ ...ready, provider: null, ready: false });
  const file = vi.spyOn(aiPlatform, "speechFile").mockResolvedValue(null);
  const model = vi.spyOn(aiPlatform, "speechModel");
  const save = vi.spyOn(aiPlatform, "speechConfigure").mockResolvedValue(ready);
  render(<ChatDocumentDetails {...props} document={clip} />);
  expect(screen.queryByRole("button", { name: "Use TinyASR" })).toBeNull();
  fireEvent.click(await screen.findByRole("button", { name: "Transcribe audio track" }));
  fireEvent.click(await screen.findByRole("button", { name: "Use TinyASR" }));
  await waitFor(() => expect(save).toHaveBeenCalledExactlyOnceWith({ action: "select", provider: "TINYASR" }));
  expect(model).not.toHaveBeenCalled();
  expect(file.mock.calls.every(([command]) => command.action === "read")).toBe(true);
});

it("never displays a late transcript in another attachment or conversation", async () => {
  setLanguage("en");
  vi.spyOn(aiPlatform, "speechSettings").mockResolvedValue(ready);
  let finish!: (value: AudioJob) => void;
  vi.spyOn(aiPlatform, "speechFile").mockImplementation((command) =>
    command.action === "start"
      ? new Promise((resolve) => {
          finish = resolve;
        })
      : Promise.resolve(null),
  );
  const view = render(<ChatDocumentDetails {...props} document={clip} />);
  fireEvent.click(await screen.findByRole("button", { name: "Transcribe audio track" }));
  await waitFor(() => expect(finish).toBeTypeOf("function"));
  const other: ChatDocumentDTO = { ...clip, id: "second", name: "B.mp4" };
  view.rerender(<ChatDocumentDetails {...props} conversationId="two" document={other} />);
  await act(async () => finish(result));
  expect(await screen.findByText("B.mp4")).toBeVisible();
  expect(screen.queryByText("The caption")).toBeNull();
  expect(await screen.findByRole("button", { name: "Transcribe audio track" })).toBeEnabled();
});
