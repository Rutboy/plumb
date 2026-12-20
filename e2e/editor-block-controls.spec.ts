import { test, readNote, today } from "./fixtures";
import { expect } from "@playwright/test";
import {
  expectMenuNearBlock,
  firstRenderedLine,
  expectHandleOnFirstLine,
  putMarkdownNote,
  expectSavedMarkdown,
  openDesktopBlockMenu,
  transformDesktopBlock,
} from "./editor-formatting-helpers";

test.describe("desktop BlockEdit regression", () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });

    const date = today;
    await putMarkdownNote(
      page,
      date,
      "Первый абзац\n\nВторой абзац\n\nТретий абзац\n\n- Первый пункт\n- Второй пункт\n\n> Цитата\n\nФинал",
    );
    await page.reload();
    await expect(page.locator(".ProseMirror")).toBeVisible();
    await expect(page.locator(".ProseMirror")).toHaveAttribute("contenteditable", "true");
  });

  test("long paragraph anchors BlockEdit to its first rendered line", async ({ page }, testInfo) => {
    const date = today;
    const markdown = "Длинный абзац с переносами и предсказуемым управлением блока. ".repeat(45);
    await putMarkdownNote(page, date, markdown);
    await page.reload();
    const paragraph = page.locator(".ProseMirror > p").first();
    const handle = page.locator(".editor-block-handle");
    await expect(paragraph).toHaveText(markdown);
    await paragraph.hover({ position: { x: 40, y: 12 } });
    await expect(handle).toBeVisible();
    await handle.evaluate((element) =>
      Promise.allSettled(element.getAnimations().map((animation) => animation.finished)),
    );
    const [line, blockBounds, handleBounds] = await Promise.all([
      firstRenderedLine(paragraph),
      paragraph.boundingBox(),
      handle.boundingBox(),
    ]);
    await testInfo.attach("paragraph-geometry", {
      body: JSON.stringify({ line, blockBounds, handleBounds }),
      contentType: "application/json",
    });
    const screenshot = testInfo.outputPath("paragraph.png");
    await page.screenshot({ path: screenshot });
    await testInfo.attach("paragraph", { path: screenshot, contentType: "image/png" });
    expect(blockBounds!.height).toBeGreaterThan(line.height * 10);
    await expectHandleOnFirstLine(paragraph, handle);
    const control = (await handle.boundingBox())!;
    expect(Math.abs(control.y + control.height / 2 - blockBounds!.y - blockBounds!.height / 2)).toBeGreaterThan(
      line.height * 3,
    );
  });

  const longText = "Первая строка содержимого и продолжение длинного текстового блока. ".repeat(16);
  for (const scenario of [
    { name: "short paragraph", markdown: "Короткий абзац", selector: ":scope > p", text: "Короткий абзац" },
    ...[1, 2, 3].map((level) => ({
      name: `H${level}`,
      markdown: `${"#".repeat(level)} ${longText}`,
      selector: `h${level}`,
      text: longText,
    })),
    { name: "bullet list", markdown: `- ${longText}`, selector: "li", text: longText },
    { name: "ordered list", markdown: `1. ${longText}`, selector: "li", text: longText },
    { name: "task list", markdown: `- [ ] ${longText}`, selector: "li", text: longText },
    { name: "blockquote", markdown: `> ${longText}\n>\n> Второй абзац цитаты`, selector: "blockquote", text: longText },
    {
      name: "callout",
      markdown: `> [!note]\n> ${longText}\n>\n> Второй абзац врезки`,
      selector: ".kakdela-callout",
      text: longText,
    },
    {
      name: "code block",
      markdown: `\`\`\`\n${Array.from({ length: 12 }, (_, index) => `line ${index}`).join("\n")}\n\`\`\``,
      selector: "pre",
      text: "line 11",
    },
  ]) {
    test(`${scenario.name} anchors BlockEdit to its first rendered line`, async ({ page }, testInfo) => {
      const date = today;
      await putMarkdownNote(page, date, scenario.markdown);
      await page.reload();
      await expect(page.locator(".ProseMirror")).toHaveAttribute("contenteditable", "true");
      const block = page.locator(".ProseMirror").locator(scenario.selector).first();
      // Resolve the text target only after the reloaded editor mounts the block.
      // An early count() can choose the task-list checkbox area instead of its text.
      await expect(block).toBeVisible();
      // Reload may first hydrate the previous cached document. Wait for the
      // canonical replacement before hovering a node that it would remove.
      await expect(block).toContainText(scenario.text);
      const handle = page.locator(".editor-block-handle");
      const text = block.locator("p").first();
      const target = (await text.count()) ? text : block;
      await target.hover({ position: { x: 40, y: 12 } });
      await expect(handle).toBeVisible();
      await expectHandleOnFirstLine(block, handle);
      const screenshot = testInfo.outputPath("first-line.png");
      await page.screenshot({ path: screenshot });
      await testInfo.attach(scenario.name, { path: screenshot, contentType: "image/png" });
    });
  }

  test("nested list anchors each item to its own first line", async ({ page }, testInfo) => {
    const date = today;
    await putMarkdownNote(page, date, `- Родительский пункт\n  - ${longText}\n    - ${longText}\n- Соседний пункт`);
    await page.reload();
    const paragraphs = page.locator(".ProseMirror li p");
    const handle = page.locator(".editor-block-handle");
    await expect(paragraphs).toHaveCount(4);
    await expect(paragraphs.first()).toHaveText("Родительский пункт");
    for (const index of [0, 1, 2, 1, 0, 3]) {
      const paragraph = paragraphs.nth(index);
      await paragraph.hover({ position: { x: 40, y: 12 } });
      await expect(handle).toBeVisible();
      await expectHandleOnFirstLine(paragraph, handle);
      if (index === 1) await page.screenshot({ path: testInfo.outputPath("nested-list.png") });
    }
  });

  test("first line anchor stays attached at both viewport edges", async ({ page }) => {
    const date = today;
    await putMarkdownNote(page, date, `${longText.repeat(2)}\n\nГраница viewport\n\n${longText}`);
    await page.reload();
    const paragraph = page.locator(".ProseMirror > p").nth(1);
    await expect(paragraph).toHaveText("Граница viewport");
    await expect(page.locator(".ProseMirror")).toHaveAttribute("contenteditable", "true");
    const handle = page.locator(".editor-block-handle");
    // The first available content line starts below the compact note header.
    // Keep the handle anchored there and at the bottom viewport edge.
    for (const centre of [72, 888, 72]) {
      const line = await firstRenderedLine(paragraph);
      await page
        .locator(".journal-content")
        .evaluate((element, delta) => element.scrollBy(0, delta), line.y + line.height / 2 - centre);
      await expect
        .poll(async () => {
          const current = await firstRenderedLine(paragraph);
          return Math.abs(current.y + current.height / 2 - centre);
        })
        .toBeLessThan(1);
      const bounds = (await paragraph.boundingBox())!;
      await page.mouse.move(bounds.x + 40, centre);
      await expect(handle).toBeVisible();
      await expectHandleOnFirstLine(paragraph, handle);
    }
  });

  test("first line anchor follows reflow, content edits and scroll without pointer movement", async ({ page }) => {
    const date = today;
    await putMarkdownNote(page, date, `> [!note]\n> ${longText}\n\n${longText}`);
    await page.reload();
    const editor = page.locator(".ProseMirror");
    const callout = editor.locator(".kakdela-callout");
    const paragraph = callout.locator("p").first();
    const handle = page.locator(".editor-block-handle");
    await paragraph.hover({ position: { x: 40, y: 12 } });
    await expectHandleOnFirstLine(paragraph, handle);
    const initialHeight = (await callout.boundingBox())!.height;
    await editor.evaluate((element) => {
      element.style.width = "420px";
    });
    await expect.poll(async () => (await callout.boundingBox())!.height).toBeGreaterThan(initialHeight);
    await expectHandleOnFirstLine(paragraph, handle);
    await page.setViewportSize({ width: 1100, height: 900 });
    await expectHandleOnFirstLine(paragraph, handle);
    // A container resize must re-measure the content inset, not reuse its old line rect.
    const initialLine = await firstRenderedLine(paragraph);
    const padding = await callout.evaluate((element) => parseFloat(getComputedStyle(element).paddingTop));
    // Change layout through CSS; PM correctly repairs direct DOM attribute edits.
    await page.addStyleTag({ content: `.ProseMirror .kakdela-callout { padding-top: ${padding + 35}px !important; }` });
    await expect.poll(async () => (await firstRenderedLine(paragraph)).y).toBeGreaterThan(initialLine.y + 30);
    await expectHandleOnFirstLine(paragraph, handle);
    await paragraph.click({ position: { x: 40, y: 12 } });
    await page.keyboard.press("ControlOrMeta+Home");
    await page.keyboard.type("Edited first line. ");
    await expectHandleOnFirstLine(paragraph, handle);
    await expectSavedMarkdown(page, date, /Edited first line\./);
    const beforeScroll = await firstRenderedLine(paragraph);
    await paragraph.evaluate((element) => {
      let ancestor = element.parentElement;
      while (ancestor && ancestor.scrollHeight <= ancestor.clientHeight) ancestor = ancestor.parentElement;
      if (!ancestor) throw new Error("Expected a scrolling ancestor");
      ancestor.scrollTop += 40;
    });
    await expect.poll(async () => (await firstRenderedLine(paragraph)).y).toBeLessThan(beforeScroll.y - 20);
    await expectHandleOnFirstLine(paragraph, handle);
  });

  test("keyboard caret and typing keep all controls on the active block", async ({ page }) => {
    const paragraphs = page.locator(".ProseMirror > p");
    const handle = page.locator(".editor-block-handle");
    const grip = page.getByRole("button", { name: "Действия блока", exact: true });
    await paragraphs.first().click();
    await page.keyboard.press("Home");
    await expect
      .poll(() =>
        paragraphs.first().evaluate((paragraph) => {
          const selection = paragraph.ownerDocument.getSelection();
          if (!selection?.isCollapsed || !selection.anchorNode || !paragraph.contains(selection.anchorNode))
            return false;
          const beforeCaret = paragraph.ownerDocument.createRange();
          beforeCaret.selectNodeContents(paragraph);
          beforeCaret.setEnd(selection.anchorNode, selection.anchorOffset);
          return beforeCaret.toString() === "";
        }),
      )
      .toBe(true);
    await expect(grip).toBeVisible();
    await page.keyboard.press("ArrowDown");
    await expect
      .poll(() =>
        paragraphs.nth(1).evaluate((paragraph) => {
          const selection = paragraph.ownerDocument.getSelection();
          return Boolean(selection?.isCollapsed && selection.anchorNode && paragraph.contains(selection.anchorNode));
        }),
      )
      .toBe(true);
    await expectHandleOnFirstLine(paragraphs.nth(1), handle);
    for (const name of ["Добавить блок", "Преобразовать блок", "Действия блока"]) {
      await expect(page.getByRole("button", { name, exact: true })).toBeVisible();
    }
    await page.keyboard.type("X");
    await expect(paragraphs.nth(1)).toContainText("X");
    await expect(grip).toBeVisible();
    await page.keyboard.press("ArrowUp");
    await expectMenuNearBlock(paragraphs.first(), handle);
    await expect(grip).toBeVisible();
  });

  test("block actions preserve a backwards native range and resume editing after Escape", async ({ page }) => {
    const editor = page.locator(".ProseMirror");
    const paragraphs = editor.locator(":scope > p");
    const first = paragraphs.first();
    await first.click();
    await first.hover();
    await editor.evaluate((element) => {
      const [a, b] = Array.from(element.querySelectorAll(":scope > p"));
      element.ownerDocument.getSelection()!.setBaseAndExtent(b!.firstChild!, 5, a!.firstChild!, 2);
    });
    const readSelection = () =>
      editor.evaluate((element) => {
        const selection = element.ownerDocument.getSelection()!;
        return { text: selection.toString(), anchor: selection.anchorOffset, head: selection.focusOffset };
      });
    const original = await readSelection();
    const grip = page.getByRole("button", { name: "Действия блока", exact: true });
    await grip.click();
    const menu = page.getByRole("menu", { name: "Действия блока · 2 блока", exact: true });
    await expect(menu).toBeVisible();
    expect(await readSelection()).toEqual(original);
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(editor).toBeFocused();
    expect(await readSelection()).toEqual(original);
  });

  for (const scenario of [
    { name: "paragraph", markdown: "Первый абзац\n\nВторой абзац", selector: ":scope > p" },
    { name: "list", markdown: "- Первый пункт\n- Второй пункт", selector: "li p" },
    { name: "task list", markdown: "- [ ] Первая задача\n- [ ] Вторая задача", selector: "li p" },
    { name: "blockquote", markdown: "> Цитата\n>\n> Второй абзац цитаты", selector: "blockquote p" },
  ]) {
    test(`${scenario.name}: Home survives focus repair and delayed selectionchange`, async ({ page }) => {
      const date = today;
      await putMarkdownNote(page, date, scenario.markdown);
      await page.reload();
      const editor = page.locator(".ProseMirror");
      const paragraph = editor.locator(scenario.selector).first();
      await expect(editor).toHaveAttribute("contenteditable", "true");
      await expect(paragraph).toBeVisible();
      const text = await paragraph.innerText();
      await page.clock.install();
      await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));
      await paragraph.click();
      // Model the event-order race, rather than hoping a busy runner hits it:
      // native navigation occurs before PM's selectionchange task, while its
      // already scheduled 20ms focus repair is allowed to run in between.
      const deferredSelection = await page.evaluateHandle(() => {
        const defer = (event: Event) => event.stopImmediatePropagation();
        document.addEventListener("selectionchange", defer, true);
        return { release: () => document.removeEventListener("selectionchange", defer, true) };
      });
      try {
        await page.keyboard.press("Home");
        await page.clock.runFor(20);
        await expect
          .poll(() =>
            paragraph.evaluate((element) => {
              const selection = element.ownerDocument.getSelection();
              if (!selection?.isCollapsed || !selection.focusNode || !element.contains(selection.focusNode))
                return null;
              const before = element.ownerDocument.createRange();
              before.selectNodeContents(element);
              before.setEnd(selection.focusNode, selection.focusOffset);
              return before.toString();
            }),
          )
          .toBe("");
        await expectHandleOnFirstLine(paragraph, page.locator(".editor-block-handle"));
        await page.keyboard.press("Shift+ArrowRight");
        expect(await page.evaluate(() => getSelection()?.toString())).toBe(text[0]);
      } finally {
        await deferredSelection.evaluate((deferred) => deferred.release());
        await deferredSelection.dispose();
      }
      // Only the focus/navigation ordering is controlled; Radix's ordinary
      // closing/focus lifecycle runs with the clock resumed.
      await page.clock.resume();
      await paragraph.hover();
      const trigger = page.getByRole("button", { name: "Преобразовать блок", exact: true });
      for (const close of ["trigger", "outside", "escape"] as const) {
        await trigger.click();
        await expect(editor.locator(".kakdela-block-transform-preview")).toHaveCount(1);
        if (close === "trigger") await trigger.click();
        if (close === "outside") await editor.locator(scenario.selector).nth(1).click();
        if (close === "escape") await page.keyboard.press("Escape");
        await expect(editor.locator(".kakdela-block-transform-preview")).toHaveCount(0);
        if (close === "trigger") expect(await page.evaluate(() => getSelection()?.toString())).toBe(text[0]);
        await paragraph.hover();
      }
      await expect(editor).toBeFocused();
    });
  }

  test("extended pointer gutters follow blocks and stop outside the zone", async ({ page }) => {
    const editor = page.locator(".ProseMirror");
    const paragraphs = editor.locator(":scope > p");
    const handle = page.locator(".editor-block-handle");
    // The very first hover may start in the gutter, before focus or text hover.
    await expect(handle.locator("button")).toHaveCount(3);
    const bounds = (await editor.boundingBox())!;
    const width = await handle.evaluate((element) => element.getBoundingClientRect().width);
    for (const x of [bounds.x - width / 2, bounds.x + bounds.width + 24]) {
      for (const index of [1, 2, 0]) {
        const block = (await paragraphs.nth(index).boundingBox())!;
        await page.mouse.move(x, block.y + block.height / 2);
        await expect(handle).toBeVisible();
        await expect
          .poll(async () => {
            const control = (await handle.boundingBox())!;
            return Math.abs(control.y + control.height / 2 - block.y - block.height / 2);
          })
          .toBeLessThan(3);
      }
    }
    const first = (await paragraphs.first().boundingBox())!;
    await page.mouse.move(bounds.x - width - 40, first.y + first.height / 2);
    await expect(handle).toBeHidden();
    await page.mouse.move(bounds.x - width / 2, first.y + first.height / 2);
    await expect(handle).toBeVisible();
    await page.mouse.move(bounds.x + bounds.width + 48, first.y + first.height / 2);
    await expect(handle).toBeHidden();
  });

  test("BlockMenu tooltips do not intercept pointer movement to the paragraph above", async ({ page }) => {
    const paragraphs = page.locator(".ProseMirror > p");
    const handle = page.locator(".editor-block-handle");

    for (const { buttonName, tooltipText } of [
      { buttonName: "Преобразовать блок", tooltipText: "Преобразовать текущий блок" },
      { buttonName: "Добавить блок", tooltipText: "Добавить новый блок" },
    ]) {
      const current = paragraphs.nth(2);
      const above = paragraphs.nth(1);
      await current.hover({ position: { x: 40, y: 12 } });
      await expectHandleOnFirstLine(current, handle);

      const button = handle.getByRole("button", { name: buttonName, exact: true });
      await button.hover();
      const tooltip = page.getByRole("tooltip", { name: tooltipText });
      await expect(tooltip).toBeVisible();
      const tip = (await tooltip.boundingBox())!;
      const tipCenter = { x: tip.x + tip.width / 2, y: tip.y + tip.height / 2 };
      // The visible portal must not be the pointer target even before it closes.
      expect(
        await page.evaluate(
          ({ x, y }) => document.elementFromPoint(x, y)?.closest('[data-slot="tooltip-content"]') !== null,
          tipCenter,
        ),
      ).toBe(false);

      const buttonBox = (await button.boundingBox())!;
      await page.mouse.move(buttonBox.x + buttonBox.width / 2, buttonBox.y + buttonBox.height / 2);
      await page.mouse.move(tipCenter.x, tipCenter.y, { steps: 8 });
      await expect(tooltip).toBeHidden();
      const target = (await above.boundingBox())!;
      await page.mouse.move(target.x + 40, target.y + 12, { steps: 12 });
      await expectHandleOnFirstLine(above, handle);
    }
  });

  for (const timing of ["normal", "keyup", "pointer"] as const) {
    const title =
      timing === "normal"
        ? "drag after keyboard activation moves exactly the active block"
        : timing === "keyup"
          ? "drag on navigation keyup uses the native caret before selectionchange"
          : "pointer drag supersedes the previous keyboard target";
    test(title, async ({ page }) => {
      const editor = page.locator(".ProseMirror");
      const paragraphs = editor.locator(":scope > p");
      const handle = page.locator(".editor-block-handle");
      await paragraphs.first().click();
      await page.keyboard.press("Home");
      const earlyDrag =
        timing === "keyup"
          ? await editor.evaluateHandle((element) => {
              const result = { started: false };
              // Real browser arrow navigation, but start the drag on keyup so it cannot
              // depend on a later selectionchange task or another Playwright round trip.
              const startDrag = (event: Event) => {
                if ((event as KeyboardEvent).key !== "ArrowDown") return;
                element.removeEventListener("keyup", startDrag);
                element
                  .parentElement!.querySelector(".editor-block-drag-handle")!
                  .dispatchEvent(new MouseEvent("mousedown", { button: 0, bubbles: true }));
                result.started = true;
              };
              element.addEventListener("keyup", startDrag);
              return result;
            })
          : null;
      await page.keyboard.press("ArrowDown");
      if (earlyDrag) {
        expect(await earlyDrag.jsonValue()).toEqual({ started: true });
        await earlyDrag.dispose();
      } else {
        // The active block is a UI contract; the native caret's DOM representation is not.
        await expectHandleOnFirstLine(paragraphs.nth(1), handle);
      }
      if (timing === "pointer") {
        await page.keyboard.press("ArrowDown");
        await expectHandleOnFirstLine(paragraphs.nth(2), handle);
        await paragraphs.nth(1).hover();
        await expectHandleOnFirstLine(paragraphs.nth(1), handle);
      }
      const grip = page.getByRole("button", { name: "Действия блока", exact: true });
      await expect(grip).toBeVisible();
      // The keyboard variants never hover the document again.
      if (timing !== "keyup") await grip.dispatchEvent("mousedown", { button: 0, bubbles: true });
      const dataTransfer = await page.evaluateHandle(() => new DataTransfer());
      await grip.dispatchEvent("dragstart", { dataTransfer, bubbles: true });
      expect(await dataTransfer.evaluate((data) => Array.from(data.types))).toEqual([
        "application/x-kakdela-block-move",
      ]);
      const target = (await paragraphs.last().boundingBox())!;
      const coordinates = { clientX: target.x + target.width / 2, clientY: target.y + target.height - 1 };
      const date = today;
      const initialRevision = (await readNote(page, date)).revision;
      await editor.dispatchEvent("dragover", { ...coordinates, dataTransfer, bubbles: true });
      await expect(page.locator(".kakdela-block-drag-preview")).toContainText("Второй абзац");
      expect((await readNote(page, date)).revision).toBe(initialRevision);
      await editor.dispatchEvent("drop", { ...coordinates, dataTransfer, bubbles: true });
      await expect(page.locator(".kakdela-block-drag-preview")).toHaveCount(0);
      await page.locator(".editor-block-handle").dispatchEvent("dragend", { dataTransfer, bubbles: true });
      await dataTransfer.dispose();
      await expect(paragraphs).toHaveText(["Первый абзац", "Третий абзац", "Финал", "Второй абзац"]);
      await expectSavedMarkdown(
        page,
        date,
        /^Первый абзац\n\nТретий абзац\n\n[-*+] Первый пункт\n[-*+] Второй пункт\n\n> Цитата\n\nФинал\n\nВторой абзац\n?$/,
      );
      await page.keyboard.press("ControlOrMeta+z");
      await expect(paragraphs).toHaveText(["Первый абзац", "Второй абзац", "Третий абзац", "Финал"]);
      await expectSavedMarkdown(
        page,
        date,
        /^Первый абзац\n\nВторой абзац\n\nТретий абзац\n\n[-*+] Первый пункт\n[-*+] Второй пункт\n\n> Цитата\n\nФинал\n?$/,
      );
    });
  }

  test("block drag opens a preview at a valid boundary only and restores the layout on cancel", async ({ page }) => {
    const editor = page.locator(".ProseMirror");
    const paragraphs = editor.locator(":scope > p");
    const date = today;
    const response = await readNote(page, date);

    const baseline = response.markdown;
    await paragraphs.nth(1).hover();
    const grip = page.getByRole("button", { name: "Действия блока", exact: true });
    await expect(grip).toBeVisible();
    await grip.dispatchEvent("mousedown", { button: 0, bubbles: true });
    const dataTransfer = await page.evaluateHandle(() => new DataTransfer());
    await grip.dispatchEvent("dragstart", { dataTransfer, bubbles: true });
    const third = paragraphs.nth(2);
    const initial = (await third.boundingBox())!;
    const following = editor.getByRole("list").first();
    const initialFollowing = (await following.boundingBox())!;
    const initialGap = initialFollowing.y - (initial.y + initial.height);
    const preview = page.locator(".kakdela-block-drag-preview");
    const line = page.locator(".kakdela-block-drag-line");
    const initialRevision = (await readNote(page, date)).revision;
    await editor.dispatchEvent("dragover", {
      dataTransfer,
      clientX: initial.x + 50,
      clientY: initial.y + 2,
      bubbles: true,
    });
    await expect(preview).toHaveCount(0);
    await expect(line).toHaveCount(0);
    await editor.dispatchEvent("dragover", {
      dataTransfer,
      clientX: initial.x + 50,
      clientY: initial.y + initial.height - 2,
      bubbles: true,
    });
    await expect(preview).toContainText("Второй абзац");
    await expect(line).toBeVisible();
    const boundary = (await line.boundingBox())!;
    const previewThird = (await third.boundingBox())!;
    const previewFollowing = (await following.boundingBox())!;
    expect(boundary.y + boundary.height / 2).toBeCloseTo(initial.y + initial.height, 0);
    expect(boundary.x).toBeCloseTo(initial.x, 0);
    expect(boundary.width).toBeCloseTo(initial.width, 0);
    expect(previewThird.y).toBeCloseTo(initial.y, 0);
    expect(previewFollowing.y - (previewThird.y + previewThird.height)).toBeCloseTo(initialGap, 0);
    expect((await readNote(page, date)).revision).toBe(initialRevision);
    expect(((await readNote(page, date)) as { markdown: string }).markdown).toBe(baseline);
    await page.locator(".editor-block-handle").dispatchEvent("dragend", { dataTransfer, bubbles: true });
    await expect(preview).toHaveCount(0);
    await expect(line).toHaveCount(0);
    const restoredThird = (await third.boundingBox())!;
    const restoredFollowing = (await following.boundingBox())!;
    expect(restoredFollowing.y - (restoredThird.y + restoredThird.height)).toBeCloseTo(initialGap, 0);
    expect(((await readNote(page, date)) as { markdown: string }).markdown).toBe(baseline);
    await dataTransfer.dispose();
  });

  test("list-item drag previews a sibling position and keeps Markdown intact on cancel", async ({ page }) => {
    const editor = page.locator(".ProseMirror");
    const list = editor.getByRole("list").first();
    const items = list.getByRole("listitem");
    const date = today;
    const baseline = ((await readNote(page, date)) as { markdown: string }).markdown;
    await items.nth(1).hover();
    const grip = page.getByRole("button", { name: "Действия блока", exact: true });
    await expect(grip).toBeVisible();
    await grip.dispatchEvent("mousedown", { button: 0, bubbles: true });
    const dataTransfer = await page.evaluateHandle(() => new DataTransfer());
    await grip.dispatchEvent("dragstart", { dataTransfer, bubbles: true });
    const first = (await items.first().boundingBox())!;
    await editor.dispatchEvent("dragover", {
      dataTransfer,
      clientX: first.x + 28,
      clientY: first.y + 2,
      bubbles: true,
    });
    await expect(page.locator(".kakdela-block-drag-preview")).toContainText("Второй пункт");
    expect(((await readNote(page, date)) as { markdown: string }).markdown).toBe(baseline);
    await page.locator(".editor-block-handle").dispatchEvent("dragend", { dataTransfer, bubbles: true });
    await expect(page.locator(".kakdela-block-drag-preview")).toHaveCount(0);
    await expect(items).toContainText(["Первый пункт", "Второй пункт"]);
    expect(((await readNote(page, date)) as { markdown: string }).markdown).toBe(baseline);
    await dataTransfer.dispose();
  });

  test("link preview collision hides block controls and preserves preview actions", async ({ page }) => {
    const date = today;
    await putMarkdownNote(page, date, "[Ссылка в тексте](https://example.com)\n\nДругой абзац");
    await page.reload();
    await expect(page.locator(".ProseMirror")).toHaveAttribute("contenteditable", "true");
    const editor = page.locator(".ProseMirror");
    const link = editor.locator("a");
    const handle = page.locator(".editor-block-handle");
    const preview = page.locator(".milkdown-link-preview");
    await editor.locator("p").last().click();
    await link.hover();
    await expect(preview).toBeVisible();
    await handle.evaluate((element) =>
      Promise.allSettled(element.getAnimations().map((animation) => animation.finished)),
    );
    const rect = await handle.evaluate((element) => {
      const box = element.getBoundingClientRect();
      return { x: box.x, y: box.y, height: box.height };
    });
    // Same real-rectangle collision regression as toolbar and link input.
    await preview.evaluate((element, box) => {
      Object.assign((element as HTMLElement).style, {
        position: "fixed",
        left: `${box.x}px`,
        top: `${box.y}px`,
      });
    }, rect);
    await expect(handle).toBeHidden();
    await expect(preview).toBeVisible();
    await preview.evaluate((element, box) => {
      (element as HTMLElement).style.top = `${box.y + box.height + 16}px`;
    }, rect);
    await expect(handle).toBeVisible();
    await preview.evaluate((element, box) => {
      (element as HTMLElement).style.top = `${box.y}px`;
    }, rect);
    await expect(handle).toBeHidden();
    const copy = preview.locator(".link-icon");
    await copy.hover();
    await page.waitForTimeout(150);
    await expect(preview).toBeVisible();
    await expect(handle).toBeHidden();
    expect(
      await copy.evaluate((element) => {
        const box = element.getBoundingClientRect();
        return element.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
      }),
    ).toBe(true);
    await page.screenshot({ path: test.info().outputPath("link-preview-collision.png") });
    await preview.locator(".link-edit-button").click();
    await expect(preview).toBeHidden();
    const input = page.locator(".milkdown-link-edit input");
    await expect(input).toBeFocused();
    await input.fill("https://example.com/edited");
    await input.press("Enter");
    await expect(link).toHaveAttribute("href", "https://example.com/edited");
    await editor.locator("p").last().hover();
    await expect(preview).toBeHidden();
    await expect(handle).toBeVisible();
    const menu = await openDesktopBlockMenu(page, editor.locator("p").last(), "Добавить блок");
    await expect(menu).toBeVisible();
    await page.keyboard.press("Escape");
  });

  for (const selected of [true, false]) {
    test(`link input collision hides block controls and restores them (selection=${selected})`, async ({ page }) => {
      const paragraph = page.locator(".ProseMirror > p").first();
      const handle = page.locator(".editor-block-handle");
      await paragraph.click();
      await paragraph.hover();
      await expect(handle).toBeVisible();
      if (selected) await paragraph.selectText();
      await page.keyboard.press("ControlOrMeta+k");
      const popup = page.locator(".milkdown-link-edit");
      const input = popup.locator("input");
      await expect(input).toBeFocused();
      // Freeze only this test's intentional collision geometry. Floating UI
      // continues updating inline coordinates asynchronously after opening.
      await page.addStyleTag({
        content: `.milkdown-link-edit[data-collision-fixture] {
        position: fixed !important;
        left: var(--collision-left) !important;
        top: var(--collision-top) !important;
      }`,
      });
      const expectOverlap = (overlap: boolean) =>
        expect
          .poll(() =>
            handle.evaluate((element) => {
              const popup = element.parentElement!.querySelector(".milkdown-link-edit")!;
              const a = element.getBoundingClientRect();
              const b = popup.getBoundingClientRect();
              return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
            }),
          )
          .toBe(overlap);
      await handle.evaluate((element) =>
        Promise.allSettled(element.getAnimations().map((animation) => animation.finished)),
      );
      const rect = await handle.evaluate((element) => {
        const box = element.getBoundingClientRect();
        return { x: box.x, y: box.y, height: box.height };
      });
      // Exercise actual overlapping/separated rectangles, as for toolbar collision.
      await popup.evaluate((element, box) => {
        const popup = element as HTMLElement;
        popup.dataset.collisionFixture = "true";
        popup.style.setProperty("--collision-left", `${box.x}px`);
        popup.style.setProperty("--collision-top", `${box.y}px`);
      }, rect);
      await expectOverlap(true);
      await expect(handle).toBeHidden();
      await expect(input).toBeVisible();
      await input.click();
      await input.fill("https://example.com/block-collision");
      await expect(page.getByRole("menu", { name: "Добавить блок", exact: true })).toBeHidden();
      await popup.evaluate((element, box) => {
        (element as HTMLElement).style.setProperty("--collision-top", `${box.y + box.height + 16}px`);
      }, rect);
      await expectOverlap(false);
      await expect(handle).toBeVisible();
      await expect(input).toBeFocused();
      await popup.evaluate((element, box) => {
        (element as HTMLElement).style.setProperty("--collision-top", `${box.y}px`);
      }, rect);
      await expectOverlap(true);
      await expect(handle).toBeHidden();
      await page.screenshot({ path: test.info().outputPath("link-input-collision.png") });
      await input.press("Enter");
      await expect(popup).toBeHidden();
      await expect(paragraph.locator("a")).toHaveAttribute("href", "https://example.com/block-collision");
      await page.keyboard.press("ArrowRight");
      await expect(handle).toBeVisible();
      const menu = await openDesktopBlockMenu(page, paragraph, "Добавить блок");
      await expect(menu).toBeVisible();
      await page.keyboard.press("Escape");
    });
  }

  test("toolbar collision hides only conflicting controls and restores after collapse", async ({ page }) => {
    const date = today;
    await putMarkdownNote(page, date, Array.from({ length: 30 }, (_, index) => `Абзац ${index + 1}`).join("\n\n"));
    await page.reload();
    await expect(page.locator(".ProseMirror")).toHaveAttribute("contenteditable", "true");
    const paragraphs = page.locator(".ProseMirror > p");
    const handle = page.locator(".editor-block-handle");
    const toolbar = page.locator(".milkdown-toolbar");
    await expect(paragraphs).toHaveCount(30);
    await paragraphs.nth(1).click();
    await expect(page.locator(".ProseMirror")).toBeFocused();
    await paragraphs.nth(1).selectText();
    await expect(toolbar).toBeVisible();
    // Hover the preceding block where a toolbar above the selection can overlap.
    await paragraphs.first().hover();
    const expectGeometryPriority = () =>
      expect
        .poll(() =>
          handle.evaluate((element) => {
            const toolbar = element.parentElement!.querySelector(".milkdown-toolbar")!;
            const a = element.getBoundingClientRect();
            const b = toolbar.getBoundingClientRect();
            const overlap = a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
            return overlap
              ? getComputedStyle(element).visibility === "hidden"
              : element.getAttribute("data-show") === "true";
          }),
        )
        .toBe(true);
    await expectGeometryPriority();
    // Exercise both overlapping and separated floating placements using the
    // actual handle bounds, including async Floating UI style notifications.
    await handle.evaluate((element) =>
      Promise.allSettled(element.getAnimations().map((animation) => animation.finished)),
    );
    const rect = await handle.evaluate((element) => {
      const box = element.getBoundingClientRect();
      return { x: box.x, y: box.y, width: box.width, height: box.height };
    });
    await toolbar.evaluate((element, box) => {
      Object.assign((element as HTMLElement).style, {
        position: "fixed",
        left: `${box.x}px`,
        top: `${box.y}px`,
      });
    }, rect);
    await expect(handle).toBeHidden();
    await expect(toolbar).toBeVisible();
    await toolbar.evaluate((element, box) => {
      (element as HTMLElement).style.top = `${box.y + box.height + 16}px`;
    }, rect);
    await expect(handle).toBeVisible();
    await toolbar.evaluate((element, box) => {
      (element as HTMLElement).style.top = `${box.y}px`;
    }, rect);
    await expect(handle).toBeHidden();
    await page.keyboard.press("ArrowRight");
    await expect(toolbar).toBeHidden();
    await expect(handle).toBeVisible();
    await expect(page.getByRole("button", { name: "Действия блока", exact: true })).toBeVisible();
    await toolbar.evaluate((element) => (element as HTMLElement).style.removeProperty("position"));
    await paragraphs.nth(10).selectText();
    await paragraphs.nth(9).hover();
    await expect(toolbar).toBeVisible();
    await expectGeometryPriority();
    const toolbarY = (await toolbar.boundingBox())!.y;
    const scroll = await page.evaluate(() => {
      const scroller = document.querySelector<HTMLElement>(".journal-content")!;
      const before = scroller.scrollTop;
      scroller.scrollBy(0, 40);
      return scroller.scrollTop - before;
    });
    expect(scroll).toBeGreaterThan(0);
    await expect.poll(async () => Math.abs((await toolbar.boundingBox())!.y - toolbarY + scroll)).toBeLessThan(2);
    await expectGeometryPriority();
    await page.setViewportSize({ width: 1280, height: 800 });
    await expectGeometryPriority();
    await page.keyboard.press("ArrowRight");
    await expect(handle).toBeVisible();
    await expectHandleOnFirstLine(paragraphs.nth(10), handle);
    // Resizing can put this caret block below the viewport. Its handle keeps
    // the first-line anchor; scroll the target into view before viewport bounds.
    await paragraphs.nth(10).scrollIntoViewIfNeeded();
    await expect(async () => {
      await expectMenuNearBlock(paragraphs.nth(10), handle);
    }).toPass({ timeout: 2_000 });
  });

  test("transform preview clears on trigger, outside click and Escape without changing selection", async ({ page }) => {
    const editor = page.locator(".ProseMirror");
    const first = editor.locator(":scope > p").first();
    const trigger = page.getByRole("button", { name: "Преобразовать блок", exact: true });
    const preview = editor.locator(".kakdela-block-transform-preview");
    await first.click();
    await page.keyboard.press("Home");
    await page.keyboard.press("Shift+ArrowRight");
    const selected = await page.evaluate(() => window.getSelection()?.toString());
    for (const close of ["trigger", "outside", "escape"] as const) {
      await first.hover();
      await trigger.click();
      await expect(preview).toHaveCount(1);
      await expect(first).toHaveClass(/kakdela-block-transform-preview/);
      if (close === "trigger") {
        // Late toolbar placement cannot dismiss an explicitly opened dropdown.
        const toolbar = page.locator(".milkdown-toolbar");
        const original = await toolbar.evaluate((element) => ({
          style: (element as HTMLElement).style.cssText,
          show: element.getAttribute("data-show"),
        }));
        const handle = page.locator(".editor-block-handle");
        const bounds = (await handle.boundingBox())!;
        await toolbar.evaluate((element, box) => {
          element.setAttribute("data-show", "true");
          Object.assign((element as HTMLElement).style, { position: "fixed", left: `${box.x}px`, top: `${box.y}px` });
        }, bounds);
        await expect(toolbar).toBeVisible();
        await expect(handle).toBeVisible();
        await expect(page.getByRole("menu", { name: "Преобразовать блок", exact: true })).toBeVisible();
        await toolbar.evaluate((element, saved) => {
          (element as HTMLElement).style.cssText = saved.style;
          element.setAttribute("data-show", saved.show ?? "false");
        }, original);
      }
      if (close === "trigger") await trigger.click();
      if (close === "outside") await editor.locator(":scope > p").nth(2).click();
      if (close === "escape") await page.keyboard.press("Escape");
      await expect(preview).toHaveCount(0);
      if (close === "trigger") {
        await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe(selected);
      }
      await expect(page.getByRole("button", { name: "Действия блока", exact: true })).toBeVisible();
    }
  });

  test("transform preview covers the logical list and quote and keeps Markdown round-trip", async ({
    page,
  }, testInfo) => {
    const editor = page.locator(".ProseMirror");
    const list = editor.locator(":scope > ul");
    const item = list.locator("p").nth(1);
    const menu = await openDesktopBlockMenu(page, item, "Преобразовать блок");
    await expect(list).toHaveClass(/kakdela-block-transform-preview/);
    await expect(editor.locator(".kakdela-block-transform-preview")).toHaveCount(1);
    await expect(item).not.toHaveClass(/kakdela-block-transform-preview/);
    await page.screenshot({ path: testInfo.outputPath("list-transform-preview.png") });
    // An open dropdown pins its explicit target even when the pointer moves.
    await editor.locator(":scope > p").first().hover();
    await expect(menu).toBeVisible();
    await expect(list).toHaveClass(/kakdela-block-transform-preview/);
    await menu.getByRole("menuitemradio", { name: "Нумерованный список", exact: true }).click();
    await expect(editor.locator(".kakdela-block-transform-preview")).toHaveCount(0);
    await expect(editor.locator(":scope > ol p")).toHaveText(["Первый пункт", "Второй пункт"]);
    const date = today;
    await expectSavedMarkdown(page, date, /1\. Первый пункт\n2\. Второй пункт/);
    await page.keyboard.press("ControlOrMeta+z");
    await expect(list.locator("p")).toHaveText(["Первый пункт", "Второй пункт"]);
    const quote = editor.locator(":scope > blockquote");
    await openDesktopBlockMenu(page, quote.locator("p"), "Преобразовать блок");
    await expect(quote).toHaveClass(/kakdela-block-transform-preview/);
    await page.keyboard.press("Escape");
    await expect(editor.locator(".kakdela-block-transform-preview")).toHaveCount(0);
    const first = editor.locator(":scope > p").first();
    await transformDesktopBlock(page, first, "Заголовок 2");
    const heading = editor.locator(":scope > h2");
    await openDesktopBlockMenu(page, heading, "Преобразовать блок");
    await expect(heading).toHaveClass(/kakdela-block-transform-preview/);
    await page.keyboard.press("Escape");
    await expect(editor.locator(".kakdela-block-transform-preview")).toHaveCount(0);
    await transformDesktopBlock(page, heading, "Врезка");
    const callout = editor.locator(".kakdela-callout");
    await openDesktopBlockMenu(page, callout, "Преобразовать блок");
    await expect(callout).toHaveClass(/kakdela-block-transform-preview/);
    await expectSavedMarkdown(page, date, /^> \[!note\]\n> ## Первый абзац/);
    await page.reload();
    await expect(callout).toContainText("Первый абзац");
    await expect(editor.locator(".kakdela-block-transform-preview")).toHaveCount(0);
  });
});
