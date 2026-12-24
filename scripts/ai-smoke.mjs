import assert from "node:assert/strict";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { expect } from "@playwright/test";

// No generation is requested while a credential is present.
export async function aiSmoke(run, ipc, scratch, fixture) {
  const profile = join(scratch, "ai-" + fixture);
  const settings = (page) => ipc(page, "ai_settings", {});
  const configure = (page, change) => ipc(page, "ai_configure", { change });
  const button = (page, name) => page.getByRole("button", { name, exact: true });
  const sample = "Offline text " + fixture;
  await run(async (page) => {
    assert.deepEqual(await settings(page), { provider: null, hasKey: false });
    for (const change of [
      { action: "select", provider: "OTHER" },
      { action: "select", provider: "OPENAI", endpoint: "file:" },
    ]) {
      await assert.rejects(configure(page, change), /INVALID_REQUEST/);
    }
    assert.deepEqual(await settings(page), { provider: null, hasKey: false });
    const workspace = (await ipc(page, "bootstrap", { language: "en" })).workspaces[0].id;
    const appearance = async (language, theme) => {
      await ipc(page, "mutate", { workspace, mutation: { kind: "settings", language, theme } });
      await page.reload();
      await page.locator(".ProseMirror").first().waitFor();
    };
    await appearance("en", "light");
    await page.locator(".ProseMirror").first().click();
    await page.keyboard.insertText(sample);
    await button(page, "Open AI").click();
    const prompt = page.getByRole("textbox", { name: "AI instruction" });
    await expect(prompt).toBeFocused();
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(scratch, "ai-light.png") });
    await prompt.fill("Sample instruction");
    await prompt.press("Enter");
    await button(page, "Open AI settings").click();
    await expect(page.locator("#ai-provider")).toHaveText("None");
    await page.keyboard.press("Escape");
    await expect(prompt).toHaveValue("Sample instruction");
    await expect(prompt).toBeFocused();
    await prompt.press("Escape");
    await expect(page.locator(".ProseMirror").first()).toContainText(sample);
    await expect
      .poll(async () => (await ipc(page, "snapshot", { workspace })).notes.some((n) => n.markdown.includes(sample)))
      .toBe(true);
    await expect(page.locator(".save-saving")).toHaveCount(0);
    await appearance("ru", "dark");
    await page.setViewportSize({ width: 680, height: 500 });
    await button(page, "Открыть ИИ").click();
    await page.waitForTimeout(300);
    const scope = page.locator(".kakdela-ai-scope-document").first();
    await expect
      .poll(async () =>
        scope.evaluate(
          (node) =>
            node.getBoundingClientRect().bottom <=
            document.querySelector(".kakdela-ai-surface").getBoundingClientRect().top,
        ),
      )
      .toBe(true);
    await page.screenshot({ path: join(scratch, "ai-dark.png") });
    await button(page, "Улучшить текст").click();
    await button(page, "Открыть настройки ИИ").click();
    const select = page.locator("#ai-provider");
    await select.click();
    await expect(page.getByRole("option")).toHaveCount(3);
    await page.getByRole("option", { name: "OpenAI", exact: true }).click();
    await expect(page.locator("#ai-api-key")).toBeVisible();
    await page.screenshot({ path: join(scratch, "ai-settings.png") });
    for (const name of ["OpenAI", "OpenRouter"]) {
      if (name === "OpenRouter") {
        await select.click();
        await page.getByRole("option", { name, exact: true }).click();
      }
      await expect(page.locator("#ai-api-key")).toBeEnabled();
      await page.locator("#ai-api-key").fill(randomUUID());
      await button(page, "Сохранить ключ").click();
      await expect(page.locator("#ai-api-key")).toHaveValue("");
      await expect(button(page, "Заменить ключ")).toBeVisible();
      await page.locator("#ai-api-key").fill(randomUUID());
      await button(page, "Заменить ключ").click();
      await expect(page.locator("#ai-api-key")).toHaveValue("");
      await expect(page.getByText("Ключ сохранён. Его действительность не проверялась.")).toBeVisible();
    }
    await page.keyboard.press("Escape");
    assert.deepEqual(await settings(page), { provider: "OPENROUTER", hasKey: true });
    await expect(page.locator(".kakdela-ai-prompt-input")).toHaveValue("Улучши текст, сохраняя исходный смысл.");
    await expect(page.locator(".kakdela-ai-loading")).toBeHidden();
  }, profile);
  await run(async (page) => {
    await expect(page.locator(".ProseMirror").first()).toContainText(sample);
    assert.deepEqual(await settings(page), { provider: "OPENROUTER", hasKey: true });
    for (const provider of ["OPENROUTER", "OPENAI"]) {
      assert.deepEqual(await configure(page, { action: "select", provider }), { provider, hasKey: true });
      assert.deepEqual(await configure(page, { action: "delete", provider }), { provider, hasKey: false });
    }
    await configure(page, { action: "select", provider: null });
    assert.deepEqual(await settings(page), { provider: null, hasKey: false });
  }, profile);
}
