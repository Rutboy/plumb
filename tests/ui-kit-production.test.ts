// @vitest-environment node
import { build } from "vite";
import { expect, it, vi } from "vitest";

it("excludes the UI Kit route and examples from the production bundle", async () => {
  vi.stubEnv("NODE_ENV", "production");
  try {
    const result = await build({ configLoader: "native", logLevel: "silent", build: { write: false } });
    const chunks = (Array.isArray(result) ? result : [result]).flatMap((bundle) =>
      "output" in bundle ? bundle.output.filter((item) => item.type === "chunk") : [],
    );
    expect(chunks.some((chunk) => chunk.isEntry)).toBe(true);
    for (const chunk of chunks) {
      expect(chunk.moduleIds.map((id) => id.replaceAll("\\", "/"))).not.toEqual(
        expect.arrayContaining([expect.stringMatching(/\/src\/dev\/ui-kit(?:[./-]|$)/)]),
      );
      expect(chunk.code).not.toContain("/dev/ui-kit");
    }
  } finally {
    vi.unstubAllEnvs();
  }
}, 30_000);
