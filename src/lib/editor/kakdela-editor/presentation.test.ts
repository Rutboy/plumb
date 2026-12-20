import { describe, expect, it } from "vitest";
import { captureEditorPresentation } from "./presentation";

describe("editor presentation snapshot", () => {
  it("keeps document structure, task SVGs and live captions; removes controls without mutating the editor", () => {
    const source = document.createElement("div");
    source.className = "ProseMirror ProseMirror-focused";
    source.innerHTML =
      '<h2>Заголовок</h2><p data-placeholder="placeholder"><strong>Сейчас</strong><em>курсив</em><mark>маркер</mark></p><div class="kakdela-callout">Врезка</div><div class="milkdown-list-item-block"><li><div class="label checked"><svg><path /></svg></div>Готово</li></div><div class="milkdown-table-block"><div class="handle">control</div><table><tr><td class="selectedCell">ячейка</td></tr></table></div><div class="milkdown-image-block selected"><img src="/image.png"><div class="operation">control</div><input class="caption-input" value="old"></div>';
    source.querySelector("input")!.value = "Новая подпись";
    const result = captureEditorPresentation(source);
    expect(result.textContent).toContain("Новая подпись");
    expect(result.querySelectorAll("h2, strong, em, mark, table, img, svg, .kakdela-callout")).toHaveLength(8);
    expect(
      result.querySelector("button, input, .handle, .operation, .selectedCell, [data-placeholder], .selected"),
    ).toBeNull();
    expect(result.querySelector(".checked")).not.toBeNull();
    expect(source.querySelector(".selectedCell")).not.toBeNull();
    expect(source.querySelector("input")!.value).toBe("Новая подпись");
  });
  it("rejects an unfinished upload instead of silently dropping the image", () => {
    const source = document.createElement("div");
    source.innerHTML = '<span class="image-upload-placeholder"></span>';
    expect(() => captureEditorPresentation(source)).toThrow("IMAGE_PENDING");
  });
});
