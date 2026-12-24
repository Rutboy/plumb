import { ComposerPanel } from "@/lib/editor/kakdela-editor/feature/ai/composer-panel";
import { setLanguage } from "@/i18n";
import { render, screen, fireEvent, act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useSpeechRecorder } from "./use-speech-recorder";

class Recorder {
  static current: Recorder;
  static isTypeSupported = () => true;
  state = "inactive";
  mimeType = "audio/webm";
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor() {
    Recorder.current = this;
  }
  start() {
    this.state = "recording";
  }
  stop() {
    this.state = "inactive";
    queueMicrotask(() => {
      this.ondataavailable?.({ data: audio });
      this.onstop?.();
    });
  }
}
let audio: Blob;
const track = { stop: vi.fn(), onended: null as (() => void) | null };
const transcribe = vi.fn(),
  transcript = vi.fn(),
  interrupted = vi.fn(),
  close = vi.fn(async () => {});
beforeEach(() => {
  vi.clearAllMocks();
  audio = new Blob(["audio"]);
  transcribe.mockResolvedValue("Результат.");
  vi.stubGlobal("MediaRecorder", Recorder);
  vi.stubGlobal(
    "AudioContext",
    class {
      resume = async () => {};
      close = close;
    },
  );
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia: vi.fn(async () => ({ getTracks: () => [track] })) },
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
const setup = () =>
  renderHook(() =>
    useSpeechRecorder(transcribe, transcript, {
      interruption: "transcribe",
      errorView: true,
      onInterrupted: interrupted,
    }),
  );

it("automatically transcribes interrupted capture to text exactly once", async () => {
  const { result } = setup();
  await act(async () => result.current.start());
  await act(async () => {
    track.onended?.();
    Recorder.current.onerror?.();
  });
  expect(interrupted).toHaveBeenCalledOnce();
  expect(transcribe).toHaveBeenCalledOnce();
  expect(transcript).toHaveBeenCalledExactlyOnceWith("Результат.", "text");
  expect(track.stop).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledOnce();
});
it("an interruption racing Send forces retry to text", async () => {
  transcribe.mockRejectedValueOnce(new Error("У провайдера недостаточно средств"));
  const { result } = setup();
  await act(async () => result.current.start());
  await act(async () => {
    result.current.finish("send");
    Recorder.current.onerror?.();
  });
  expect(result.current.state).toMatchObject({ phase: "error", destination: "text", audio });
  await act(async () => result.current.retry());
  expect(transcript).toHaveBeenCalledExactlyOnceWith("Результат.", "text");
});
it("does not transcribe an interruption without audio", async () => {
  audio = new Blob([]);
  const { result } = setup();
  await act(async () => result.current.start());
  await act(async () => track.onended?.());
  expect(transcribe).not.toHaveBeenCalled();
  expect(interrupted).toHaveBeenCalledOnce();
  expect(result.current.state.phase).toBe("error");
});
it("shows unavailable capture in the opted-in error view", async () => {
  vi.stubGlobal("MediaRecorder", undefined);
  const { result } = setup();
  await act(async () => result.current.start());
  expect(result.current.state.phase).toBe("error");
});
it("cancellation ignores a late transcription and aborts its signal", async () => {
  let resolve!: (text: string) => void;
  transcribe.mockImplementation(
    () =>
      new Promise<string>((done) => {
        resolve = done;
      }),
  );
  const { result } = setup();
  await act(async () => result.current.start());
  await act(async () => result.current.finish("text"));
  act(() => result.current.cancel());
  await act(async () => resolve("Поздно"));
  expect(transcript).not.toHaveBeenCalled();
  expect(transcribe.mock.calls[0][1].aborted).toBe(true);
});
it("ten minutes and a delayed Send always return text", async () => {
  vi.useFakeTimers();
  const { result } = setup();
  await act(async () => result.current.start());
  await act(async () => {
    vi.setSystemTime(Date.now() + 600_001);
    result.current.finish("send");
  });
  expect(transcript).toHaveBeenCalledExactlyOnceWith("Результат.", "text");
});
it("page hiding salvages audio only to text", async () => {
  const { result } = setup();
  await act(async () => result.current.start());
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  expect(transcript).toHaveBeenCalledExactlyOnceWith("Результат.", "text");
  expect(interrupted).toHaveBeenCalledOnce();
  hidden.mockRestore();
});

it("keeps an interrupted editor recording for explicit conversion only", async () => {
  const { result } = renderHook(() => useSpeechRecorder(transcribe, transcript));
  await act(async () => result.current.start());
  await act(async () => track.onended?.());
  expect(transcribe).not.toHaveBeenCalled();
  expect(result.current.state).toMatchObject({ phase: "error", destination: "text", audio });
  await act(async () => result.current.retry());
  expect(transcript).toHaveBeenCalledExactlyOnceWith("Результат.", "text");
});
it("never sends automatically at the ten minute editor limit", async () => {
  vi.useFakeTimers();
  const { result } = renderHook(() => useSpeechRecorder(transcribe, transcript));
  await act(async () => result.current.start());
  await act(async () => {
    vi.advanceTimersByTime(600000);
    result.current.finish("send");
  });
  expect(transcript).toHaveBeenCalledExactlyOnceWith("Результат.", "text");
});
it.each(["NotAllowedError", "NotFoundError", "NotReadableError"])("returns to typing on %s", async (name) => {
  vi.mocked(navigator.mediaDevices.getUserMedia).mockRejectedValueOnce(Object.assign(new Error(), { name }));
  const { result } = renderHook(() => useSpeechRecorder(transcribe, transcript));
  await act(async () => result.current.start());
  expect(result.current.state).toMatchObject({ phase: "idle", message: expect.any(String) });
  expect(transcribe).not.toHaveBeenCalled();
});

it.each(["text", "send"])("requires an explicit action to run an editor instruction (%s)", async (destination) => {
  setLanguage("en");
  const onConfirm = vi.fn();
  render(
    <ComposerPanel
      scope="document"
      scopeId="test"
      kind="transformation"
      onKindChange={vi.fn()}
      isEditorTarget={() => false}
      onClose={vi.fn()}
      onConfirm={onConfirm}
      transcribe={transcribe}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Start dictation" }));
  fireEvent.click(await screen.findByRole("button", { name: destination === "text" ? "Convert to text" : "Send" }));
  await screen.findByRole("textbox", { name: "AI instruction" });
  if (destination === "text") {
    expect(onConfirm).not.toHaveBeenCalled();
    const input = screen.getByRole("textbox", { name: "AI instruction" });
    expect(input).toHaveValue("Результат.");
    fireEvent.change(input, { target: { value: "Edited" } });
    fireEvent.keyDown(input, { key: "Enter" });
  }
  expect(onConfirm).toHaveBeenCalledExactlyOnceWith(
    destination === "text" ? "Edited" : "Результат.",
    expect.any(String),
    "transformation",
  );
});
