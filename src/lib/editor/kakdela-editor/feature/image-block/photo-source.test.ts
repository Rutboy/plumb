import { setLanguage } from "@/i18n";
import { attachmentUrl } from "@/platform";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { editablePhotoType, loadPhotoSource } from "./photo-source";

vi.mock("@/platform", () => ({ attachmentUrl: vi.fn() }));

beforeEach(() => setLanguage("ru"));
afterEach(() => {
  vi.unstubAllGlobals();
  setLanguage("en");
});

// Bytes produced by KakDela's photo-source.test.ts Sharp fixtures. Embedding the
// tiny fixtures keeps the original signature assertions independent of Sharp.
const jpeg = Buffer.from(
  "/9j/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAAMABADASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAf/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAAAP/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AJUAD//Z",
  "base64",
);
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAABAAAAAMCAYAAABr5z2BAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAFklEQVQokWNooBAwjBrQMBoGDcMhDAAlU4AQnQ9HzgAAAABJRU5ErkJggg==",
  "base64",
);
const webp = Buffer.from(
  "UklGRkgAAABXRUJQVlA4WAoAAAAQAAAADwAACwAAQUxQSAoAAAABB1DAiAhERP8DVlA4IBgAAABQAQCdASoQAAwAAUAmJaQABHQAAORAAAA=",
  "base64",
);
const animatedWebp = Buffer.from(
  "UklGRrAAAABXRUJQVlA4WAoAAAASAAAADwAACwAAQU5JTQYAAAD/////AABBTk1GQgAAAAAAAAAAAA8AAAsAAGQAAANBTFBICgAAAAEHUMCICERE/wNWUDggGAAAAFABAJ0BKhAADAABQCYlpAAEdAAA5EAAAEFOTUY6AAAAAAAAAAAAAAAAAAAAyAAAAEFMUEgCAAAAAABWUDggGAAAADQBAJ0BKgEAAQAAACYlpAADcAD+/TZoAA==",
  "base64",
);
const avif = Buffer.from(
  "AAAAHGZ0eXBhdmlmAAAAAG1pZjFhdmlmbWlhZgAAAXBtZXRhAAAAAAAAACFoZGxyAAAAAAAAAABwaWN0AAAAAAAAAAAAAAAAAAAAADRpbG9jAAAAAERAAAIAAQAAAAABlAABAAAAAAAAABoAAgAAAAABrgABAAAAAAAAABEAAAA4aWluZgAAAAAAAgAAABVpbmZlAgAAAAABAABhdjAxAAAAABVpbmZlAgAAAAACAABhdjAxAAAAAA5waXRtAAAAAAABAAAAr2lwcnAAAACKaXBjbwAAAAxhdjFDgSACAAAAABRpc3BlAAAAAAAAABAAAAAMAAAAEHBpeGkAAAAAAwgICAAAAAxhdjFDgQAcAAAAAA5waXhpAAAAAAEIAAAAOGF1eEMAAAAAdXJuOm1wZWc6bXBlZ0I6Y2ljcDpzeXN0ZW1zOmF1eGlsaWFyeTphbHBoYQAAAAAdaXBtYQAAAAAAAAACAAEDgQIDAAIEhAIFhgAAABppcmVmAAAAAAAAAA5hdXhsAAIAAQABAAAAM21kYXQSAAoIOAz+2kBDQaQyDBlCYwTAADQABHWGUxIACgUYDP7YVDIGGAAAAUAM",
  "base64",
);

it("accepts static JPEG/PNG/WebP by content and rejects animated WebP, APNG and unsupported formats", () => {
  expect(editablePhotoType(jpeg)).toBe("image/jpeg");
  expect(editablePhotoType(png)).toBe("image/png");
  expect(editablePhotoType(webp)).toBe("image/webp");
  expect(() => editablePhotoType(animatedWebp)).toThrow(/Анимированные/);
  const apng = Buffer.concat([
    png.subarray(0, 8),
    Buffer.from([0, 0, 0, 0]),
    Buffer.from("acTL"),
    Buffer.alloc(4),
    png.subarray(8),
  ]);
  expect(() => editablePhotoType(apng)).toThrow(/Анимированные/);
  for (const bytes of [
    Buffer.from("GIF89a"),
    avif,
    Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'),
    Buffer.from("invalid"),
  ]) {
    expect(() => editablePhotoType(bytes)).toThrow(/статические/);
  }
});

it("only loads managed image sources and reports failed and oversized reads", async () => {
  const local = "/api/images/04a90af5-bf47-4d2e-8b4d-fc1ca724c857";
  const resolved = "http://asset.localhost/photo.png";
  vi.mocked(attachmentUrl).mockImplementation(async (href) => (href === local ? resolved : ""));
  const signal = new AbortController().signal;
  const fetchImage = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));
  vi.stubGlobal("fetch", fetchImage);
  await expect(loadPhotoSource("https://external.test/photo.png", signal)).rejects.toThrow(/устройства/);
  await expect(loadPhotoSource("data:image/png;base64,AAAA", signal)).rejects.toThrow(/устройства/);
  expect(fetchImage).not.toHaveBeenCalled();
  await expect(loadPhotoSource(local, signal)).rejects.toThrow(/подключение/);
  expect(fetchImage).toHaveBeenLastCalledWith(resolved, { mode: "cors", signal });
  fetchImage.mockResolvedValue(new Response(null, { status: 403 }));
  await expect(loadPhotoSource(local, signal)).rejects.toThrow(/доступ/);
  fetchImage.mockResolvedValue(new Response("x", { headers: { "content-length": String(21 * 1024 * 1024) } }));
  await expect(loadPhotoSource(local, signal)).rejects.toThrow(/20 МБ/);
});
