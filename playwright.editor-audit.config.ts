import { defineConfig, devices } from "@playwright/test";

// The Windows smoke harness owns the isolated WebView2 instance and checks
// its library before handing its loopback endpoint to these tests.
export default defineConfig({
  testDir: "./e2e",
  testMatch: /editor-.*\.spec\.ts$/,
  outputDir: ".tooling/editor-audit/desktop",
  reporter: [["list"]],
  workers: 1,
  timeout: 120_000,
  use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } },
});
