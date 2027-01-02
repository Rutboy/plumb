import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { aiPlatform } from "@/platform";
import { setLanguage } from "@/i18n";
import { AiSection } from "./ai-section";

vi.mock("@/platform", () => ({
  chatRequest: async (cmd: { kind: string }) =>
    cmd.kind === "memory" ? { summary: { enabled: true, empty: true, generation: 1, stamp: "example" } } : false,
  aiPlatform: { settings: vi.fn(), configure: vi.fn(), speechSettings: vi.fn() },
}));
beforeEach(() => {
  vi.mocked(aiPlatform.speechSettings).mockResolvedValue({
    provider: null,
    language: "auto",
    hasKey: false,
    ready: false,
    vaultError: false,
    model: { status: "absent", totalBytes: 39_215_808, downloadedBytes: 0, error: null },
  });
});
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

it("defaults to no provider and disabled web search", async () => {
  setLanguage("ru");
  vi.mocked(aiPlatform.settings).mockResolvedValue({ provider: null, hasKey: false });
  render(<AiSection />);
  const select = await screen.findByRole("combobox", { name: "ИИ-провайдер" });
  expect(select).toHaveTextContent("Не выбрано");
  expect(screen.getByRole("group", { name: "Подключение ИИ" })).toContainElement(select);
  expect(screen.queryByLabelText("API-ключ")).toBeNull();
  expect(await screen.findByRole("combobox", { name: "Провайдер транскрибации" })).toHaveTextContent("Не выбрано");
  const behavior = screen.getByRole("group", { name: "Поведение Чата" });
  const web = screen.getByRole("switch", { name: "Поиск в интернете" });
  expect(web).not.toBeChecked();
  expect(behavior).toContainElement(web);
  expect(behavior).toContainElement(screen.getByRole("switch", { name: "Память" }));
  expect(web.closest("label")).toHaveAttribute("for", "ai-web-search");
  fireEvent.click(web);
  await waitFor(() => expect(web).toBeChecked());
  expect(behavior).toContainElement(screen.getByText("Настройки ИИ сохранены"));
});
it("keeps local transcription available when the text credential store cannot open", async () => {
  setLanguage("en");
  vi.mocked(aiPlatform.settings).mockRejectedValue("CREDENTIALS");
  vi.mocked(aiPlatform.speechSettings).mockResolvedValue({
    provider: "TINYASR",
    language: "auto",
    ready: true,
    hasKey: false,
    vaultError: true,
    model: { status: "installed", totalBytes: 39_215_808, downloadedBytes: 39_215_808, error: null },
  });
  render(<AiSection />);
  expect(await screen.findByRole("alert")).toBeVisible();
  expect(await screen.findByRole("combobox", { name: "Transcription provider" })).toHaveTextContent(
    "Local model — TinyASR",
  );
  expect(screen.getByRole("combobox", { name: "Recognition language" })).toBeEnabled();
});
it("keeps a failed replacement private and clears it only on successful save", async () => {
  setLanguage("en");
  vi.mocked(aiPlatform.settings).mockResolvedValue({ provider: "OPENAI", hasKey: true });
  vi.mocked(aiPlatform.configure)
    .mockRejectedValueOnce("untrusted detail")
    .mockResolvedValue({ provider: "OPENAI", hasKey: true });
  render(<AiSection />);
  const input = await screen.findByLabelText("API key");
  const replace = screen.getByRole("button", { name: "Replace key" });
  expect(replace).toBeDisabled();
  expect(input).toHaveAttribute("type", "password");
  expect(input).toHaveValue("");
  fireEvent.change(input, { target: { value: "fixture" } });
  fireEvent.click(replace);
  expect(screen.getByRole("combobox", { name: "AI provider" })).toBeDisabled();
  expect(replace).toHaveAttribute("aria-busy", "true");
  expect(await screen.findByRole("alert")).not.toHaveTextContent("untrusted detail");
  expect(input).toHaveValue("fixture");
  fireEvent.click(replace);
  await waitFor(() => expect(input).toHaveValue(""));
  expect(screen.getByText(/validity has not been checked/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Delete key" }));
  expect(aiPlatform.configure).toHaveBeenLastCalledWith({ action: "delete", provider: "OPENAI" });
});
