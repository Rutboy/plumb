import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { setLanguage } from "@/i18n";
import type { ChatCitationDTO } from "@/lib/client/ai-chat";
import { chatRequest } from "@/platform";
import { ChatSourcesDialog, answerComponents } from "./chat-sources";
import { ChatMarkdown } from "./chat-markdown";

vi.mock("@/platform", () => ({ chatRequest: vi.fn() }));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});
const source: ChatCitationDTO = {
  id: "c1",
  run: "test",
  index: 0,
  kind: "memory",
  spaceId: null,
  title: "Memory",
  inline: true,
};
const memory = { text: "Detailed synthetic fact ".repeat(50), updated: 1797000000, attributes: {}, preference: null };

it("checks live memory on opening the dialog and drops unavailable text and navigation", async () => {
  setLanguage("en");
  const open = vi.fn();
  vi.mocked(chatRequest).mockResolvedValue({ spaceId: "test", memory, note: "original" });
  render(<ChatSourcesDialog sources={[source]} open={open} />);
  fireEvent.click(screen.getByRole("button", { name: "Sources · 1" }));
  const header = await screen.findByRole("button", { name: "Memory" });
  expect(screen.getByRole("dialog")).toHaveTextContent(memory.text.trim());
  fireEvent.click(header);
  expect(open).toHaveBeenCalledWith(source);
  vi.mocked(chatRequest).mockRejectedValue("CHANGED");
  window.dispatchEvent(new Event("memory-change"));
  await screen.findByRole("button", { name: "Source unavailable" });
  expect(screen.getByRole("dialog")).not.toHaveTextContent("synthetic");
});

it("resolves an inline USER citation without inventing a link and keeps a lock after deletion", async () => {
  setLanguage("ru");
  vi.mocked(chatRequest).mockResolvedValue({ spaceId: "test", memory });
  render(<ChatMarkdown text="Факт [источник](#citation-c1)" components={answerComponents([source], true)} />);
  fireEvent.click(screen.getByRole("button", { name: "Память" }));
  expect(await screen.findByText("Из вашего сообщения")).toBeVisible();
  expect(screen.queryByRole("link")).toBeNull();
  vi.mocked(chatRequest).mockRejectedValue("CHANGED");
  window.dispatchEvent(new Event("chat-commit"));
  await waitFor(() =>
    expect(document.querySelector('[data-chat-citation="c1"]')).toHaveAttribute("aria-label", "Источник недоступен"),
  );
  expect(document.body).not.toHaveTextContent("synthetic");
});
