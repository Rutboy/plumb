import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { setLanguage } from "@/i18n";
import type { SpeechSettings } from "@/lib/ai/types";
import { aiPlatform } from "@/platform";
import { SpeechSection } from "./speech-section";

const pristine: SpeechSettings = {
  provider: null,
  language: "auto",
  ready: false,
  hasKey: false,
  vaultError: false,
  model: { status: "absent", totalBytes: 39_215_808, downloadedBytes: 0, error: null },
};

function settings(overrides: Partial<SpeechSettings>) {
  setLanguage("en");
  Object.defineProperty(Element.prototype, "scrollIntoView", { value: vi.fn(), configurable: true });
  vi.spyOn(aiPlatform, "speechSettings").mockResolvedValue({ ...pristine, ...overrides });
}

async function select(label: string, option: string) {
  const box = await screen.findByRole("combobox", { name: label });
  fireEvent.keyDown(box, { key: "Enter" });
  fireEvent.click(await screen.findByRole("option", { name: option }));
}

afterEach(() => {
  cleanup();
  delete (Element.prototype as Partial<Element>).scrollIntoView;
  vi.restoreAllMocks();
});

it("previews TinyASR under a failed vault and only downloads after the Install action", async () => {
  settings({ vaultError: true });
  const configure = vi.spyOn(aiPlatform, "speechConfigure");
  const downloading: SpeechSettings = {
    ...pristine,
    vaultError: true,
    model: { ...pristine.model, status: "downloading", downloadedBytes: 780_000 },
  };
  const action = vi.spyOn(aiPlatform, "speechModel").mockImplementation(async () => downloading);
  render(<SpeechSection focus />);
  expect(screen.getByRole("heading", { name: "Transcription" })).toHaveFocus();
  await select("Transcription provider", "Local model — TinyASR");
  expect(configure).not.toHaveBeenCalled();
  expect(action).not.toHaveBeenCalled();
  expect(screen.getByText(/39.2 MB download/)).toBeVisible();
  expect(screen.getByText("Not installed")).toBeVisible();
  vi.mocked(aiPlatform.speechSettings).mockResolvedValue(downloading);
  fireEvent.click(screen.getByRole("button", { name: "Install local model" }));
  expect(await screen.findByRole("progressbar", { name: "Model download" })).toHaveAttribute("value", "780000");
  fireEvent.click(screen.getByRole("button", { name: "Cancel installation" }));
  await screen.findByText("Canceling installation…");
  expect(screen.getByRole("button", { name: "Cancel installation" })).toBeDisabled();
  expect(action.mock.calls).toEqual([["install"], ["cancel"]]);
});

it("sets the recognition language without changing the app language or recording provider", async () => {
  const installed: SpeechSettings = {
    ...pristine,
    provider: "TINYASR",
    ready: true,
    model: { ...pristine.model, status: "installed" },
  };
  settings(installed);
  const configure = vi.spyOn(aiPlatform, "speechConfigure").mockResolvedValue({ ...installed, language: "uk" });
  render(<SpeechSection textProvider="OPENROUTER" />);
  expect(await screen.findByText("TinyASR installed")).toBeVisible();
  await select("Recognition language", "Українська");
  expect(configure).toHaveBeenCalledExactlyOnceWith({ action: "language", language: "uk" });
  expect(screen.getByRole("heading", { name: "Transcription" })).toBeVisible();
});

it("configures an independent OpenAI credential and retains a failed edit", async () => {
  settings({ provider: "OPENAI" });
  const configure = vi.spyOn(aiPlatform, "speechConfigure").mockRejectedValueOnce("CREDENTIALS");
  render(<SpeechSection textProvider="OPENROUTER" />);
  const input = (await screen.findByLabelText("API key OpenAI")) as HTMLInputElement;
  fireEvent.change(input, { target: { value: "synthetic-key" } });
  fireEvent.click(screen.getByRole("button", { name: "Save key" }));
  await waitFor(() => expect(input).toHaveAttribute("aria-invalid", "true"));
  expect(input).toHaveValue("synthetic-key");
  expect(configure).toHaveBeenCalledExactlyOnceWith({ action: "save", provider: "OPENAI", key: "synthetic-key" });
});
