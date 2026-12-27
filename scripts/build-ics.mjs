import { build } from "vite";
import { resolve } from "node:path";

await build({
  configFile: false,
  publicDir: false,
  envFile: false,
  resolve: { alias: { "@": resolve("src") } },
  build: {
    outDir: process.argv[2],
    emptyOutDir: false,
    lib: {
      entry: "src/lib/calendar/ics/engine.ts",
      formats: ["iife"],
      name: "CalendarEngine",
      fileName: () => "calendar.js",
    },
  },
});
