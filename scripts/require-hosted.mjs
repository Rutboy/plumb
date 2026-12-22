import assert from "node:assert/strict";
import { join } from "node:path";

export function requireHosted(workflow, platform = process.platform) {
  const env = process.env;
  assert.equal(env.GITHUB_ACTIONS, "true", "Disposable GitHub Actions VM required");
  assert.equal(env.ACCEPTANCE_HOST, "github-hosted");
  assert.equal(env.GITHUB_REPOSITORY, "Rutboy/plumb");
  assert.equal(env.GITHUB_EVENT_NAME, "workflow_dispatch");
  assert.equal(env.GITHUB_REF, "refs/heads/main");
  assert(["installed", "offline"].includes(workflow));
  assert.equal(env.GITHUB_WORKFLOW_REF, `Rutboy/plumb/.github/workflows/${workflow}.yml@refs/heads/main`);
  assert.equal(process.platform, platform);
  assert(["win32", "darwin"].includes(platform));
  assert.equal(env.RUNNER_OS, platform === "win32" ? "Windows" : "macOS");
  assert(!env.PLUMB_TEST_LIBRARY, "Installed tests use only the clean VM profile");
}

export function requireWindowsInstall(workflow) {
  requireHosted(workflow, "win32");
  assert.equal(process.env.PLUMB_TEST_INSTALL, join(process.env.LOCALAPPDATA, "Приёмка Plumb", "Plumb", "plumb.exe"));
}

if (import.meta.main) requireHosted(process.argv[2], process.argv[3]);
