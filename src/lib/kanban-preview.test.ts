import { describe, expect, it } from "vitest";
import { cleanKanbanPreview, createKanbanPreview } from "./kanban-preview";
import { createRegularNotePreview } from "./regular-note-content";

describe("card preview without separately displayed symbols", () => {
  it("removes tags and mentions before Markdown formatting", () => {
    expect(createKanbanPreview("Проверка работы @Вадим #тег")).toBe("Проверка работы");
    expect(createKanbanPreview("#работа/проект @Анна_Иванова\n\n## План\n\n- [ ] **Проверить** результат")).toBe(
      "План [ ] Проверить результат",
    );
    expect(createKanbanPreview("**#тег** @Анна, завершить.")).toBe("завершить.");
  });
  it("removes all spellings and preserves source recognition rules", () => {
    expect(createKanbanPreview("@Первое_имя @Другое_имя #Работа #работа Проза")).toBe("Проза");
    expect(
      createKanbanPreview("`#код @Код` email@example.test [Адрес](https://example.test/#url/@url) #настоящее @Имя"),
    ).toBe("#код @Код email@example.test Адрес");
    expect(createKanbanPreview("\\#работа @Анна\\_Иванова Текст")).toBe("Текст");
  });
  it("finds prose after a long prefix of symbols rather than truncating that prefix", () => {
    expect(createKanbanPreview("#очень_длинный_тег ".repeat(30) + "Полезный текст", 24)).toBe("Полезный текст");
  });
  it.each(["#тег @Имя", "#тег, @Имя.", "**#тег** @Имя"])("omits a symbols-only preview: %s", (markdown) => {
    expect(createKanbanPreview(markdown)).toBe("");
  });
  it("keeps ordinary preview/search text available", () => {
    expect(createRegularNotePreview("Проверка @Вадим #тег")).toBe("Проверка @Вадим #тег");
  });
  it("cleans existing indexed snippets with flattened underscores and Unicode case", () => {
    expect(cleanKanbanPreview("Проверка @ВАДИМ #ТЕГ", ["@Вадим", "#тег"])).toBe("Проверка");
    expect(cleanKanbanPreview("@Анна Иванова #работа проект Текст", ["@Анна_Иванова", "#работа_проект"])).toBe("Текст");
    expect(cleanKanbanPreview("İ Текст @İpek дальше", ["@İpek"])).toBe("İ Текст дальше");
    expect(cleanKanbanPreview("Литерально #код @Код", [])).toBe("Литерально #код @Код");
  });
  it("omits a truncated symbol tail and keeps unrelated words and boundaries", () => {
    expect(cleanKanbanPreview("Текст @Анна Ива…", ["@Анна_Иванова"])).toBe("Текст");
    expect(cleanKanbanPreview("#работа/про…", ["#работа/проект"])).toBe("");
    expect(cleanKanbanPreview("#работает email@example.test", ["#работа", "@example"])).toBe(
      "#работает email@example.test",
    );
  });
});
