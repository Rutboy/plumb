import { setLanguage } from "@/i18n";
setLanguage("ru");
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { NavigationContextHeader, navigationSections } from "./navigation-regions";

afterEach(cleanup);
it("uses the same navigation order with or without Meetings", () => {
  expect(navigationSections(true).map((section) => section.label)).toEqual(["Заметки", "Встречи", "Чат", "Задачи"]);
  expect(navigationSections(false).map((section) => section.label)).toEqual(["Заметки", "Чат", "Задачи"]);
});
it("keeps the same Space, search and panel actions for a controlled context", () => {
  const search = vi.fn(),
    hide = vi.fn();
  render(
    <TooltipProvider>
      <NavigationContextHeader
        title="Встречи"
        spaceName="Команда"
        spaceSwitcher={(trigger) => trigger}
        onSearch={search}
        onHide={hide}
      />
    </TooltipProvider>,
  );
  expect(screen.getByRole("heading", { name: "Встречи", level: 2 })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Пространство: Команда" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Открыть поиск" }));
  fireEvent.click(screen.getByRole("button", { name: "Скрыть сайдбар" }));
  expect(search).toHaveBeenCalledOnce();
  expect(hide).toHaveBeenCalledOnce();
});
