// Derived observer code: FullCalendar 7.1.5, Copyright (c) 2026 Adam Shaw,
// MIT License; full notice is retained in scripts/LICENSE.fullcalendar and npm.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
const require = createRequire(import.meta.url);
const upstreamSha256 = "3de2d32093d179f32c74d643c2bfa9aeb4acc250d40e1e08c785d917edd0c2d6";
const upstreamTimeGridSha256 = "781d01501eb50c4e24eed85fbf645f2bf0a537b79d0ea3456751aeddda7717c4";
const originalObserver = `const globalResizeObserver = typeof ResizeObserver !== 'undefined' && new ResizeObserver((entries) => {
    isHandling = true;
    markSettleActivity();
    // // debug
    // console.log('RESIZE-OBSERVER', entries.map((entry) => entry.target))
    for (let entry of entries) {
        const el = entry.target;
        const config = configMap.get(el);
        let width;
        let height;
        if (entry.borderBoxSize && nativeBorderBoxEnabled) {
            const borderBoxSize = entry.borderBoxSize[0] || entry.borderBoxSize; // HACK for Firefox
            width = borderBoxSize.inlineSize;
            height = borderBoxSize.blockSize;
        }
        else {
            ({ width, height } = el.getBoundingClientRect());
        }
        let shouldFire = false;
        if (!isDimsEqual(config.width, width)) {
            config.width = width;
            shouldFire = config.watchWidth;
        }
        if (!isDimsEqual(config.height, height)) {
            config.height = height;
            shouldFire || (shouldFire = config.watchHeight);
        }
        if (shouldFire) {
            config.callback(width, height);
        }
    }
    flushSync(() => {
        flushAfterSize();
        isHandling = false;
    });
});
`;
// FullCalendar 7.1.5 measures DayGrid event harnesses and changes their parent
// geometry synchronously during native observation. WebKit then has to defer
// notifications at an already-visited depth. Collect boxes in the observer;
// coalesce and render only this library's geometry in its next tracked frame.
// No native observer/error handler is replaced in the application.
export const calendarSizingObserverCode = `// KakDela FullCalendar 7.1.5 sizing scheduler (MIT upstream retained).
const pendingCalendarSizes = new Map();
let calendarResizeFrame = false;
const globalResizeObserver = typeof ResizeObserver !== 'undefined' && new ResizeObserver((entries) => {
    markSettleActivity();
    for (const entry of entries) {
        const config = configMap.get(entry.target);
        if (!config) continue;
        let width;
        let height;
        if (entry.borderBoxSize && nativeBorderBoxEnabled) {
            const box = entry.borderBoxSize[0] || entry.borderBoxSize;
            width = box.inlineSize;
            height = box.blockSize;
        } else {
            ({ width, height } = entry.target.getBoundingClientRect());
        }
        pendingCalendarSizes.set(entry.target, { config, width, height });
    }
    if (calendarResizeFrame) return;
    calendarResizeFrame = true;
    settleRequestAnimationFrame(() => {
        calendarResizeFrame = false;
        const measurements = [...pendingCalendarSizes.entries()];
        pendingCalendarSizes.clear();
        isHandling = true;
        for (const [el, measurement] of measurements) {
            const config = configMap.get(el);
            if (config !== measurement.config) continue;
            const { width, height } = measurement;
            let shouldFire = false;
            if (!isDimsEqual(config.width, width)) {
                config.width = width;
                shouldFire = config.watchWidth;
            }
            if (!isDimsEqual(config.height, height)) {
                config.height = height;
                shouldFire || (shouldFire = config.watchHeight);
            }
            if (shouldFire) config.callback(width, height);
        }
        flushSync(() => {
            flushAfterSize();
            isHandling = false;
        });
    });
});
`;
export function patchCalendarSizingSource(raw) {
  const source = raw.replaceAll("\r\n", "\n");
  const cleanup = "configMap.delete(el);";
  const patchedCleanup = cleanup + "\n        pendingCalendarSizes.delete(el);";
  const restored = source.replace(calendarSizingObserverCode, originalObserver).replace(patchedCleanup, cleanup);
  if (createHash("sha256").update(restored).digest("hex") !== upstreamSha256)
    throw new Error("FullCalendar sizing patch: upstream source changed; review the patch before upgrading.");
  return restored.replace(originalObserver, calendarSizingObserverCode).replace(cleanup, patchedCleanup);
}
// The drag interaction centers the subject inside the initial hit rectangle.
// A TimeGrid hit already identifies one snap; centering it in the whole slat
// can jump into the next snap when the interaction step is smaller.
function patchTimeGridSnapRect(raw) {
  const source = raw.replaceAll("\r\n", "\n");
  const original = "                top: slatTop,\n                bottom: slatTop + slatHeight,";
  const corrected =
    "                top: slatTop + slatHeight * localSnapIndex / snapsPerSlot,\n                bottom: slatTop + slatHeight * (localSnapIndex + 1) / snapsPerSlot,";
  const restored = source.replace(corrected, original);
  if (createHash("sha256").update(restored).digest("hex") !== upstreamTimeGridSha256) {
    throw new Error(
      "FullCalendar TimeGrid patch: upstream source changed; review snap hit rectangles before upgrading.",
    );
  }
  return restored.replace(original, corrected);
}

function patchInstalledFullCalendar() {
  const packagePath = require.resolve("@fullcalendar/react/package.json");
  if (JSON.parse(readFileSync(packagePath, "utf8")).version !== "7.1.5")
    throw new Error("FullCalendar patches require reviewed version 7.1.5.");
  const patches = [
    ["chunks/cb566841.js", patchCalendarSizingSource],
    ["chunks/9577d4c5.js", patchTimeGridSnapRect],
  ].map(([file, patch]) => {
    const target = join(dirname(packagePath), file);
    const source = readFileSync(target, "utf8");
    return { target, source, patched: patch(source) };
  });
  for (const { target, source, patched } of patches) if (patched !== source) writeFileSync(target, patched);
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) patchInstalledFullCalendar();
