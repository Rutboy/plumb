import { cleanup, render, fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, it, vi, afterEach } from "vitest";
import { MeetingsPage } from "./meetings-page";
import { MeetingsSessionProvider } from "./meetings-session";
import { TooltipProvider } from "@/components/ui/tooltip";
import { local } from "@/platform";
import { setLanguage } from "@/i18n";

const state = vi.hoisted(() => ({ workspace: "one", reload: vi.fn(), revert: vi.fn() }));
vi.mock("@/components/journal/shared/journal-controller", () => ({
  useJournalController: () => ({
    account: { accountId: "library" },
    activeSpace: { id: state.workspace },
    viewPath: "/spaces/one/meetings/2026-03-30",
    view: { kind: "meetings", date: "2026-03-30" },
    language: "en",
    data: {
      calendars: [{ id: "c", name: "Team" }],
      events: [
        {
          id: "m",
          calendarId: "c",
          readOnly: true,
          title: "Remote",
          start: "2026-03-30T08:00:00Z",
          end: "2026-03-30T09:00:00Z",
        },
      ],
    },
    reload: state.reload,
  }),
}));
vi.mock("@/components/navigation/journal-navigation-state", () => ({ useJournalNavigation: () => ({ pinned: true }) }));
vi.mock("@/navigation", () => ({ useRouter: () => ({ replace: vi.fn() }) }));
vi.mock("./meetings-overlays", () => ({ MeetingsOverlays: () => null }));
vi.mock("@fullcalendar/react", () => ({
  useCalendarController: () => ({ getDate: () => null }),
  default: ({
    eventDrop,
    eventResize,
  }: {
    eventDrop: (info: unknown) => void;
    eventResize: (info: unknown) => void;
  }) => {
    const move = (resize: boolean) =>
      (resize ? eventResize : eventDrop)({
        event: {
          id: "m",
          start: new Date(resize ? "2026-03-30T08:00:00Z" : "2026-03-30T09:00:00Z"),
          end: new Date("2026-03-30T10:00:00Z"),
          allDay: false,
        },
        oldEvent: { extendedProps: { davWrite: { update: true, revision: "grant", etag: '"a"' } } },
        revert: state.revert,
      });
    return (
      <>
        <button type="button" onClick={() => move(false)}>
          Drop
        </button>
        <button type="button" onClick={() => move(true)}>
          Resize
        </button>
      </>
    );
  },
}));
const page = () => (
  <TooltipProvider>
    <MeetingsSessionProvider>
      <MeetingsPage />
    </MeetingsSessionProvider>
  </TooltipProvider>
);
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  state.workspace = "one";
  localStorage.clear();
});
it.each(["Drop", "Resize"])(
  "reverts %s on IPC failure, checks only the captured operation and retries only reload",
  async (label) => {
    setLanguage("en");
    const send = vi.spyOn(local, "calendarWrite").mockRejectedValue(Error("ipc"));
    const check = vi.spyOn(local, "calendarReceipt").mockResolvedValue({ phase: "confirmed" });
    state.reload.mockRejectedValueOnce(Error("snapshot")).mockResolvedValue(undefined);
    render(page());
    fireEvent.click(screen.getByText(label));
    const checkButton = await screen.findByText("Check result");
    expect(state.revert).toHaveBeenCalledOnce();
    expect(send.mock.calls[0][1]).toMatchObject({
      event: "m",
      revision: "grant",
      expectedEtag: '"a"',
      input: { action: "move", seriesTimeChanged: true },
    });
    fireEvent.click(checkButton);
    await screen.findByText(/Changes saved/);
    expect(check).toHaveBeenCalledWith("one", send.mock.calls[0][1]);
    fireEvent.click(screen.getByRole("alert").querySelector("button")!);
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(send).toHaveBeenCalledOnce();
    expect(state.reload).toHaveBeenCalledTimes(2);
  },
);

it("drops the old move controls on workspace switch without reissuing the write", async () => {
  setLanguage("en");
  const send = vi.spyOn(local, "calendarWrite").mockRejectedValue(Error("ipc"));
  const check = vi.spyOn(local, "calendarReceipt");
  const view = render(page());
  fireEvent.click(screen.getByText("Drop"));
  await screen.findByText("Check result");
  state.workspace = "two";
  view.rerender(page());
  expect(screen.queryByText("Check result")).toBeNull();
  expect(check).not.toHaveBeenCalled();
  expect(send).toHaveBeenCalledOnce();
});
