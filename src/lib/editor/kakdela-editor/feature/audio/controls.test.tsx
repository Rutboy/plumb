import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, it, expect, vi } from "vitest";
import { AudioControls } from "./controls";
import { setLanguage } from "@/i18n";
import type { AudioCommand, AudioHost, AudioJob, AudioJobs } from "./types";
const asset = "11111111-1111-4111-8111-111111111111";
const occurrence = "22222222-2222-4222-8222-222222222222";
const job: AudioJob = { id: "test", run: "run", status: "done", result: "literal *text*", total: 3, completed: 3 };
beforeEach(() => setLanguage("en"));
afterEach(cleanup);
function mount(jobs: AudioJobs) {
  const run = vi.fn(async (_command: AudioCommand) => jobs);
  const apply = vi.fn<AudioHost["apply"]>(async () => "recover");
  const replace = vi.fn(() => true);
  const host: AudioHost = { checkConnection: vi.fn(), run, apply, noteId: () => "note", settings: vi.fn() };
  const ui = render(
    <AudioControls
      src={"/api/audio/" + asset}
      host={host}
      editable
      canEdit={() => true}
      occurrence={occurrence}
      ensureOccurrence={() => occurrence}
      replace={replace}
    />,
  );
  return { run, apply, replace, ui };
}
it("reads cached transcript without inference and uses literal text for replacement", async () => {
  const { run, replace } = mount({ transcript: job, summary: null });
  fireEvent.click(await screen.findByRole("button", { name: "Show transcript" }));
  expect(screen.getByText("literal *text*")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Replace audio with text" }));
  expect(replace).toHaveBeenCalledWith("literal *text*");
  expect(run.mock.calls.every(([c]) => c.action === "read")).toBe(true);
});
it("observes progress, cancels using the current ticket, and never cancels on unmount", async () => {
  const { run, ui } = mount({ transcript: { ...job, status: "sending", completed: 2, result: null }, summary: null });
  expect(await screen.findByText(/2 \/ 3/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await waitFor(() =>
    expect(run).toHaveBeenCalledWith(expect.objectContaining({ action: "cancel", run: "run", summary: false })),
  );
  ui.unmount();
  expect(run.mock.calls.filter(([c]) => c.action === "cancel")).toHaveLength(1);
});
it("requires repeat-spend consent for uncertain requests", async () => {
  const { run } = mount({ transcript: { ...job, status: "uncertain" }, summary: null });
  fireEvent.click(await screen.findByRole("button", { name: "Resume transcription" }));
  expect(await screen.findByRole("alertdialog")).toBeVisible();
  expect(run).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await waitFor(() =>
    expect(run).toHaveBeenCalledWith(
      expect.objectContaining({ action: "resume", acceptRepeatSpend: true, run: "run" }),
    ),
  );
});
it("makes a single automatic application attempt and retries insertion without starting a job", async () => {
  const { run, apply } = mount({ transcript: job, summary: { ...job, status: "ready", result: "**Summary**" } });
  fireEvent.click(await screen.findByRole("button", { name: "Insert summary" }));
  await waitFor(() => expect(apply).toHaveBeenCalledTimes(2));
  expect(apply.mock.calls.map((c) => c[2])).toEqual([false, true]);
  expect(run.mock.calls.every(([c]) => c.action === "read")).toBe(true);
});

it.each(["ready", "applied"] as const)("only an explicit new summary starts after %s", async (status) => {
  const { run } = mount({ transcript: job, summary: { ...job, status, run: "completed-ticket", result: "old" } });
  const button = await screen.findByRole("button", { name: "Create new summary" });
  expect(run.mock.calls.every(([cmd]) => cmd.action === "read")).toBe(true);
  fireEvent.click(button);
  fireEvent.click(button);
  await waitFor(() =>
    expect(run.mock.calls.filter(([cmd]) => cmd.action === "start")).toEqual([
      [expect.objectContaining({ run: "completed-ticket", summary: true })],
    ]),
  );
});
