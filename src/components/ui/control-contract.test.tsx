import { createRef } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Button } from "./button";
import { Input } from "./input";
import { InputGroup, InputGroupButton, InputGroupInput } from "./input-group";
import { Progress } from "./progress";

describe("control variant composition", () => {
  it("uses the same custom maximum for the progress indicator and accessible value", () => {
    render(<Progress aria-label="Export" value={2} max={4} />);
    const progress = screen.getByRole("progressbar", { name: "Export" });
    expect(progress).toHaveAttribute("aria-valuemax", "4");
    expect(progress).toHaveAttribute("aria-valuenow", "2");
    expect(progress.querySelector('[data-slot="progress-indicator"]')).toHaveStyle({ width: "50%" });
  });
  it("keeps native input size separate from visual density and forwards the ref", () => {
    const ref = createRef<HTMLInputElement>();
    render(<Input ref={ref} aria-label="Название" size={24} density="compact" aria-invalid />);
    const input = screen.getByRole("textbox");
    expect(ref.current).toBe(input);
    expect(input).toHaveAttribute("size", "24");
    expect(input).toHaveAttribute("data-density", "compact");
    expect(input).not.toHaveAttribute("density");
    expect(input).toHaveAttribute("aria-invalid", "true");
  });

  it("composes compact actions with links without a nested button", () => {
    const ref = createRef<HTMLAnchorElement>();
    render(
      <Button asChild size="compact" variant="ghost">
        <a ref={ref} href="/today">
          Сегодня
        </a>
      </Button>,
    );
    const link = screen.getByRole("link");
    expect(ref.current).toBe(link);
    expect(link).toHaveAttribute("data-size", "compact");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("keeps grouped actions non-submitting and preserves disabled handling", () => {
    const click = vi.fn();
    render(
      <form>
        <InputGroup>
          <InputGroupInput aria-label="Поиск" />
          <InputGroupButton size="icon" aria-label="Очистить" onClick={click}>
            ×
          </InputGroupButton>
          <InputGroupButton disabled onClick={click}>
            Недоступно
          </InputGroupButton>
        </InputGroup>
      </form>,
    );
    const clear = screen.getByRole("button", { name: "Очистить" });
    expect(clear).toHaveAttribute("type", "button");
    expect(clear).toHaveAttribute("data-size", "icon");
    fireEvent.click(clear);
    fireEvent.click(screen.getByRole("button", { name: "Недоступно" }));
    expect(click).toHaveBeenCalledTimes(1);
  });
});
