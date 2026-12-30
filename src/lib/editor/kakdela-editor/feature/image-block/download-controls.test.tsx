import { fireEvent, screen, waitFor } from "@testing-library/dom";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { ImageBlock, type ImageBlockProps } from "./components";
import { downloadImage } from "./download";

vi.mock("./download", () => ({ downloadImage: vi.fn() }));
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));
// Exercise the viewer lifecycle independently of popup positioning/gesture tests.
vi.mock("./controls", () => ({
  ImageActions: (props: { download(): void; downloading: boolean }) => (
    <button onClick={props.download} aria-busy={props.downloading}>
      Скачать
    </button>
  ),
}));
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

async function setup(overrides: Partial<ImageBlockProps> = {}) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const props: ImageBlockProps = {
    src: "/api/images/11111111-1111-4111-8111-111111111111",
    readonly: false,
    selected: true,
    caption: "Подпись",
    displayWidth: 120,
    setAttr: vi.fn(),
    select: vi.fn(),
    columnWidth: () => 640,
    beginOperation: vi.fn(),
    config: { onUpload: vi.fn(), captionPlaceholderText: "Подпись", uploadPlaceholderText: "Загрузить" },
    ...overrides,
  };
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  let mounted = true;
  const unmount = async () => {
    if (!mounted) return;
    mounted = false;
    await act(async () => root.unmount());
    host.remove();
  };
  cleanups.push(unmount);
  await act(async () => root.render(<ImageBlock {...props} />));
  return { props, unmount };
}

it("downloads the managed reference when WebView2 displays an asset URL", async () => {
  const documentSrc = "/api/images/11111111-1111-4111-8111-111111111111";
  const src = "http://asset.localhost/test.png";
  await setup({ src, documentSrc });
  expect(document.querySelector("img")).toHaveAttribute("src", src);
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Скачать" })));
  expect(downloadImage).toHaveBeenCalledWith(documentSrc, expect.any(AbortSignal));
});

it("allows only one in-flight download, reports failure, and permits retry without editor mutations", async () => {
  let reject!: (error: Error) => void;
  vi.mocked(downloadImage)
    .mockImplementationOnce(
      () =>
        new Promise((_resolve, fail) => {
          reject = fail;
        }),
    )
    .mockResolvedValueOnce(undefined);
  const { props } = await setup();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Скачать" }));
    fireEvent.click(screen.getByRole("button", { name: "Скачать" }));
  });
  expect(downloadImage).toHaveBeenCalledOnce();
  expect(downloadImage).toHaveBeenCalledWith(props.src, expect.any(AbortSignal));
  expect(screen.getByRole("button", { name: "Скачать" })).toHaveAttribute("aria-busy", "true");
  await act(async () => reject(new Error("Ошибка чтения")));
  expect(toast.error).toHaveBeenCalledWith("Ошибка чтения");
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Скачать" })));
  await waitFor(() => expect(screen.getByRole("button", { name: "Скачать" })).toHaveAttribute("aria-busy", "false"));
  expect(downloadImage).toHaveBeenCalledTimes(2);
  expect(props.setAttr).not.toHaveBeenCalled();
  expect(props.beginOperation).not.toHaveBeenCalled();
  expect(props.config.onUpload).not.toHaveBeenCalled();
  expect(props.select).not.toHaveBeenCalled();
});

it("cancels the pending request on teardown without showing a stale error", async () => {
  vi.mocked(downloadImage).mockImplementation(
    (_src, signal) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      }),
  );
  const app = await setup();
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Скачать" })));
  const signal = vi.mocked(downloadImage).mock.calls[0]![1];
  await app.unmount();
  expect(signal.aborted).toBe(true);
  expect(toast.error).not.toHaveBeenCalled();
});

it("offers the original without retrying a broken or stalled preview", async () => {
  const documentSrc = "/api/images/11111111-1111-4111-8111-111111111111";
  const { props, unmount } = await setup({ documentSrc, src: "http://asset.localhost/broken.png" });
  await act(async () => fireEvent.error(document.querySelector("img")!));
  expect(screen.getByRole("status")).toHaveTextContent("Image preview unavailable.");
  expect(document.querySelector("img")).toBeNull();
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Download" })));
  expect(downloadImage).toHaveBeenCalledWith(documentSrc, expect.any(AbortSignal));
  expect(props.setAttr).not.toHaveBeenCalled();
  await unmount();
  vi.useFakeTimers();
  try {
    await setup({ documentSrc, src: "http://asset.localhost/stalled.png" });
    await act(async () => {
      vi.advanceTimersByTime(30_001);
    });
    expect(screen.getByRole("status")).toBeVisible();
    expect(document.querySelector("img")).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

it("checks actual pixels after load and releases a successful probe", async () => {
  const close = vi.fn();
  const bitmap = vi.fn().mockResolvedValueOnce({ close }).mockRejectedValueOnce(new Error("invalid pixels"));
  vi.stubGlobal("createImageBitmap", bitmap);
  const { unmount } = await setup();
  const image = document.querySelector("img")!;
  await act(async () => fireEvent.load(image));
  expect(bitmap).toHaveBeenCalledWith(image, 0, 0, 1, 1);
  expect(close).toHaveBeenCalledOnce();
  expect(image.isConnected).toBe(true);
  await unmount();
  await setup();
  await act(async () => fireEvent.load(document.querySelector("img")!));
  expect(screen.getByRole("status")).toHaveTextContent("Image preview unavailable.");
});
