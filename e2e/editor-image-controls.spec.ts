import { test, importImage, putMarkdownNote, today } from "./fixtures";
import { expect, type Locator, type Page } from "@playwright/test";
import { expectSavedMarkdown } from "./editor-formatting-helpers";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
const media = join(process.env.PLUMB_TEST_LIBRARY ?? "", "media");
async function imageNote(page: Page) {
  const attachment = await importImage(page, true);
  const id = attachment.id;
  const markdown = "Перед фото\n\n![Описание|320](/api/images/" + id + ' "Подпись")\n\nПосле фото';
  await putMarkdownNote(page, today, markdown);
  await page.reload();
  const block = page.locator(".ProseMirror .milkdown-image-block");
  const img = block.locator(".image-wrapper img");
  await expect(img).toBeVisible();
  await expect.poll(() => img.evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth)).toBe(640);
  const src = (await img.getAttribute("src"))!;
  expect(src).toContain(attachment.filename);
  return { block, date: today, src };
}

test("Image controls: desktop panel floats without moving blocks and caption is alt", async ({
  page,
  isMobile,
}, info) => {
  test.skip(isMobile, "Desktop floating panel regression");
  const { block, date, src } = await imageNote(page);
  const image = block.locator(".image-wrapper img");
  const tail = page.locator(".ProseMirror > p", { hasText: "После фото" });
  const beforeImage = await image.boundingBox();
  const beforeTail = await tail.boundingBox();
  await image.click();
  const toolbar = page.getByRole("group", { name: "Действия с изображением", exact: true });
  await expect(toolbar).toBeVisible();
  await expect(
    page.getByRole("combobox", { name: "Размер изображения: Произвольно · 320 px", exact: true }),
  ).toBeVisible();
  const afterImage = await image.boundingBox();
  const afterTail = await tail.boundingBox();
  const panel = await toolbar.boundingBox();
  expect(Math.abs(afterImage!.y - beforeImage!.y)).toBeLessThan(1);
  expect(Math.abs(afterTail!.y - beforeTail!.y)).toBeLessThan(1);
  expect(panel!.y + panel!.height).toBeLessThanOrEqual(afterImage!.y - 7);
  expect(await toolbar.evaluate((element) => element.closest(".ProseMirror") === null)).toBe(true);
  for (const control of await toolbar.locator("button").all()) {
    await expect(control).toHaveCSS("font-size", "14px");
    await expect(control).toHaveCSS("font-weight", "500");
    await expect(control).toHaveCSS("line-height", "20px");
  }
  await page.screenshot({ path: info.outputPath("floating-image-actions.png") });

  const size = page.getByRole("combobox", { name: /^Размер изображения:/ });
  await expect(size).toHaveCSS("border-top-width", "0px");
  await size.focus();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Shift+Tab");
  await expect(size).toBeFocused();
  await expect(size).toHaveCSS("outline-style", "solid");
  await expect(size).toHaveCSS("border-top-width", "0px");
  await size.click();
  await page.getByRole("option", { name: "Средний", exact: true }).click();
  await expect(size).toHaveText("Средний");
  await page.screenshot({ path: info.outputPath("image-actions-medium.png") });
  const handle = await block.locator('.image-resize-handle[data-side="right"]').boundingBox();
  await page.mouse.move(handle!.x + handle!.width / 2, handle!.y + handle!.height / 2);
  await page.mouse.down();
  await page.mouse.move(handle!.x + handle!.width / 2 + 13, handle!.y + handle!.height / 2, { steps: 4 });
  await page.mouse.up();
  await expect(size).toContainText("Произвольно");

  const caption = block.locator(".caption-input");
  await expect(caption).toHaveValue("Описание");
  const proseSize = await tail.evaluate((element) => parseFloat(getComputedStyle(element).fontSize));
  expect(await caption.evaluate((element) => parseFloat(getComputedStyle(element).fontSize))).toBeLessThan(proseSize);
  const secondaryColor = await page.evaluate(() => {
    const probe = document.body.appendChild(document.createElement("span"));
    probe.style.color = "var(--text-secondary)";
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  });
  await expect(caption).toHaveCSS("color", secondaryColor);
  await page.getByRole("button", { name: "Дополнительно", exact: true }).click();
  await expect(page.getByRole("menuitem", { name: "Альтернативный текст", exact: true })).toHaveCount(0);
  await page.getByRole("menuitem", { name: "Подпись", exact: true }).click();
  await expect(caption).toBeFocused();
  await caption.fill("Общая подпись");
  await expect(image).toHaveAttribute("alt", "Общая подпись");
  await expectSavedMarkdown(page, date, /!\[Общая подпись\|\d+\].*"Общая подпись"/);
  await page.reload();
  await expect(page.locator(".ProseMirror")).toHaveAttribute("contenteditable", "true");
  await expect(image).toHaveAttribute("src", src);
  await expect(image).toHaveAttribute("alt", "Общая подпись");
  await expect(caption).toHaveValue("Общая подпись");
  await page.screenshot({ path: info.outputPath("unified-image-caption.png") });
});

