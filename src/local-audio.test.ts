import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createLocalAudio } from "./local-audio";
import { MAX_RECORDING_SECONDS } from "./lib/editor/kakdela-editor/feature/audio/types";
import { local } from "./platform";
import { confirmAction } from "./confirm-action";

vi.mock("./confirm-action", () => ({ confirmAction: vi.fn() }));

vi.mock("./platform", async (load) => ({
  ...(await load<typeof import("./platform")>()),
  local: { putFile: vi.fn(), pickAttachments: vi.fn() },
}));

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

it("keeps the previous recording and retries the same local draft after a failed import", async () => {
  const previous = "/api/audio/11111111-1111-4111-8111-111111111111";
  const persist = vi.fn(() => true);
  const draft = new File(["recording"], "replacement.webm", { type: "audio/webm" });
  vi.mocked(local.putFile).mockRejectedValueOnce(new Error("import failed"));
  const session = createLocalAudio(previous, persist, "en", vi.fn());
  try {
    await session.upload(draft);
    expect(session.getSnapshot()).toMatchObject({ phase: "upload-error", src: previous });
    expect(persist).not.toHaveBeenCalled();
    await session.pick();
    expect(session.getSnapshot()).toMatchObject({ phase: "upload-error", src: previous });
    await session.retryUpload();
    expect(local.putFile).toHaveBeenNthCalledWith(1, draft);
    expect(local.putFile).toHaveBeenNthCalledWith(2, draft);
    expect(persist).toHaveBeenCalledExactlyOnceWith(href);
    expect(session.getSnapshot()).toMatchObject({ phase: "ready", src: href });
  } finally {
    session.destroy();
  }
});

it.each(["drop", "pick"])("protects the original recording through a failed replacement via %s", async (method) => {
  const persist = vi.fn(() => true);
  const session = createLocalAudio("", persist, "en", vi.fn());
  const replacement = new File(["other"], "other.webm", { type: "audio/webm" });
  const replace = () => (method === "drop" ? session.upload(replacement) : session.pick());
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
    if (method === "drop") vi.mocked(local.putFile).mockRejectedValueOnce(new Error("still full"));
    else vi.mocked(local.pickAttachments).mockResolvedValueOnce([]);
    await replace();
    if (method === "drop") expect(local.putFile).toHaveBeenLastCalledWith(replacement);
    else expect(local.pickAttachments).toHaveBeenCalledWith("audio");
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
    if (method === "drop") await session.upload(new File(["replacement"], "replacement.webm"));
    else {
      vi.mocked(local.pickAttachments).mockResolvedValueOnce([attachment]);
      await session.pick();
    }
    expect(confirmAction).toHaveBeenCalledTimes(1);
    expect(session.getSnapshot()).toMatchObject({ phase: "ready", src: href });
    await session.retryUpload();
    expect(persist).toHaveBeenCalledExactlyOnceWith(href);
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
