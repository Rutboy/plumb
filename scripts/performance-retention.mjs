import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { noteId, workspace } from "./performance-library.mjs";

// Inject only in a verified synthetic WebView. Use the existing editor DOM
// observer for the control edit. Keyboard latency is measured separately.
export async function detachedCycles(page, endpoint, sample) {
  const origin = await page.evaluate(() => performance.timeOrigin);
  await page.evaluate(
    ({ ids, long }) => {
      const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      const find = (selector) => document.querySelector(selector);
      async function until(fn, label) {
        const start = performance.now();
        while (!fn()) {
          if (performance.now() - start > 15000) throw Error(label);
          await sleep(20);
        }
      }
      const nav = (label) => find('.journal-navigation-desktop > nav button[aria-label="' + label + '"]').click();
      async function open(n) {
        const selector = 'aside.sidebar a[href*="/notes/' + ids[n] + '"]';
        await until(() => find(selector), "missing note");
        find(selector).click();
        await until(() => find(".ProseMirror")?.textContent.includes("Marker" + n + "Z"), "open note");
        await sleep(60);
      }
      async function switchTo(name) {
        find('aside.sidebar [aria-label^="Пространство:"]').click();
        const entry = () =>
          Array.from(document.querySelectorAll('[role="menuitem"]')).find((el) => el.textContent.trim() === name);
        await until(entry, "menu");
        entry().click();
        await until(() => find('aside.sidebar [aria-label="Пространство: ' + name + '"]'), "switch");
        await sleep(220);
      }
      async function run() {
        for (let i = 1; i <= 250; i++) {
          await open(4 + ((i - 1) % 4));
          if (long) await sleep(2500);
          await open(1);
          find(".ProseMirror").lastElementChild.append(" update");
          await until(() => find(".save-saving"), "dirty");
          await until(() => find(".save-saved"), "saved");
          if (long) await sleep(2000);
          nav("Задачи");
          await until(() => find("[data-task-id]"), "tasks");
          if (long) await sleep(2500);
          nav("Встречи");
          await until(() => find('[aria-label="Вид календаря"]'), "calendar");
          await sleep(long ? 3000 : 120);
          nav("Заметки");
          await until(() => find(".ProseMirror"), "back");
          if (i % 5 === 1) {
            await switchTo("Home");
            await switchTo("Research");
          }
          await open(2);
          if (long || i % 25 === 0) {
            await sleep(long ? 8000 : 6000);
            document.title = "Checkpoint " + i;
            await sleep(long ? 10500 : 3000);
          }
        }
      }
      setTimeout(
        () =>
          run().catch((e) => {
            document.title = "Failed " + e.message;
          }),
        1500,
      );
    },
    { ids: Array.from({ length: 8 }, (_, i) => noteId(i)), long: process.env.PLUMB_LONG === "1" },
  );
  await page.context().browser().close();
  const step = process.env.PLUMB_LONG === "1" ? 1 : 25;
  for (let i = step; i <= 250; i += step) {
    const limit = Date.now() + 150000;
    while (true) {
      await delay(800);
      // Read the target title without opening a DevTools session.
      const pages = await (await fetch(endpoint + "/json/list")).json();
      const title = pages.find((p) => p.type === "page" && p.url.includes("tauri.localhost"))?.title ?? "";
      if (title.startsWith("Failed ") || Date.now() > limit) throw Error("Detached control: " + title);
      if (title === "Checkpoint " + i) break;
    }
    sample(i);
  }
  return origin;
}

export async function checkCycles(page, origin) {
  assert.equal(await page.evaluate(() => performance.timeOrigin), origin);
  const revision = await page.evaluate(
    async ({ workspace, id }) => {
      const data = await window.__TAURI_INTERNALS__.invoke("snapshot", { workspace });
      return data.notes.find((n) => n.id === id).revision;
    },
    { workspace, id: noteId(1) },
  );
  assert.equal(revision, 252);
}
