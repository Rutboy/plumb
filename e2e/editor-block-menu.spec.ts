import { test, openNote } from "./fixtures";
import { expect, type Locator } from "@playwright/test";

const itemLabels = (menu: Locator) =>
  menu
    .locator('[role="menuitem"], [role="menuitemradio"]')
    .evaluateAll((items) => items.map((item) => item.textContent?.trim() ?? ""));

test("desktop dropdown trigger preserves mouse, keyboard and nested actions", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openNote(page, "Saved");
  const trigger = page.getByRole("button", { name: "Действия заметки", exact: true });
  const menu = page.getByRole("menu", { name: "Действия заметки", exact: true });
  await trigger.click();
  await expect(menu).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  for (const key of ["Enter", "Space", "ArrowDown"]) {
    await trigger.focus();
    await page.keyboard.press(key);
    await expect(menu).toBeVisible();
    await page.keyboard.press("Escape");
  }
  await trigger.click();
  const exportTrigger = menu.getByRole("menuitem", { name: "Экспорт", exact: true });
  await exportTrigger.focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("menu", { name: "Экспорт", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
});

test("+ и slash открывают один экземпляр с одинаковыми пунктами и порядком", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });

  const editor = page.locator(".ProseMirror");
  const paragraph = editor.locator(":scope > p").first();
  await paragraph.click();
  await paragraph.hover();
  await page.getByRole("button", { name: "Добавить блок", exact: true }).click();

  const canonical = page.locator(".milkdown-slash-menu");
  const menu = canonical;
  await expect(canonical).toHaveCount(1);
  await expect(canonical).toHaveAttribute("data-invocation", "button");
  const plusItems = await itemLabels(menu);
  expect(plusItems).toEqual([
    "Обычный текст",
    "Заголовок 1",
    "Заголовок 2",
    "Заголовок 3",
    "Цитата",
    "Врезка",
    "Маркированный список",
    "Нумерованный список",
    "Список задач",
    "Разделитель",
    "Блок кода",
    "Таблица",
    "Изображение",
    "Аудио",
    "Файл",
    "Строчный код",
  ]);
  await expect(menu.locator('[data-slot="dropdown-menu-label"]')).toHaveText(["Новый блок", "Дополнительно"]);
  await expect(menu.locator('[data-slot="dropdown-menu-separator"]')).toHaveCount(2);
  await expect(menu).toHaveClass(/editor-block-type-menu/);
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();

  await expect(editor).toBeFocused();
  await page.keyboard.type("/");
  await expect(menu).toBeVisible();
  await expect(canonical).toHaveAttribute("data-invocation", "slash");
  expect(await itemLabels(menu)).toEqual(plusItems);
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
});

test("slash фильтрует каноническое меню и сохраняет keyboard UX", async ({ page }) => {
  const editor = page.locator(".ProseMirror");
  await editor.click();
  await page.keyboard.type("/");

  const menu = page.getByRole("menu", { name: "Добавить блок", exact: true });
  await expect(menu).toBeVisible();
  await page.keyboard.type("заг");
  await expect(menu.locator('[role="menuitem"], [role="menuitemradio"]')).toHaveCount(3);
  await expect(menu.locator('[role="menuitem"], [role="menuitemradio"]').nth(0)).toHaveAttribute(
    "data-selected",
    "true",
  );
  await page.keyboard.press("ArrowDown");
  await expect(menu.locator('[role="menuitem"], [role="menuitemradio"]').nth(1)).toHaveAttribute(
    "data-selected",
    "true",
  );
  await page.keyboard.press("Enter");
  await expect(menu).toBeHidden();
  await expect(editor.locator(":scope > h2")).toHaveCount(1);
  await expect(editor).not.toContainText("/заг");

  await page.keyboard.press("Enter");
  await page.keyboard.type("/");
  await expect(menu).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
});

test("mobile visual viewport ограничивает меню, а swipe не выбирает пункт", async ({ page }) => {
  const session = await page.context().newCDPSession(page);
  await session.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  await page.addInitScript(() => {
    const events = new EventTarget();
    const state = { height: 844, width: 390, offsetTop: 0, offsetLeft: 0 };
    Object.defineProperty(window, "visualViewport", {
      configurable: true,
      value: {
        get height() {
          return state.height;
        },
        get width() {
          return state.width;
        },
        get offsetTop() {
          return state.offsetTop;
        },
        get offsetLeft() {
          return state.offsetLeft;
        },
        addEventListener: events.addEventListener.bind(events),
        removeEventListener: events.removeEventListener.bind(events),
      },
    });
    Object.assign(window, {
      __setBlockMenuViewport(next: Partial<typeof state>) {
        Object.assign(state, next);
        events.dispatchEvent(new Event("resize"));
      },
    });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await page.evaluate(() => {
    (window as unknown as Window & { __setBlockMenuViewport(next: { height: number }): void }).__setBlockMenuViewport({
      height: 520,
    });
  });

  const editor = page.locator(".ProseMirror");
  await editor.click();
  const mobileAdd = page.locator(".milkdown-top-bar").getByRole("button", { name: "Добавить блок", exact: true });
  await expect(page.locator(".milkdown-top-bar")).toBeVisible();
  await expect(mobileAdd).toBeVisible();
  await page.keyboard.type("/");
  const shell = page.locator(".milkdown-slash-menu[data-show='true']");
  const menu = shell;
  await expect(menu).toBeVisible();
  await expect(shell).toHaveAttribute("data-invocation", "slash");
  await expect
    .poll(() =>
      shell.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        return {
          left: Math.round(rect.left),
          right: Math.round(rect.right),
          top: Math.round(rect.top),
          bottom: Math.round(rect.bottom),
          width: Math.round(rect.width),
          overflow: element.scrollWidth > element.clientWidth,
        };
      }),
    )
    .toMatchObject({ left: 8, right: 382, width: 374, overflow: false });
  await expect
    .poll(async () => {
      const bounds = await shell.boundingBox();
      return bounds ? bounds.y + bounds.height : Number.POSITIVE_INFINITY;
    })
    .toBeLessThanOrEqual(520);

  const first = menu.locator('[role="menuitem"], [role="menuitemradio"]').first();
  await first.dispatchEvent("pointerdown", {
    button: 0,
    pointerId: 7,
    pointerType: "touch",
    isPrimary: true,
    clientX: 30,
    clientY: 180,
  });
  await first.dispatchEvent("pointermove", {
    button: 0,
    pointerId: 7,
    pointerType: "touch",
    isPrimary: true,
    clientX: 30,
    clientY: 120,
  });
  await menu.evaluate((element) => {
    element.scrollTop = 80;
  });
  await first.dispatchEvent("pointerup", {
    button: 0,
    pointerId: 7,
    pointerType: "touch",
    isPrimary: true,
    clientX: 30,
    clientY: 120,
  });
  await first.dispatchEvent("click", { detail: 1 });
  await expect(menu).toBeVisible();
  await expect(editor.locator(":scope > p")).toHaveText("/");
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await page.keyboard.press("Backspace");
  await page.keyboard.type("/");
  await expect(menu).toBeVisible();
  await expect(shell).toHaveAttribute("data-invocation", "slash");
});
