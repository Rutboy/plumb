import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createLocalAudio } from "./local-audio";
import { MAX_RECORDING_SECONDS } from "./lib/editor/kakdela-editor/feature/audio/types";
import { local } from "./platform";
import { confirmAction } from "./confirm-action";

vi.mock("./confirm-action", () => ({ confirmAction: vi.fn() }));

vi.mock("./platform", async (load) => ({
  ...(await load<typeof import("./platform")>()),
  local: { putFile: vi.fn(), pickAttachments: vi.fn(), importDrop: vi.fn(), cancelAudioImport: vi.fn(async () => {}) },
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const id = "04a90af5-bf47-4d2e-8b4d-fc1ca724c857";
const href = `/api/audio/${id}`;
const attachment = { id, kind: "audio" as const, filename: `${id}.webm`, name: "recording.webm", size: 15 };
const stopTrack = vi.fn();
const getUserMedia = vi.fn(async () => ({ getTracks: () => [{ stop: stopTrack }] }));
let activeRecorder: RecorderFixture | undefined;

class RecorderFixture {
  state: RecordingState = "inactive";
  readonly mimeType = "audio/webm";
  ondataavailable?: (event: Pick<BlobEvent, "data">) => void;
  onstop?: () => void;
  onerror?: () => void;

  constructor() {
    activeRecorder = this;
  }

  start() {
    this.state = "recording";
  }
  pause() {
    this.state = "paused";
  }
  resume() {
    this.state = "recording";
  }
  stop() {
    this.state = "inactive";
    this.ondataavailable?.({ data: new Blob(["recorded audio"], { type: this.mimeType }) });
    this.onstop?.();
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("MediaRecorder", RecorderFixture);
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
  vi.mocked(local.putFile).mockResolvedValue(attachment);
});

afterEach(() => {
  activeRecorder = undefined;
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it("allows retry after microphone denial without attaching an empty recording", async () => {
  const persist = vi.fn(() => true);
  const session = createLocalAudio("", persist, "en", vi.fn());
  try {
    getUserMedia.mockRejectedValueOnce(new DOMException("Permission denied", "NotAllowedError"));
    await session.record();
    expect(session.getSnapshot()).toMatchObject({ phase: "empty", error: "Could not record audio" });
    expect(activeRecorder).toBeUndefined();
    expect(local.putFile).not.toHaveBeenCalled();
    expect(persist).not.toHaveBeenCalled();
    await session.record();
    expect(session.getSnapshot()).toMatchObject({ phase: "recording", error: undefined });
    session.finish();
    await Promise.resolve();
    expect(persist).toHaveBeenCalledExactlyOnceWith(href);
    expect(session.getSnapshot()).toMatchObject({ phase: "ready", src: href });
  } finally {
    session.destroy();
  }
});

it("keeps a recording until explicit consent and scopes that consent to a single retry", async () => {
  const session = createLocalAudio("", () => true, "en", vi.fn());
  const retry = vi.fn(() => expect(session.confirmDiscard?.(vi.fn())).toBe(true));
  try {
    await session.record();
    for (const answer of [false, true, false]) {
      vi.mocked(confirmAction).mockResolvedValueOnce(answer);
      expect(session.confirmDiscard?.(retry)).toBe(false);
      expect(retry).not.toHaveBeenCalled();
      await Promise.resolve();
      expect(retry).toHaveBeenCalledTimes(Number(answer));
      retry.mockClear();
    }
    vi.mocked(confirmAction).mockResolvedValueOnce(true);
    expect(session.confirmDiscard?.(retry)).toBe(false);
    session.pause();
    await Promise.resolve();
    expect(retry).not.toHaveBeenCalled();
  } finally {
    session.destroy();
  }
});

it("keeps paused time out of the elapsed recording and saves once when stopped while paused", async () => {
  const persist = vi.fn(() => true);
  const setBusy = vi.fn();
  const session = createLocalAudio("", persist, "en", setBusy);
  try {
    await session.record();
    expect(session.getSnapshot()).toMatchObject({ phase: "recording", elapsed: 0 });
    await vi.advanceTimersByTimeAsync(1_250);
    expect(session.getSnapshot().elapsed).toBe(1);
    session.pause();
    expect(session.getSnapshot().phase).toBe("paused");
    expect(setBusy).toHaveBeenLastCalledWith(true);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(session.getSnapshot().elapsed).toBe(1);
    session.resume();
    await vi.advanceTimersByTimeAsync(1_250);
    expect(session.getSnapshot().elapsed).toBe(2);
    session.pause();
    session.finish();
    session.finish();
    await Promise.resolve();
    expect(local.putFile).toHaveBeenCalledTimes(1);
    expect(persist).toHaveBeenCalledExactlyOnceWith(href);
    expect(session.getSnapshot()).toMatchObject({ src: href, phase: "ready", elapsed: 2 });
    expect(stopTrack).toHaveBeenCalledTimes(1);
    expect(setBusy).toHaveBeenLastCalledWith(false);
  } finally {
    session.destroy();
  }
});

it("keeps the saved recording when a replacement fails or the picker closes", async () => {
  const previous = "/api/audio/11111111-1111-4111-8111-111111111111";
  const persist = vi.fn(() => true);
  const session = createLocalAudio(previous, persist, "en", vi.fn());
  try {
    vi.mocked(local.pickAttachments).mockRejectedValueOnce("audio_no_track").mockResolvedValueOnce([]);
    await session.pick();
    expect(session.getSnapshot()).toMatchObject({
      phase: "ready",
      src: previous,
      error: "This video has no audio track",
    });
    await session.pick();
    expect(session.getSnapshot()).toMatchObject({ phase: "ready", src: previous });
    expect(persist).not.toHaveBeenCalled();
    expect(local.putFile).not.toHaveBeenCalled();
  } finally {
    session.destroy();
  }
});

it("cancels the current UUID, releases busy, and ignores a late success after retry", async () => {
  const persist = vi.fn(() => true);
  const setBusy = vi.fn();
  const session = createLocalAudio("", persist, "en", setBusy);
  const old = deferred<(typeof attachment)[]>();
  const next = deferred<(typeof attachment)[]>();
  vi.mocked(local.pickAttachments).mockReturnValueOnce(old.promise);
  vi.mocked(local.importDrop).mockReturnValueOnce(next.promise);
  const choosing = session.pick();
  const operation = vi.mocked(local.pickAttachments).mock.calls[0][1];
  expect(operation).toMatch(/^[a-f0-9-]{36}$/);
  expect(setBusy).toHaveBeenLastCalledWith(true);
  await session.drop("ignored-ticket");
  expect(local.importDrop).not.toHaveBeenCalled();
  session.cancelImport();
  session.cancelImport();
  expect(local.cancelAudioImport).toHaveBeenCalledExactlyOnceWith(operation);
  expect(setBusy).toHaveBeenLastCalledWith(false);
  const dropping = session.drop("fresh-ticket");
  const nextOperation = vi.mocked(local.importDrop).mock.calls[0][2];
  expect(local.importDrop).toHaveBeenCalledExactlyOnceWith("fresh-ticket", true, nextOperation);
  expect(nextOperation).not.toBe(operation);
  old.resolve([attachment]);
  await choosing;
  expect(persist).not.toHaveBeenCalled();
  expect(session.getSnapshot().phase).toBe("importing");
  next.resolve([attachment]);
  await dropping;
  expect(persist).toHaveBeenCalledExactlyOnceWith(href, attachment.name);
  expect(setBusy).toHaveBeenLastCalledWith(false);
  expect(local.putFile).not.toHaveBeenCalled();
  session.destroy();
});

it("cancels at teardown and ignores a late rejection", async () => {
  const persist = vi.fn(() => true);
  const setBusy = vi.fn();
  const session = createLocalAudio("", persist, "ru", setBusy);
  const result = deferred<(typeof attachment)[]>();
  vi.mocked(local.importDrop).mockReturnValueOnce(result.promise);
  const importing = session.drop("ticket");
  const operation = vi.mocked(local.importDrop).mock.calls[0][2];
  session.destroy();
  expect(local.cancelAudioImport).toHaveBeenCalledExactlyOnceWith(operation);
  expect(setBusy).toHaveBeenLastCalledWith(false);
  result.reject("audio_cancelled");
  await importing;
  expect(persist).not.toHaveBeenCalled();
  expect(session.getSnapshot().error).toBeUndefined();
});

it.each([
  ["audio_invalid", "Не удалось обработать файл. Попробуйте другой файл."],
  ["audio_unsupported", "Этот аудиокодек не поддерживается"],
  ["audio_no_track", "В этом видео нет звуковой дорожки"],
  ["audio_timeout", "Время импорта аудио истекло. Попробуйте ещё раз."],
  ["too_large", "Файл превышает ограничения импорта аудио"],
  ["conflict", "Элемент изменился или уже существует"],
  ["file", "Не удалось прочитать или записать файл"],
  ["audio_cancelled", undefined],
])("restores the transient block and localizes %s", async (code, error) => {
  const persist = vi.fn(() => true);
  const session = createLocalAudio("", persist, "ru", vi.fn());
  vi.mocked(local.importDrop).mockRejectedValueOnce(code);
  await session.drop("ticket");
  expect(session.getSnapshot()).toMatchObject({ src: "", phase: "empty", error });
  expect(persist).not.toHaveBeenCalled();
  session.destroy();
});

it.each(["drop", "pick"])("protects the original recording through a failed replacement via %s", async (method) => {
  const persist = vi.fn(() => true);
  const session = createLocalAudio("", persist, "en", vi.fn());
  const replace = () => (method === "drop" ? session.drop("ticket") : session.pick());
  try {
    vi.mocked(local.putFile).mockRejectedValueOnce(new Error("disk full"));
    await session.record();
    session.finish();
    await Promise.resolve();
    const original = vi.mocked(local.putFile).mock.calls[0][0];
    expect(session.getSnapshot().phase).toBe("upload-error");
    vi.mocked(confirmAction).mockResolvedValueOnce(false);
    await replace();
    expect(confirmAction).toHaveBeenCalledTimes(1);
    expect(local.putFile).toHaveBeenCalledTimes(1);
    expect(local.pickAttachments).not.toHaveBeenCalled();
    vi.mocked(confirmAction).mockResolvedValueOnce(true);
    if (method === "drop") vi.mocked(local.importDrop).mockRejectedValueOnce("file");
    else vi.mocked(local.pickAttachments).mockResolvedValueOnce([]);
    await replace();
    if (method === "drop") expect(local.importDrop).toHaveBeenCalledWith("ticket", true, expect.any(String));
    else expect(local.pickAttachments).toHaveBeenCalledWith("audio", expect.any(String));
    expect(session.getSnapshot().phase).toBe("upload-error");
    expect(persist).not.toHaveBeenCalled();
    await session.retryUpload();
    expect(vi.mocked(local.putFile).mock.calls.at(-1)?.[0]).toBe(original);
    expect(persist).toHaveBeenCalledExactlyOnceWith(href);
  } finally {
    session.destroy();
  }
});

it.each(["drop", "pick"])("commits a replacement via %s only after consent", async (method) => {
  const persist = vi.fn(() => true);
  const session = createLocalAudio("", persist, "en", vi.fn());
  try {
    await session.record();
    activeRecorder?.onerror?.();
    vi.mocked(confirmAction).mockResolvedValueOnce(true);
    if (method === "drop") {
      vi.mocked(local.importDrop).mockResolvedValueOnce([attachment]);
      await session.drop("ticket");
    } else {
      vi.mocked(local.pickAttachments).mockResolvedValueOnce([attachment]);
      await session.pick();
    }
    expect(confirmAction).toHaveBeenCalledTimes(1);
    expect(session.getSnapshot()).toMatchObject({ phase: "ready", src: href });
    await session.retryUpload();
    expect(persist).toHaveBeenCalledExactlyOnceWith(...(method === "drop" ? [href, attachment.name] : [href]));
  } finally {
    session.destroy();
  }
});

it("ignores delayed consent when a retry already saved the recording", async () => {
  const session = createLocalAudio("", () => true, "en", vi.fn());
  try {
    await session.record();
    activeRecorder?.onerror?.();
    let answer!: (accepted: boolean) => void;
    vi.mocked(confirmAction).mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    const pending = session.pick();
    await session.retryUpload();
    answer(true);
    await pending;
    expect(local.pickAttachments).not.toHaveBeenCalled();
    expect(session.getSnapshot().phase).toBe("ready");
  } finally {
    session.destroy();
  }
});

it("caps an uninterrupted recording and stores it automatically", async () => {
  const persist = vi.fn(() => true);
  const session = createLocalAudio("", persist, "en", vi.fn());
  try {
    await session.record();
    vi.advanceTimersByTime(MAX_RECORDING_SECONDS * 1000);
    await Promise.resolve();
    expect(session.getSnapshot()).toMatchObject({ phase: "ready", elapsed: MAX_RECORDING_SECONDS });
    expect(persist).toHaveBeenCalledExactlyOnceWith(href);
  } finally {
    session.destroy();
  }
});

it("keeps the final partial fragment for explicit recovery after a recording error", async () => {
  const persist = vi.fn(() => true);
  const session = createLocalAudio("", persist, "en", vi.fn());
  try {
    await session.record();
    activeRecorder?.onerror?.();
    expect(session.getSnapshot()).toMatchObject({ phase: "upload-error" });
    expect(local.putFile).not.toHaveBeenCalled();
    await session.retryUpload();
    expect(vi.mocked(local.putFile).mock.calls[0]?.[0].size).toBe("recorded audio".length);
    expect(persist).toHaveBeenCalledExactlyOnceWith(href);
  } finally {
    session.destroy();
  }
});
