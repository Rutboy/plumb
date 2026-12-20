import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { attachmentUrl } from "@/platform";
import { ImageInput } from "./components";

vi.mock("@/platform", () => ({ attachmentUrl: vi.fn() }));

afterEach(() => {
  vi.unstubAllGlobals();
});

it("only previews and accepts references to available local images", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const href = "/api/images/04a90af5-bf47-4d2e-8b4d-fc1ca724c857";
  const localUrl = "asset://localhost/smoke.png";
  vi.mocked(attachmentUrl).mockImplementation(async (link) => (link === href ? localUrl : ""));
  const setLink = vi.fn();
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    await act(async () => root.render(<ImageInput readonly={false} setLink={setLink} onUpload={async () => ""} />));
    const input = host.querySelector<HTMLInputElement>(".link-input-area")!;
    const enter = async (value: string) => {
      await act(async () => {
        input.value = value;
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await act(async () => input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    };

    await enter("https://example.test/remote.png");
    expect(setLink).not.toHaveBeenCalled();
    expect(host.querySelector("img")).toBeNull();

    await enter(` ${href} `);
    expect(setLink).toHaveBeenCalledExactlyOnceWith(href);
    expect(host.querySelector("img")?.getAttribute("src")).toBe(localUrl);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
