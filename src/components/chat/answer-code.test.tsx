import { setLanguage } from "@/i18n";
setLanguage("ru");
import { cleanup, render, screen } from "@testing-library/react";
import { fireEvent } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AnswerCode } from "./answer-code";

afterEach(cleanup);
describe("approved code header", () => {
  it.each([
    ["language-ts", "TypeScript"],
    ["language-python", "Python"],
    ["language-unknown", "Код"],
    [undefined, "Код"],
  ])("labels %s without inventing a language", (className, label) => {
    render(
      <AnswerCode>
        <code className={className}>const value = 1;</code>
      </AnswerCode>,
    );
    expect(screen.getByText(label)).toBeInTheDocument();
    expect(screen.getByLabelText(`Блок кода · ${label}`).textContent).toBe("const value = 1;");
    expect(screen.getByRole("button", { name: "Копировать код" }).closest("[data-code-header]")).not.toBeNull();
  });
  it("copies only code content and exposes copied feedback", async () => {
    Object.defineProperty(navigator, "clipboard", { value: { writeText: vi.fn() }, configurable: true });
    const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    render(
      <AnswerCode>
        <code className="language-ts">{"const text = '😀';\n"}</code>
      </AnswerCode>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Копировать код" }));
    expect(write).toHaveBeenCalledExactlyOnceWith("const text = '😀';\n");
    expect(await screen.findByRole("button", { name: "Код скопирован" })).toHaveTextContent("Скопировано");
  });
});
