import { test, openDay, openFeed, setTheme } from "./fixtures";
import { expect } from "@playwright/test";
import { putMarkdownNote, expectSavedMarkdown } from "./editor-formatting-helpers";

for (const theme of ["light", "dark"] as const) {
  for (const width of [1440, 390]) {
    test(`inline code preserves text metrics and fenced blocks: ${theme}, ${width}px`, async ({ page }, testInfo) => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await setTheme(page, theme);
      const date = "2026-08-10";
      const markdown = [
        "Текст `пример` рядом.",
        "# Текст `пример` рядом.",
        "## Текст `пример` рядом.",
        "### Текст `пример` рядом.",
        "- Текст `пример` рядом.",
        "1. Текст `пример` рядом.",
        "- [ ] Текст `пример` рядом.",
        "```javascript\nconst example = true\n```",
      ].join("\n\n");
      await putMarkdownNote(page, date, markdown);

      for (const route of [`/day/${date}`, "/week/2026/33", "/month/2026-08"]) {
        if (route.startsWith("/day/")) await openDay(page, date);
        else await openFeed(page, route.startsWith("/week/") ? "week" : "month");
        await expect(page.locator("html")).toHaveAttribute("data-journal-theme", theme);
        const isEditor = route.startsWith("/day/");
        const content = page.locator(isEditor ? ".ProseMirror" : ".feed-entry .prose").first();
        const inline = content.locator("code:not(pre code)");
        await expect(inline).toHaveCount(7);
        await page.evaluate(() => document.fonts.ready);

        for (const code of await inline.all()) {
          const metrics = await code.evaluate((element) => {
            const style = getComputedStyle(element);
            const parent = getComputedStyle(element.parentElement!);
            // Compare the actual line box with the same content rendered as text
            // in a separate, hidden copy of the styled content root.
            const block = element.closest("p, h1, h2, h3, li")!;
            const root = element.closest(".ProseMirror, .prose")!;
            const clone = block.cloneNode(true) as HTMLElement;
            clone.style.width = `${block.getBoundingClientRect().width}px`;
            const container = root.cloneNode(false) as HTMLElement;
            container.removeAttribute("contenteditable");
            container.style.position = "absolute";
            container.style.visibility = "hidden";
            container.style.width = `${root.getBoundingClientRect().width}px`;
            container.append(clone);
            clone.querySelectorAll("code").forEach((item) => item.replaceWith(item.textContent!));
            root.after(container);
            const heightDifference = Math.abs(
              block.getBoundingClientRect().height - clone.getBoundingClientRect().height,
            );
            container.remove();
            return {
              fontSize: style.fontSize,
              parentFontSize: parent.fontSize,
              color: style.color,
              parentColor: parent.color,
              lineHeight: style.lineHeight,
              parentLineHeight: parent.lineHeight,
              fontFamily: style.fontFamily,
              display: style.display,
              verticalAlign: style.verticalAlign,
              background: style.backgroundColor,
              padding: parseFloat(style.paddingLeft),
              radius: parseFloat(style.borderRadius),
              before: getComputedStyle(element, "::before").content,
              after: getComputedStyle(element, "::after").content,
              heightDifference,
            };
          });
          expect(metrics.fontSize).toBe(metrics.parentFontSize);
          expect(metrics.color).toBe(metrics.parentColor);
          expect(parseFloat(metrics.lineHeight)).toBeLessThanOrEqual(parseFloat(metrics.parentLineHeight));
          expect(metrics.fontFamily).toMatch(/monospace/i);
          expect(metrics.display).toBe("inline");
          expect(metrics.verticalAlign).toBe("baseline");
          expect(metrics.background).toBe(theme === "light" ? "rgb(232, 232, 235)" : "rgb(48, 48, 52)");
          expect(metrics.padding).toBeGreaterThan(0);
          expect(metrics.radius).toBe(4);
          expect(["none", "normal"]).toContain(metrics.before);
          expect(["none", "normal"]).toContain(metrics.after);
          expect(metrics.heightDifference).toBeLessThanOrEqual(1);
        }

        const block = content.locator("pre");
        await expect(block).toHaveText("const example = true");
        await expect(block.locator("code")).toHaveCSS("padding", "0px");
        await expect(block.locator("code")).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
        if (isEditor) {
          await expect(block).toHaveCSS("padding", "10px");
          await expect(block.locator("code")).toHaveCSS("display", "inline-block");
          const sizes = await block.locator("code").evaluate((element) => ({
            code: parseFloat(getComputedStyle(element).fontSize),
            pre: parseFloat(getComputedStyle(element.parentElement!).fontSize),
          }));
          expect(sizes.code / sizes.pre).toBeCloseTo(0.875);
          // Collapse a selected line to its end on every host OS. On macOS,
          // bare End scrolls the document without moving the editing caret.
          await expect(content).toHaveAttribute("contenteditable", "true");
          await block.locator("code").selectText();
          await page.keyboard.press("ArrowRight");
          await page.keyboard.type(";");
          await expectSavedMarkdown(page, date, /```javascript\nconst example = true;\n```/);
          await page.reload();
          await expect(block).toHaveText("const example = true;");
          await putMarkdownNote(page, date, markdown);
        }
        expect(await page.locator("main").evaluate((element) => element.scrollWidth)).toBeLessThanOrEqual(width);
        await testInfo.attach(`${isEditor ? "editor" : route.split("/")[1]}-${theme}-${width}`, {
          body: await content.screenshot(),
          contentType: "image/png",
        });
      }
    });
  }
}