test("Image controls: responsive presets, replacement, reload and undo keep block metadata", async ({
  page,
  isMobile,
}, info) => {
  const { block, date, src } = await imageNote(page);
  const image = block.locator(".image-wrapper img");
  const originalFiles = readdirSync(media);
  const column = await block.evaluate((element) => Math.floor(element.getBoundingClientRect().width));
  for (const [label, fraction] of [
    ["Маленький", 0.25],
    ["Средний", 0.5],
    ["Большой", 0.75],
    ["По ширине", 1],
  ] as const) {
    if (isMobile) await image.tap();
    else await image.click();
    const size = page.getByRole("combobox", { name: /^Размер изображения:/ });
    const option = page.getByRole("option", { name: label, exact: true });
    if (isMobile) {
      await size.tap();
      await option.tap();
    } else {
      await size.click();
      await option.click();
    }
    await expect(page.getByRole("listbox")).toBeHidden();
    await expect(block).toHaveAttribute("data-display-width", String(Math.round(column * fraction)));
  }
  expect(readdirSync(media)).toEqual(originalFiles);
  await page.screenshot({ path: info.outputPath("image-actions.png") });
  await expectSavedMarkdown(page, date, new RegExp(`Описание\\|${column}`));

  await image.click();
  const chooserOpened = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Заменить", exact: true }).click();
  const chooser = await chooserOpened;
  await chooser.setFiles({
    name: "portrait.png",
    mimeType: "image/png",
    buffer: Buffer.from(
      await page.evaluate(() => {
        const canvas = document.createElement("canvas");
        canvas.width = 120;
        canvas.height = 240;
        const ctx = canvas.getContext("2d")!;
        ctx.fillStyle = "#008080";
        ctx.fillRect(0, 0, 120, 240);
        return canvas.toDataURL().split(",")[1];
      }),
      "base64",
    ),
  });
  await expect(image).not.toHaveAttribute("src", src);
  await expect(image).toHaveAttribute("alt", "Описание");
  await expect(block.locator(".caption-input")).toHaveValue("Описание");
  await expect(block).toHaveAttribute("data-display-width", String(column));
  await expect
    .poll(() =>
      image.evaluate((element: HTMLImageElement) =>
        element.complete ? element.naturalHeight / element.naturalWidth : 0,
      ),
    )
    .toBe(2);
  const replacedSource = await image.getAttribute("src");
  await page.locator(".ProseMirror").focus();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(image).toHaveAttribute("src", src);
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect(image).toHaveAttribute("src", replacedSource!);
  // The disposable library's directory name can itself contain a UUID.
  const newId = decodeURIComponent(replacedSource!).match(/\/([a-f0-9-]{36})\.\w+$/)?.[1];
  expect(newId).toBeTruthy();
  await expectSavedMarkdown(page, date, new RegExp("/api/images/" + newId));
  await expectSavedMarkdown(page, date, /Описание\|\d+.*Подпись/);
  await page.reload();
  await expect(page.locator(".ProseMirror")).toHaveAttribute("contenteditable", "true");
  await expect(block).toHaveAttribute("data-display-width", String(column));
  await expect(image).toHaveAttribute("alt", "Описание");
  await expect(page.locator(".ProseMirror")).toContainText("Перед фото");
  await expect(page.locator(".ProseMirror")).toContainText("После фото");
});

