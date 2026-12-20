import { local } from "@/platform";
import { beforeEach, expect, it, vi } from "vitest";
import { downloadImage } from "./download";

vi.mock("@/platform", async (load) => ({
  ...(await load<typeof import("@/platform")>()),
  local: { attachment: vi.fn(), exportAttachment: vi.fn() },
}));

const id = "04a90af5-bf47-4d2e-8b4d-fc1ca724c857";
const source = `/api/images/${id}`;
const image = { id, kind: "image" as const, name: "original.png", filename: `${id}.png`, size: 120 };

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(local.attachment).mockResolvedValue(image);
  vi.mocked(local.exportAttachment).mockResolvedValue(true);
});

it.each([source, `${source}/download`])("hands %s to the native exporter without converting its bytes", async (src) => {
  await downloadImage(src, new AbortController().signal);
  expect(local.attachment).toHaveBeenCalledExactlyOnceWith(id);
  expect(local.exportAttachment).toHaveBeenCalledExactlyOnceWith(id);
});

it.each(["https://example.test/a.png", `data:image/png;base64,abc`, `/api/audio/${id}`, `/api/note-files/${id}`])(
  "rejects non-image and unavailable sources before opening the native exporter: %s",
  async (src) => {
    await expect(downloadImage(src, new AbortController().signal)).rejects.toThrow();
    expect(local.attachment).not.toHaveBeenCalled();
    expect(local.exportAttachment).not.toHaveBeenCalled();
  },
);

it("rejects a managed reference whose stored bytes belong to another attachment type", async () => {
  vi.mocked(local.attachment).mockResolvedValue({ ...image, kind: "file" });
  await expect(downloadImage(source, new AbortController().signal)).rejects.toThrow();
  expect(local.exportAttachment).not.toHaveBeenCalled();
});

it("keeps aborts and exporter errors observable", async () => {
  const controller = new AbortController();
  vi.mocked(local.attachment).mockImplementation(async () => {
    controller.abort();
    return image;
  });
  await expect(downloadImage(source, controller.signal)).rejects.toMatchObject({ name: "AbortError" });
  expect(local.exportAttachment).not.toHaveBeenCalled();

  vi.mocked(local.attachment).mockResolvedValue(image);
  const error = new Error("export failed");
  vi.mocked(local.exportAttachment).mockRejectedValue(error);
  await expect(downloadImage(source, new AbortController().signal)).rejects.toBe(error);
});
