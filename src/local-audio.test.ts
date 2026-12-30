import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createLocalAudio } from "./local-audio";
import { MAX_RECORDING_SECONDS } from "./lib/editor/kakdela-editor/feature/audio/types";
import { local } from "./platform";
import { confirmAction } from "./confirm-action";
import { reserveMicrophone } from "./lib/client/microphone";

vi.mock("./confirm-action", () => ({ confirmAction: vi.fn() }));

vi.mock("./platform", async (load) => ({
  ...(await load<typeof import("./platform")>()),
  local: {
    putFile: vi.fn(),
    pickAttachments: vi.fn(),
    importDrop: vi.fn(),
    cancelAudioImport: vi.fn(async () => {}),
    beginRecording: vi.fn(),
    appendRecording: vi.fn(),
    saveRecording: vi.fn(),
    downloadRecording: vi.fn(),
    discardRecording: vi.fn(),
  },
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
const track = { stop: stopTrack, onended: null as (() => void) | null };
const getUserMedia = vi.fn(async () => ({ getTracks: () => [track] }));
let activeRecorder: RecorderFixture | undefined;

class RecorderFixture {
  static isTypeSupported = () => true;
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
  vi.mocked(local.beginRecording).mockResolvedValue(id);
  vi.mocked(local.appendRecording).mockResolvedValue(undefined);
  vi.mocked(local.saveRecording).mockResolvedValue(attachment);
  vi.mocked(local.discardRecording).mockResolvedValue(undefined);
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
    expect(session.getSnapshot()).toMatchObject({ phase: "empty", error: "Microphone access denied" });
    expect(activeRecorder).toBeUndefined();
    expect(local.beginRecording).not.toHaveBeenCalled();
    expect(local.saveRecording).not.toHaveBeenCalled();
    expect(persist).not.toHaveBeenCalled();
    await session.record();
    expect(session.getSnapshot()).toMatchObject({ phase: "recording", error: undefined });
    session.finish();
    await vi.advanceTimersByTimeAsync(0);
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
      await vi.advanceTimersByTimeAsync(0);
      expect(retry).toHaveBeenCalledTimes(Number(answer));
      retry.mockClear();
    }
    vi.mocked(confirmAction).mockResolvedValueOnce(true);
    expect(session.confirmDiscard?.(retry)).toBe(false);
    session.pause();
    await vi.advanceTimersByTimeAsync(0);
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
    await vi.advanceTimersByTimeAsync(0);
    expect(local.saveRecording).toHaveBeenCalledExactlyOnceWith(id);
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

it.each([
  ["en", "The recording exceeds 3 hours or 120 MiB. Download the recoverable audio."],
  ["ru", "Запись превышает 3 часа или 120 МиБ. Скачайте доступную часть."],
] as const)("keeps the same draft downloadable after a save limit error in %s", async (language, error) => {
  const persist = vi.fn(() => true);
  const session = createLocalAudio("", persist, language, vi.fn());
  vi.mocked(local.saveRecording).mockRejectedValueOnce("too_large").mockRejectedValueOnce("too_large");
  vi.mocked(local.downloadRecording).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  try {
    await session.record();
    session.finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(session.getSnapshot()).toMatchObject({ phase: "upload-error", error, canDownloadDraft: true });
    await session.downloadDraft?.();
    await session.downloadDraft?.();
    await session.retryUpload();
    expect(vi.mocked(local.downloadRecording).mock.calls).toEqual([[id], [id]]);
    expect(vi.mocked(local.saveRecording).mock.calls).toEqual([[id], [id]]);
    expect(session.getSnapshot()).toMatchObject({ phase: "upload-error", error, canDownloadDraft: true });
    expect(local.discardRecording).not.toHaveBeenCalled();
    expect(persist).not.toHaveBeenCalled();
  } finally {
    session.destroy();
  }
});

it.each(["drop", "pick"])("protects the original recording through a failed replacement via %s", async (method) => {
  const persist = vi.fn(() => true);
  const session = createLocalAudio("", persist, "en", vi.fn());
  const replace = () => (method === "drop" ? session.drop("ticket") : session.pick());
  try {
    vi.mocked(local.saveRecording).mockRejectedValueOnce("file");
    await session.record();
    session.finish();
    await vi.advanceTimersByTimeAsync(0);
    const original = vi.mocked(local.saveRecording).mock.calls[0][0];
    expect(session.getSnapshot().phase).toBe("upload-error");
    vi.mocked(confirmAction).mockResolvedValueOnce(false);
    await replace();
    expect(confirmAction).toHaveBeenCalledTimes(1);
    expect(local.saveRecording).toHaveBeenCalledExactlyOnceWith(id);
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
    expect(vi.mocked(local.saveRecording).mock.calls).toEqual([[original], [original]]);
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
    await vi.advanceTimersByTimeAsync(0);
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
    await vi.advanceTimersByTimeAsync(0);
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
    await vi.advanceTimersByTimeAsync(0);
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
    await vi.advanceTimersByTimeAsync(0);
    expect(session.getSnapshot()).toMatchObject({ phase: "upload-error" });
    expect(local.saveRecording).not.toHaveBeenCalled();
    expect(local.appendRecording).toHaveBeenCalledExactlyOnceWith(id, 0, expect.any(Blob));
    expect(vi.mocked(local.appendRecording).mock.calls[0]?.[2].size).toBe("recorded audio".length);
    await session.retryUpload();
    expect(local.saveRecording).toHaveBeenCalledExactlyOnceWith(id);
    expect(persist).toHaveBeenCalledExactlyOnceWith(href);
  } finally {
    session.destroy();
  }
});

it("flushes the final fragment in sequence and waits for its acknowledgement before saving", async () => {
  const first = deferred<void>();
  const final = deferred<void>();
  vi.mocked(local.appendRecording).mockReturnValueOnce(first.promise).mockReturnValueOnce(final.promise);
  const persist = vi.fn(() => true);
  const session = createLocalAudio("", persist, "en", vi.fn());
  try {
    const start = session.record();
    expect(getUserMedia).toHaveBeenCalledOnce();
    expect(local.beginRecording).not.toHaveBeenCalled();
    await start;
    const data = new Blob(["first"]);
    activeRecorder?.ondataavailable?.({ data });
    session.finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(local.appendRecording).toHaveBeenCalledExactlyOnceWith(id, 0, data);
    expect(local.saveRecording).not.toHaveBeenCalled();
    expect(stopTrack).toHaveBeenCalledOnce();
    first.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(local.appendRecording).toHaveBeenNthCalledWith(2, id, 1, expect.any(Blob));
    expect(local.saveRecording).not.toHaveBeenCalled();
    final.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(local.saveRecording).toHaveBeenCalledExactlyOnceWith(id);
    expect(persist).toHaveBeenCalledExactlyOnceWith(href);
    expect(local.discardRecording).toHaveBeenCalledExactlyOnceWith(id);
  } finally {
    session.destroy();
  }
});

it("keeps the confirmed prefix after disk failure and retains recovery after download cancellation", async () => {
  const failing = deferred<void>();
  vi.mocked(local.appendRecording).mockResolvedValueOnce(undefined).mockReturnValueOnce(failing.promise);
  vi.mocked(local.downloadRecording).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  const persist = vi
    .fn(() => false)
    .mockReturnValueOnce(false)
    .mockReturnValueOnce(true);
  const session = createLocalAudio("", persist, "ru", vi.fn());
  try {
    await session.record();
    for (const fragment of ["saved", "disk full", "do not write"]) {
      activeRecorder?.ondataavailable?.({ data: new Blob([fragment]) });
    }
    await vi.advanceTimersByTimeAsync(0);
    failing.reject("file");
    await vi.advanceTimersByTimeAsync(0);
    expect(local.appendRecording).toHaveBeenCalledTimes(2);
    expect(stopTrack).toHaveBeenCalledOnce();
    expect(session.getSnapshot()).toMatchObject({
      phase: "upload-error",
      canDownloadDraft: true,
      error: "Не удалось прочитать или записать файл",
    });
    expect(local.saveRecording).not.toHaveBeenCalled();
    await session.downloadDraft?.();
    await session.downloadDraft?.();
    expect(vi.mocked(local.downloadRecording).mock.calls).toEqual([[id], [id]]);
    expect(local.discardRecording).not.toHaveBeenCalled();
    await session.retryUpload();
    expect(session.getSnapshot().phase).toBe("upload-error");
    expect(local.discardRecording).not.toHaveBeenCalled();
    await session.retryUpload();
    expect(vi.mocked(local.saveRecording).mock.calls).toEqual([[id], [id]]);
    expect(session.getSnapshot()).toMatchObject({ src: href, phase: "ready" });
    expect(local.discardRecording).toHaveBeenCalledExactlyOnceWith(id);
  } finally {
    session.destroy();
  }
});

it("keeps a native dialog exclusive from save and discard, and reports download errors", async () => {
  const download = deferred<boolean>();
  vi.mocked(local.downloadRecording).mockReturnValueOnce(download.promise);
  const session = createLocalAudio("", () => true, "en", vi.fn());
  try {
    await session.record();
    track.onended?.();
    await vi.advanceTimersByTimeAsync(0);
    const open = session.downloadDraft?.();
    expect(session.getSnapshot().downloadingDraft).toBe(true);
    expect(session.confirmDiscard?.(vi.fn())).toBe(false);
    await session.retryUpload();
    await session.pick();
    expect(local.saveRecording).not.toHaveBeenCalled();
    expect(local.pickAttachments).not.toHaveBeenCalled();
    download.reject("file");
    await open;
    expect(session.getSnapshot()).toMatchObject({
      phase: "upload-error",
      error: "Could not read or write the file",
      downloadingDraft: false,
    });
  } finally {
    session.destroy();
    await vi.advanceTimersByTimeAsync(0);
  }
});

it("stops a late permission grant after teardown and never creates a native draft", async () => {
  const permission = deferred<Awaited<ReturnType<typeof getUserMedia>>>();
  getUserMedia.mockReturnValueOnce(permission.promise);
  const first = createLocalAudio("", vi.fn(), "en", vi.fn());
  const second = createLocalAudio("", vi.fn(), "en", vi.fn());
  const start = first.record();
  first.destroy();
  try {
    await second.record();
    expect(second.getSnapshot().error).toBe("Another recording is using the microphone");
    expect(getUserMedia).toHaveBeenCalledOnce();
    permission.resolve({ getTracks: () => [track] });
    await start;
    expect(stopTrack).toHaveBeenCalledOnce();
    expect(local.beginRecording).not.toHaveBeenCalled();
    await second.record();
    expect(second.getSnapshot().phase).toBe("recording");
  } finally {
    second.destroy();
    await vi.advanceTimersByTimeAsync(0);
  }
});

it("releases the microphone during slow native setup and discards a late draft after teardown", async () => {
  const pending = deferred<string>();
  vi.mocked(local.beginRecording).mockReturnValueOnce(pending.promise);
  const session = createLocalAudio("", vi.fn(), "en", vi.fn());
  const start = session.record();
  await vi.advanceTimersByTimeAsync(0);
  expect(local.beginRecording).toHaveBeenCalledOnce();
  session.destroy();
  expect(stopTrack).toHaveBeenCalledOnce();
  pending.resolve(id);
  await start;
  expect(local.discardRecording).toHaveBeenCalledExactlyOnceWith(id);
  expect(local.appendRecording).not.toHaveBeenCalled();
});

it("defers teardown discard until the in-flight write settles and never writes the tail", async () => {
  const pending = deferred<void>();
  vi.mocked(local.appendRecording).mockReturnValueOnce(pending.promise);
  const session = createLocalAudio("", vi.fn(), "en", vi.fn());
  await session.record();
  activeRecorder?.ondataavailable?.({ data: new Blob(["first"]) });
  activeRecorder?.ondataavailable?.({ data: new Blob(["queued"]) });
  await vi.advanceTimersByTimeAsync(0);
  session.destroy();
  expect(local.discardRecording).not.toHaveBeenCalled();
  pending.resolve();
  await vi.advanceTimersByTimeAsync(0);
  expect(local.appendRecording).toHaveBeenCalledTimes(1);
  expect(local.discardRecording).toHaveBeenCalledExactlyOnceWith(id);
  expect(local.saveRecording).not.toHaveBeenCalled();
});

it("retries cleanup without reapplying a previously saved attachment", async () => {
  const persist = vi.fn(() => true);
  vi.mocked(local.discardRecording).mockRejectedValueOnce("file");
  const session = createLocalAudio("", persist, "en", vi.fn());
  try {
    await session.record();
    session.finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(session.getSnapshot()).toMatchObject({ src: href, phase: "upload-error", canDownloadDraft: false });
    expect(persist).toHaveBeenCalledExactlyOnceWith(href);
    await session.retryUpload();
    expect(persist).toHaveBeenCalledTimes(1);
    expect(local.saveRecording).toHaveBeenCalledExactlyOnceWith(id);
    expect(vi.mocked(local.discardRecording).mock.calls).toEqual([[id], [id]]);
    expect(session.getSnapshot()).toMatchObject({ src: href, phase: "ready" });
  } finally {
    session.destroy();
  }
});

it("releases capture after native draft creation fails and permits a fresh gesture", async () => {
  vi.mocked(local.beginRecording).mockRejectedValueOnce("conflict");
  const session = createLocalAudio("", vi.fn(), "en", vi.fn());
  try {
    await session.record();
    expect(stopTrack).toHaveBeenCalledOnce();
    expect(session.getSnapshot()).toMatchObject({ phase: "empty", error: "The item has changed or already exists" });
    expect(local.appendRecording).not.toHaveBeenCalled();
    await session.record();
    expect(session.getSnapshot().phase).toBe("recording");
    expect(getUserMedia).toHaveBeenCalledTimes(2);
  } finally {
    session.destroy();
    await vi.advanceTimersByTimeAsync(0);
  }
});

it.each(["permission", "native draft"])(
  "retires a hidden start during %s even if the window returns",
  async (stage) => {
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    const recorderStart = vi.spyOn(RecorderFixture.prototype, "start");
    const permission = deferred<Awaited<ReturnType<typeof getUserMedia>>>();
    const native = deferred<string>();
    if (stage === "permission") getUserMedia.mockReturnValueOnce(permission.promise);
    else vi.mocked(local.beginRecording).mockReturnValueOnce(native.promise);
    const persist = vi.fn(() => true);
    const session = createLocalAudio("", persist, "en", vi.fn());
    try {
      const start = session.record();
      await vi.advanceTimersByTimeAsync(0);
      hidden.mockReturnValue(true);
      document.dispatchEvent(new Event("visibilitychange"));
      if (stage === "native draft") expect.soft(stopTrack).toHaveBeenCalledOnce();
      hidden.mockReturnValue(false);
      document.dispatchEvent(new Event("visibilitychange"));
      if (stage === "permission") permission.resolve({ getTracks: () => [track] });
      else native.resolve(id);
      await start;

      expect(session.getSnapshot().phase).toBe("empty");
      expect(stopTrack).toHaveBeenCalledOnce();
      expect(local.beginRecording).toHaveBeenCalledTimes(stage === "permission" ? 0 : 1);
      expect(local.discardRecording).toHaveBeenCalledTimes(stage === "permission" ? 0 : 1);
      if (stage === "native draft") expect(local.discardRecording).toHaveBeenCalledWith(id);
      expect(local.appendRecording).not.toHaveBeenCalled();
      expect(local.saveRecording).not.toHaveBeenCalled();
      expect(persist).not.toHaveBeenCalled();

      await session.record();
      expect(getUserMedia).toHaveBeenCalledTimes(2);
      expect(session.getSnapshot().phase).toBe("recording");
      hidden.mockReturnValue(true);
      document.dispatchEvent(new Event("visibilitychange"));
      expect(session.getSnapshot().phase).toBe("recording");
    } finally {
      session.destroy();
      hidden.mockRestore();
      recorderStart.mockRestore();
      await vi.advanceTimersByTimeAsync(0);
    }
  },
);

it("leaves a newer capture alone when an abandoned native draft resolves", async () => {
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  const native = deferred<string>();
  vi.mocked(local.beginRecording).mockReturnValueOnce(native.promise);
  const session = createLocalAudio("", vi.fn(), "en", vi.fn());
  const start = session.record();
  let next: ReturnType<typeof reserveMicrophone>;
  try {
    await vi.advanceTimersByTimeAsync(0);
    hidden.mockReturnValue(true);
    document.dispatchEvent(new Event("visibilitychange"));
    hidden.mockReturnValue(false);
    const stopNext = vi.fn();
    getUserMedia.mockResolvedValueOnce({ getTracks: () => [{ stop: stopNext, onended: null }] });
    next = reserveMicrophone();
    expect(next).toBeDefined();
    await next?.request({ audio: true });
    native.resolve(id);
    await start;
    expect(local.discardRecording).toHaveBeenCalledExactlyOnceWith(id);
    expect(stopTrack).toHaveBeenCalledOnce();
    expect(stopNext).not.toHaveBeenCalled();
    expect(reserveMicrophone()).toBeUndefined();
  } finally {
    native.resolve(id);
    await start;
    next?.release();
    session.destroy();
    hidden.mockRestore();
  }
});
