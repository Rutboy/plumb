import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { fireEvent } from "@testing-library/react";
import { setLanguage } from "@/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemorySection } from "./memory-section";
import type { MemorySettingsController } from "./use-memory-settings";
const controller = (overrides: Partial<MemorySettingsController> = {}): MemorySettingsController => ({
  summary: { enabled: true, empty: false, stamp: "fixture", restored: false, generation: 0 },
  state: "idle",
  action: null,
  pending: false,
  toggle: vi.fn(),
  clear: vi.fn(),
  check: vi.fn(),
  refresh: vi.fn(),
  ...overrides,
});
describe("Approved Memory R16 presentation", () => {
  afterEach(cleanup);
  it("closes successful clear, disables repeat, shows inline status and focuses Switch", async () => {
    setLanguage("ru");
    const state = controller();
    const { rerender } = render(<MemorySection controller={state} />);
    fireEvent.click(screen.getByRole("button", { name: "Очистить память" }));
    expect(screen.getByRole("button", { name: "Отмена" })).toHaveFocus();
    rerender(
      <MemorySection
        controller={controller({
          state: "success",
          action: "clear",
          summary: { enabled: true, empty: true, stamp: "fixture", restored: false, generation: 1 },
        })}
      />,
    );
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(screen.getByRole("status")).toHaveTextContent("Память пуста.");
    expect(screen.getByRole("button", { name: "Очистить память" })).toBeDisabled();
    await waitFor(() => expect(screen.getByRole("switch", { name: "Память" })).toHaveFocus());
    expect(screen.queryByRole("region", { name: /Notifications/ })).not.toBeInTheDocument();
  });
  it("UNKNOWN offers a check and prevents another deletion", async () => {
    const state = controller({ state: "unknown", action: "clear" });
    setLanguage("ru");
    render(<MemorySection controller={state} />);
    expect(screen.getByRole("button", { name: "Очистить память" })).toBeDisabled();
    expect(screen.getByRole("switch")).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Проверить результат" }));
    expect(state.check).toHaveBeenCalledOnce();
    expect(state.clear).not.toHaveBeenCalled();
  });
  it("supports clear while OFF and locks cancel/Escape while pending", async () => {
    setLanguage("ru");
    const state = controller({
      summary: { enabled: false, empty: false, stamp: "fixture", restored: false, generation: 0 },
    });
    const { rerender } = render(<MemorySection controller={state} />);
    expect(screen.getByText("Очистка не включает память.")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Очистить память" }));
    rerender(<MemorySection controller={controller({ pending: true, state: "pending", action: "clear" })} />);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.getByRole("alertdialog")).toBeVisible();
    expect(screen.getByRole("button", { name: "Отмена" })).toBeDisabled();
  });
});