async function cropGeometry(dialog: Locator) {
  return dialog.locator("cropper-canvas").evaluate((canvas) => {
    const image = canvas.querySelector("cropper-image") as HTMLElement & { $getTransform(): number[] };
    const selection = canvas.querySelector("cropper-selection") as HTMLElement & {
      x: number;
      y: number;
      width: number;
      height: number;
    };
    const view = canvas.getBoundingClientRect();
    const bounds = image.getBoundingClientRect();
    return {
      frame: { x: selection.x, y: selection.y, width: selection.width, height: selection.height },
      image: { x: bounds.x - view.x, y: bounds.y - view.y, width: bounds.width, height: bounds.height },
      matrix: image.$getTransform(),
      viewport: { width: canvas.clientWidth, height: canvas.clientHeight },
    };
  });
}

function expectCropInside(state: Awaited<ReturnType<typeof cropGeometry>>) {
  expect(state.frame.width).toBeGreaterThan(0);
  expect(state.frame.height).toBeGreaterThan(0);
  expect(state.frame.x).toBeGreaterThanOrEqual(Math.max(0, state.image.x) - 0.1);
  expect(state.frame.y).toBeGreaterThanOrEqual(Math.max(0, state.image.y) - 0.1);
  expect(state.frame.x + state.frame.width).toBeLessThanOrEqual(
    Math.min(state.viewport.width, state.image.x + state.image.width) + 0.1,
  );
  expect(state.frame.y + state.frame.height).toBeLessThanOrEqual(
    Math.min(state.viewport.height, state.image.y + state.image.height) + 0.1,
  );
}

