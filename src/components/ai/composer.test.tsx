import { setLanguage } from "@/i18n";
setLanguage("ru");
import { createRef } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AIComposerBody, AIComposerSubmit, AIComposerSurface, AIComposerTextarea } from "./composer";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("lets each owner control the draft and submission while preserving input focus", () => {
  const input = createRef<HTMLTextAreaElement>();
  const change = vi.fn();
  const submit = vi.fn((event) => event.preventDefault());
  const panel = (value: string) => (
    <AIComposerSurface>
      <AIComposerBody>
        <form onSubmit={submit}>
          <AIComposerTextarea ref={input} aria-label="Запрос" value={value} onChange={change} />
          <AIComposerSubmit />
        </form>
      </AIComposerBody>
    </AIComposerSurface>
  );
  const { rerender } = render(panel("Черновик"));
  input.current?.focus();
  fireEvent.change(input.current!, { target: { value: "Другой запрос" } });
  expect(change).toHaveBeenCalledOnce();
  expect(submit).not.toHaveBeenCalled();
  rerender(panel("Другой запрос"));
  expect(input.current).toHaveValue("Другой запрос");
  expect(input.current).toHaveFocus();
  fireEvent.click(screen.getByRole("button", { name: "Отправить сообщение" }));
  expect(submit).toHaveBeenCalledOnce();
});

it("stops through its owner without submitting another paid request", () => {
  const submit = vi.fn((event) => event.preventDefault());
  const stop = vi.fn();
  render(
    <form onSubmit={submit}>
      <AIComposerSubmit stopping onClick={stop} />
    </form>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Остановить ответ" }));
  expect(stop).toHaveBeenCalledOnce();
  expect(submit).not.toHaveBeenCalled();
});

it("reveals wrapped placeholder lines after a width change without observing its own height in a loop", () => {
  let notify!: ResizeObserverCallback;
  const disconnect = vi.fn();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: ResizeObserverCallback) {
        notify = callback;
      }
      observe = vi.fn();
      disconnect = disconnect;
    },
  );
  const { unmount } = render(
    <AIComposerTextarea
      aria-label="Запрос"
      value=""
      placeholder="Спросите или поделитесь идеей…"
      onChange={() => {}}
    />,
  );
  const input = screen.getByRole("textbox") as HTMLTextAreaElement;
  let width = 280;
  const contentHeight = vi.fn(() => (width < 300 ? 64 : 40));
  Object.defineProperty(input, "clientWidth", { get: () => width });
  Object.defineProperty(input, "scrollHeight", { get: contentHeight });
  notify([], {} as ResizeObserver);
  expect(input.style.height).toBe("64px");
  contentHeight.mockClear();
  notify([], {} as ResizeObserver);
  expect(contentHeight).not.toHaveBeenCalled();
  width = 640;
  notify([], {} as ResizeObserver);
  expect(input.style.height).toBe("40px");
  unmount();
  expect(disconnect).toHaveBeenCalledOnce();
});

it("resizes when the placeholder changes while the draft stays empty", () => {
  const { rerender } = render(
    <AIComposerTextarea aria-label="Запрос" value="" placeholder="Запрос" onChange={() => {}} />,
  );
  const input = screen.getByRole("textbox") as HTMLTextAreaElement;
  Object.defineProperty(input, "scrollHeight", { get: () => (input.placeholder.length > 10 ? 64 : 40) });
  rerender(
    <AIComposerTextarea
      aria-label="Запрос"
      value=""
      placeholder="Спросите или поделитесь идеей…"
      onChange={() => {}}
    />,
  );
  expect(input.style.height).toBe("64px");
});
