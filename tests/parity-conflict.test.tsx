import { cleanup, render, screen, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { NoteConflictDialog } from "@/components/note-conflict-dialog";
import { tFor } from "@/i18n";
import { mentionSuggestions } from "@/lib/client/note-search";
import { resolveInternalNoteLink } from "@/lib/internal-note-links";
afterEach(cleanup);

it("uses the current catalogue with NFC, prefix, literal underscores, no deleted notes or Markdown false positives", () => {
  const tick = String.fromCharCode(96);
  const notes = [
    {
      markdown:
        "@Ёж__ик @е\u0308ж__ик user@Mail.test https://example.org/@url " +
        tick +
        "@code" +
        tick +
        " [[@wiki]] \\@escaped\n\n" +
        tick.repeat(3) +
        "\n@block\n" +
        tick.repeat(3),
      deletedAt: null,
    },
    { markdown: "@deleted", deletedAt: "now" },
  ];
  expect(mentionSuggestions(notes, "")).toHaveLength(1);
  expect(mentionSuggestions(notes, "ЁЖ")).toEqual([{ value: "@е\u0308ж__ик", label: "@е\u0308ж__ик" }]);
  expect(mentionSuggestions(notes, "ик")).toEqual([]);
  expect(mentionSuggestions([], "")).toEqual([]);
  expect(resolveInternalNoteLink("/spaces/" + "-".repeat(36) + "/day/2027-01-21")).toBeNull();
});

// KakDela e2e/editor-conflict-recovery.spec.ts, with a local CAS in place of HTTP.
it.each(["local", "saved"])(
  "keeps the draft on defer and failed reads/writes, reconfirms the %s choice",
  async (which) => {
    let remote = { source: 1, token: "1", title: "Stored", markdown: "one" };
    const save = vi.fn().mockRejectedValueOnce("database").mockResolvedValue(undefined);
    const other = vi.fn();
    const read = vi.fn(async () => remote).mockRejectedValueOnce("busy");
    render(
      <NoteConflictDialog
        t={tFor("en")}
        local={{ title: "Mine", markdown: "draft" }}
        readOnly={false}
        loadRemote={read}
        onChooseRemote={which === "saved" ? save : other}
        onChooseLocal={which === "local" ? save : other}
      />,
    );
    await screen.findByRole("alert");
    const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
    click("Retry");
    await screen.findByDisplayValue("one");
    click("Resolve later");
    await screen.findByText("Compare versions");
    click("Compare versions");
    const name = which === "local" ? "Keep my version" : "Keep saved version";
    await waitFor(() => expect(screen.getByRole("button", { name })).toBeEnabled());
    remote = { ...remote, token: "2", source: 2, markdown: "two" };
    click(name);
    await screen.findByDisplayValue("two");
    expect(save).not.toHaveBeenCalled();
    click(name);
    await screen.findByText("Retry");
    expect(screen.getByDisplayValue("draft")).toBeVisible();
    click("Retry");
    await screen.findByDisplayValue("two");
    click(name);
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    expect(save.mock.calls[1][0]).toBe(2);
    expect(other).not.toHaveBeenCalled();
  },
);
