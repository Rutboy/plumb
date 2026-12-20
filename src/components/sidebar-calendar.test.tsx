import { setLanguage } from "@/i18n";
import { beforeEach } from "vitest";
beforeEach(() => {
  setLanguage("ru");
});
vi.mock("@/components/journal/shared/journal-controller", () => ({
  useJournalController: () => ({ viewPath: window.location.pathname + window.location.search, router }),
}));
const router = vi.hoisted(() => ({ push: vi.fn() }));
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SidebarCalendar } from "./sidebar-calendar";
import { parseDateKey } from "@/lib/date";
afterEach(cleanup);

it("preserves the focused date through unrelated parent updates while refreshing progress and navigation", () => {
  const props = {
    month: new Date(2026, 10, 1),
    today: new Date(2026, 10, 29),
    notes: [],
    routePrefix: "/spaces/current",
    onMonthChange: vi.fn(),
    onSelect: vi.fn(),
    onToday: vi.fn(),
    onDeleteDate: vi.fn(),
    onOpenMonth: vi.fn(),
  };
  const { rerender } = render(<SidebarCalendar {...props} />);
  const day = screen.getByRole("button", { name: /15 ноября/ });
  const month = screen.getByRole("link", { name: /Открыть записи за ноябрь/ });
  day.focus();
  const onSelect = vi.fn(),
    onOpenMonth = vi.fn();
  rerender(
    <SidebarCalendar
      {...props}
      onSelect={onSelect}
      onOpenMonth={onOpenMonth}
      notes={[{ date: parseDateKey("2026-11-15"), content: "- [x] Done" }]}
    />,
  );
  const updated = screen.getByRole("button", { name: /15 ноября.*выполнено 1 из 1/ });
  expect(updated).toBe(day);
  expect(updated).toHaveFocus();
  expect(screen.getByRole("link", { name: /Открыть записи за ноябрь/ })).toBe(month);
  expect(month).toHaveAttribute("href", "/spaces/current/month/2026-11");
  fireEvent.click(updated);
  expect(onSelect).toHaveBeenCalledOnce();
  expect(props.onSelect).not.toHaveBeenCalled();
  fireEvent.click(month);
  expect(onOpenMonth).toHaveBeenCalledWith(props.month);
  expect(props.onOpenMonth).not.toHaveBeenCalled();
});

it("closes the date context menu when its Space or mutation permission changes", async () => {
  const props = {
    month: new Date(2026, 10, 1),
    today: new Date(2026, 10, 29),
    notes: [{ date: parseDateKey("2026-11-15"), content: "Note" }],
    onMonthChange: vi.fn(),
    onSelect: vi.fn(),
    onToday: vi.fn(),
    onDeleteDate: vi.fn(),
  };
  const { rerender } = render(<SidebarCalendar {...props} routePrefix="/spaces/a" />);
  fireEvent.contextMenu(screen.getByRole("button", { name: /15 ноября/ }));
  await screen.findByRole("menuitem", { name: "Удалить заметку" });
  rerender(<SidebarCalendar {...props} routePrefix="/spaces/b" canDelete={false} />);
  await waitFor(() => expect(screen.queryByRole("menuitem", { name: "Удалить заметку" })).not.toBeInTheDocument());
  expect(props.onDeleteDate).not.toHaveBeenCalled();
});
