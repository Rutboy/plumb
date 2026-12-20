// Derived observer code: FullCalendar 7.2.0, Copyright (c) 2026 Adam Shaw,
// MIT License; full notice is retained in scripts/LICENSE.fullcalendar and npm.
import { createHash } from "node:crypto";
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
const require = createRequire(import.meta.url);
const upstreamSha256 = "478a8d2d4cacc6f5257febbd71fa2d3a8e943471a6b5e746a38bffe90f7c1659";
const upstreamTimeGridSha256 = "e3169adac53b2f389f1ba34ffd87613d5bfa82dc9f34be5e9579bdad2b0187be";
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
// FullCalendar 7.2.0 measures DayGrid event harnesses and changes their parent
// geometry synchronously during native observation. WebKit then has to defer
// notifications at an already-visited depth. Collect boxes in the observer;
// coalesce and render only this library's geometry in its next tracked frame.
// No native observer/error handler is replaced in the application.
export const calendarSizingObserverCode = `// KakDela FullCalendar 7.2.0 sizing scheduler (MIT upstream retained).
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
// Since 7.2.0 TimeGrid uses snapTop and snapHeight upstream. Keep the
// reviewed hash so upgrades must check the hit rectangle before shipping.
function verifyTimeGrid(raw) {
  if (createHash("sha256").update(raw.replaceAll("\r\n", "\n")).digest("hex") !== upstreamTimeGridSha256)
    throw new Error("FullCalendar TimeGrid source changed; review snap hit rectangles before upgrading.");
  return raw;
}

function patchInstalledFullCalendar() {
  const packagePath = require.resolve("@fullcalendar/react/package.json");
  if (JSON.parse(readFileSync(packagePath, "utf8")).version !== "7.2.0")
    throw new Error("FullCalendar patches require reviewed version 7.2.0.");
  const patches = [
    ["chunks/8db9e3dc.js", patchCalendarSizingSource],
    ["chunks/87974d5f.js", verifyTimeGrid],
  ].map(([file, patch]) => {
    const target = join(dirname(packagePath), file);
    const source = readFileSync(target, "utf8");
    return { target, source, patched: patch(source) };
  });
  for (const { target, source, patched } of patches) if (patched !== source) writeFileSync(target, patched);
}
if (import.meta.main ?? (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href))
  patchInstalledFullCalendar();