test("Image controls: crop frame moves over a fixed image and exports the selected pixels", async ({
  page,
  isMobile,
  browserName,
}, info) => {
  const { block, date, src } = await imageNote(page);
  await block.locator(".image-wrapper img").click();
  await page.getByRole("button", { name: "Редактировать", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Редактировать изображение" });
  await expect(dialog.getByRole("button", { name: "Сохранить", exact: true })).toBeEnabled();
  await expect(
    dialog.getByText("Перемещайте и меняйте размер рамки, чтобы выбрать нужную область фотографии.", { exact: true }),
  ).toBeVisible();
  const selection = dialog.locator("cropper-selection");
  await expect(selection).toHaveAttribute("movable", "");
  await expect(dialog.locator("cropper-image")).not.toHaveAttribute("translatable");
  await expect(dialog.locator('cropper-canvas > cropper-handle[action="move"]')).toHaveCount(0);
  const initial = await cropGeometry(dialog);
  expectCropInside(initial);
  expect(initial.frame.width).toBeCloseTo(initial.image.width, 1);
  expect(initial.frame.height).toBeCloseTo(initial.image.height, 1);
  const touch = isMobile && browserName === "chromium" ? await page.context().newCDPSession(page) : null;
  if (isMobile && !touch)
    info.annotations.push({
      type: "limitation",
      description: "WebKit: touch pointer events exercise Cropper; native pan/pinch still require an iPhone.",
    });
  const drag = async (target: Locator, dx: number, dy: number) => {
    const rect = (await target.boundingBox())!;
    const canvas = (await dialog.locator("cropper-canvas").boundingBox())!;
    const x = Math.max(canvas.x + 2, Math.min(canvas.x + canvas.width - 2, rect.x + rect.width / 2));
    const y = Math.max(canvas.y + 2, Math.min(canvas.y + canvas.height - 2, rect.y + rect.height / 2));
    if (!isMobile) {
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + dx, y + dy, { steps: 8 });
      await page.mouse.up();
    } else if (touch) {
      await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
      for (let step = 1; step <= 8; step++) {
        await touch.send("Input.dispatchTouchEvent", {
          type: "touchMove",
          touchPoints: [{ x: x + (dx * step) / 8, y: y + (dy * step) / 8 }],
        });
        await page.waitForTimeout(16);
      }
      await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    } else {
      await target.evaluate(
        (element, { x, y, dx, dy }) => {
          const pointer = (type: string, x: number, y: number) =>
            new PointerEvent(type, {
              bubbles: true,
              composed: true,
              cancelable: true,
              pointerId: 9,
              pointerType: "touch",
              isPrimary: true,
              button: 0,
              buttons: type === "pointerup" ? 0 : 1,
              clientX: x,
              clientY: y,
            });
          element.dispatchEvent(pointer("pointerdown", x, y));
          for (let step = 1; step <= 8; step++)
            element.ownerDocument.dispatchEvent(pointer("pointermove", x + (dx * step) / 8, y + (dy * step) / 8));
          element.ownerDocument.dispatchEvent(pointer("pointerup", x + dx, y + dy));
        },
        { x, y, dx, dy },
      );
    }
  };
  const move = selection.locator('cropper-handle[action="move"]');
  await drag(move, 12, 12);
  expect((await cropGeometry(dialog)).frame).toEqual(initial.frame);
  expect((await cropGeometry(dialog)).matrix).toEqual(initial.matrix);
  await drag(selection.locator('[action="se-resize"]'), -48, -36);
  const reduced = await cropGeometry(dialog);
  expect(reduced.frame.width).toBeLessThan(initial.frame.width - 30);
  expect(reduced.frame.height).toBeLessThan(initial.frame.height - 20);
  expect(reduced.matrix).toEqual(initial.matrix);
  for (const [dx, dy] of [
    [8, 0],
    [-8, 0],
    [0, 8],
    [0, -8],
  ]) {
    const before = await cropGeometry(dialog);
    await drag(move, dx!, dy!);
    const after = await cropGeometry(dialog);
    expect(after.matrix).toEqual(before.matrix);
    expect(after.frame.width).toBeCloseTo(before.frame.width);
    expect(after.frame.height).toBeCloseTo(before.frame.height);
    expect(after.frame.x - before.frame.x).toBeCloseTo(dx!, 0);
    expect(after.frame.y - before.frame.y).toBeCloseTo(dy!, 0);
    expectCropInside(after);
  }
  for (const [side, dx, dy] of [
    ["n", 0, 4],
    ["e", -4, 0],
    ["s", 0, -4],
    ["w", 4, 0],
    ["ne", -4, 4],
    ["nw", 4, 4],
    ["se", -4, -4],
    ["sw", 4, -4],
  ] as const) {
    const before = await cropGeometry(dialog);
    await drag(selection.locator(`[action="${side}-resize"]`), dx, dy);
    const after = await cropGeometry(dialog);
    expect(after.frame.width * after.frame.height).toBeLessThan(before.frame.width * before.frame.height);
    if (side === "e") expect(after.frame.height).toBeCloseTo(before.frame.height);
    if (side === "s") expect(after.frame.width).toBeCloseTo(before.frame.width);
    expect(after.matrix).toEqual(initial.matrix);
    expectCropInside(after);
  }
  await selection.evaluate((element) => {
    const frame = element as HTMLElement & {
      $moveTo(x: number, y: number): void;
      $resize(action: string, dx: number, dy: number): void;
    };
    frame.$moveTo(-10000, -10000);
    frame.$resize("se-resize", 10000, 10000);
  });
  expectCropInside(await cropGeometry(dialog));
  for (const [label, ratio] of [
    ["Свободно", 0],
    ["Исходные", 640 / 360],
    ["1:1", 1],
    ["4:3", 4 / 3],
    ["3:4", 3 / 4],
    ["16:9", 16 / 9],
  ] as const) {
    await dialog.getByRole("button", { name: label, exact: true }).click();
    const state = await cropGeometry(dialog);
    expectCropInside(state);
    if (ratio) expect(state.frame.width / state.frame.height).toBeCloseTo(ratio, 3);
    expect(state.matrix).toEqual(initial.matrix);
  }
  await dialog.getByRole("button", { name: "1:1", exact: true }).click();
  await drag(selection.locator('[action="e-resize"]'), -8, 0);
  let state = await cropGeometry(dialog);
  expect(state.frame.width / state.frame.height).toBeCloseTo(1, 3);
  await dialog.getByRole("group", { name: /^Область кадрирования/ }).focus();
  const beforeKeys = await cropGeometry(dialog);
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Shift+ArrowLeft");
  state = await cropGeometry(dialog);
  expect(state.matrix).toEqual(beforeKeys.matrix);
  expect(state.frame.x).toBeCloseTo(beforeKeys.frame.x + 8);
  expect(state.frame.width).toBeLessThan(beforeKeys.frame.width);
  expect(state.frame.width / state.frame.height).toBeCloseTo(1, 3);
  for (const label of [
    "Повернуть вправо на 90°",
    "Повернуть влево на 90°",
    "Отразить слева направо",
    "Отразить сверху вниз",
  ]) {
    await dialog.getByRole("button", { name: label, exact: true }).click();
    const before = await cropGeometry(dialog);
    expectCropInside(before);
    await drag(move, 6, 0);
    state = await cropGeometry(dialog);
    expect(state.matrix).toEqual(before.matrix);
    expect(state.frame.x).toBeCloseTo(before.frame.x + 6, 0);
    expectCropInside(state);
  }
  const beforeZoom = await cropGeometry(dialog);
  await dialog.getByRole("button", { name: "Увеличить масштаб", exact: true }).click();
  const zoomed = await cropGeometry(dialog);
  expect(Math.hypot(zoomed.matrix[0]!, zoomed.matrix[1]!)).toBeGreaterThan(
    Math.hypot(beforeZoom.matrix[0]!, beforeZoom.matrix[1]!),
  );
  expect(zoomed.frame).toEqual(beforeZoom.frame);
  for (let step = 0; step < 8; step++) {
    await dialog.getByRole("button", { name: "Уменьшить масштаб", exact: true }).click();
    expectCropInside(await cropGeometry(dialog));
  }
  await page.screenshot({ path: info.outputPath("movable-crop-frame.png") });
  await dialog.getByRole("button", { name: "Сброс", exact: true }).click();
  expect((await cropGeometry(dialog)).matrix).toEqual(initial.matrix);
  expect((await cropGeometry(dialog)).frame).toEqual(initial.frame);
  const bounds = (await cropGeometry(dialog)).image;
  const scale = bounds.width / 640;
  await selection.evaluate(
    (element, frame) => {
      (element as HTMLElement & { $change(x: number, y: number, width: number, height: number): void }).$change(
        frame.x,
        frame.y,
        frame.width,
        frame.height,
      );
    },
    { x: bounds.x + 224 * scale, y: bounds.y + 144 * scale, width: 120 * scale, height: 80 * scale },
  );
  await dialog.getByRole("button", { name: "Сохранить", exact: true }).click();
  await expect(dialog).toBeHidden();
  const image = block.locator(".image-wrapper img");
  await expect(image).not.toHaveAttribute("src", src);
  await expect
    .poll(() => image.evaluate((i: HTMLImageElement) => [i.naturalWidth, i.naturalHeight]))
    .toEqual([120, 80]);
  const filename = decodeURIComponent((await image.getAttribute("src"))!)
    .split("/")
    .at(-1)!;
  expect(filename).toMatch(/^[a-f0-9-]{36}\.\w+$/);
  const bytes = readFileSync(join(media, filename));
  const pixels = await page.evaluate(async (base64) => {
    const blob = new Blob([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))]);
    const bitmap = await createImageBitmap(blob);
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext("2d")!;
    ctx.drawImage(bitmap, 0, 0);
    return Array.from(ctx.getImageData(0, 0, 120, 80).data);
  }, bytes.toString("base64"));
  // The selected source ROI crosses the patch's right/bottom edges at pixel 40.
  // Alpha distinguishes the exact edge without depending on lossy WebP chroma.
  for (const [left, top, alpha] of [
    [5, 5, 255],
    [39, 10, 255],
    [40, 10, 128],
    [10, 39, 255],
    [10, 40, 128],
    [119, 79, 128],
  ] as const) {
    const offset = (top * 120 + left) * 4;
    const pixel = pixels.slice(offset, offset + 4);
    expect(Math.abs(pixel[3]! - alpha)).toBeLessThanOrEqual(1);
    if (left === 5 && top === 5) {
      expect(pixel[0]).toBeGreaterThan(230);
      expect(pixel[1]).toBeGreaterThan(90);
      expect(pixel[2]).toBeLessThan(30);
    }
    if (left === 119) expect(pixel[2]).toBeGreaterThan(150);
  }
  await expectSavedMarkdown(page, date, /Описание\|320.*Подпись/);
  await touch?.detach();
});
