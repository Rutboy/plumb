import { build } from "vite";
import { resolve } from "node:path";

for (const [name, entry, file] of [
  ["CalendarEngine", "src/lib/calendar/ics/engine.ts", "calendar.js"],
  ["WikiEngine", "src/lib/wiki-engine.ts", "wiki.js"],
])
  await build({
    configFile: false,
    publicDir: false,
    envDir: false,
    // QuickJS has no DOM. Use the same character reference data as server-side remark.
    resolve: {
      alias: { "@": resolve("src") },
      conditions: name === "WikiEngine" ? ["module", "production"] : undefined,
    },
    build: {
      outDir: process.argv[2],
      emptyOutDir: false,
      lib: {
        entry,
        formats: ["iife"],
        name,
        fileName: () => file,
      },
    },
  });
