import { ComposerPanel } from "@/lib/editor/kakdela-editor/feature/ai/composer-panel";
import { setLanguage } from "@/i18n";
import { useChatSpeech } from "@/components/chat/use-chat-speech";
import type { ChatController } from "@/components/chat/use-chat-controller";
import * as editorSpeech from "@/lib/client/editor-ai";
import { render, screen, fireEvent, act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useSpeechRecorder } from "./use-speech-recorder";
import { aiPlatform } from "@/platform";
import type { SpeechSettings } from "@/lib/ai/types";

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
const tinyasr: SpeechSettings = {
  provider: "TINYASR",
  language: "auto",
  hasKey: false,
  ready: true,
  vaultError: false,
  model: { status: "installed", downloadedBytes: 39_215_808, totalBytes: 39_215_808, error: null },
};
const track = { stop: vi.fn(), onended: null as (() => void) | null };
const transcribe = vi.fn(),
  transcript = vi.fn(),
  interrupted = vi.fn(),
  close = vi.fn(async () => {});
beforeEach(() => {
  vi.clearAllMocks();
  audio = new Blob(["audio"]);
  transcribe.mockResolvedValue("Результат.");
  vi.spyOn(aiPlatform, "speechSettings").mockResolvedValue(tinyasr);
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
  vi.restoreAllMocks();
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
  expect(transcribe).toHaveBeenCalledOnce();
  expect(transcript).not.toHaveBeenCalled();
  await act(async () => result.current.retry());
  expect(transcribe).toHaveBeenCalledTimes(2);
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

it("excludes Chat, the editor and an audio block while a permission request is pending", async () => {
  let grant!: (stream: MediaStream) => void;
  const request = vi.mocked(navigator.mediaDevices.getUserMedia);
  request.mockReturnValueOnce(
    new Promise((resolve) => {
      grant = resolve;
    }),
  );
  const chat = setup();
  const editor = renderHook(() => useSpeechRecorder(transcribe, transcript));
  const { createLocalAudio } = await import("@/local-audio");
  const block = createLocalAudio("", vi.fn(), "en", vi.fn());
  let starting!: Promise<void>;
  act(() => {
    starting = chat.result.current.start();
  });
  expect(request).toHaveBeenCalledOnce();
  await act(async () => editor.result.current.start());
  await block.record();
  expect(request).toHaveBeenCalledOnce();
  expect(editor.result.current.state).toMatchObject({
    phase: "idle",
    message: "Микрофон уже используется для другой записи.",
  });
  expect(block.getSnapshot()).toMatchObject({ phase: "empty", error: "Another recording is using the microphone" });

  act(() => chat.result.current.cancel());
  await act(async () => editor.result.current.start());
  expect(request).toHaveBeenCalledOnce();
  await act(async () => {
    grant({ getTracks: () => [track] } as unknown as MediaStream);
    await starting;
  });
  expect(track.stop).toHaveBeenCalledOnce();
  await act(async () => editor.result.current.start());
  expect(request).toHaveBeenCalledTimes(2);
  expect(editor.result.current.state.phase).toBe("recording");
  expect(transcribe).not.toHaveBeenCalled();
  block.destroy();
});

it("keeps an editor capture local when device loss races Send", async () => {
  const { result } = renderHook(() => useSpeechRecorder(transcribe, transcript));
  await act(async () => result.current.start());
  await act(async () => {
    result.current.finish("send");
    track.onended?.();
  });
  expect(result.current.state).toMatchObject({ phase: "error", destination: "text", audio });
  expect(transcribe).not.toHaveBeenCalled();
  expect(transcript).not.toHaveBeenCalled();
  expect(track.stop).toHaveBeenCalledOnce();
});

it("keeps the existing Chat draft when a hidden capture races Send before visibilitychange", async () => {
  const convert = vi.spyOn(editorSpeech, "transcribeEditorSpeech").mockResolvedValue("Результат.");
  const chat = {
    conversationId: "chat",
    spaceId: "space",
    draft: "",
    setDraft: vi.fn(),
    send: vi.fn(),
  } as unknown as ChatController;
  const { result } = renderHook(() => useChatSpeech(chat));
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  try {
    await act(async () => result.current.start());
    expect(convert).not.toHaveBeenCalled();
    await act(async () => {
      result.current.speech.finish("send");
      hidden.mockReturnValue(true);
    });
    expect(convert).toHaveBeenCalledOnce();
    expect(chat.setDraft).toHaveBeenCalledExactlyOnceWith("Результат.");
    expect(chat.send).not.toHaveBeenCalled();
  } finally {
    hidden.mockRestore();
    convert.mockRestore();
  }
});

it("offers installation on the first dictation gesture without opening the microphone", async () => {
  const unavailable: SpeechSettings = {
    ...tinyasr,
    provider: null,
    ready: false,
    model: { ...tinyasr.model, status: "absent", downloadedBytes: 0 },
  };
  vi.mocked(aiPlatform.speechSettings).mockResolvedValue(unavailable);
  const convert = vi.spyOn(editorSpeech, "transcribeEditorSpeech");
  const chat = { conversationId: "chat", spaceId: "space", scope: "space", draft: "" } as unknown as ChatController;
  const { result } = renderHook(() => useChatSpeech(chat));
  await act(async () => {
    result.current.start();
  });
  expect(result.current.offer).toEqual(unavailable);
  expect(navigator.mediaDevices.getUserMedia).not.toHaveBeenCalled();
  expect(convert).not.toHaveBeenCalled();
});

it("retains a capture if the speech profile changes and only transcribes on explicit retry", async () => {
  const convert = vi.spyOn(editorSpeech, "transcribeEditorSpeech").mockResolvedValue("Результат.");
  const chat = {
    conversationId: "chat",
    spaceId: "space",
    scope: "space",
    draft: "",
    setDraft: vi.fn(),
    send: vi.fn(),
  } as unknown as ChatController;
  const { result } = renderHook(() => useChatSpeech(chat));
  await act(async () => {
    result.current.start();
  });
  expect(result.current.speech.state.phase).toBe("recording");
  vi.mocked(aiPlatform.speechSettings).mockResolvedValue({ ...tinyasr, provider: "OPENROUTER", hasKey: true });
  await act(async () => {
    result.current.speech.finish("send");
  });
  expect(convert).not.toHaveBeenCalled();
  expect(result.current.speech.state).toMatchObject({ phase: "error", audio });
  const manual = { ...tinyasr, language: "ru" as const };
  vi.mocked(aiPlatform.speechSettings).mockResolvedValue(manual);
  await act(async () => {
    await result.current.speech.retry();
  });
  expect(convert).toHaveBeenCalledExactlyOnceWith(audio, expect.any(AbortSignal), manual);
  expect(chat.setDraft).toHaveBeenCalledExactlyOnceWith("Результат.");
  expect(chat.send).not.toHaveBeenCalled();
});

it("salvages buffered Chat audio once if the recorder throws during interruption", async () => {
  const { result } = setup();
  await act(async () => result.current.start());
  const recorder = Recorder.current;
  const stopped = recorder.onstop;
  recorder.ondataavailable?.({ data: audio });
  const stop = vi.spyOn(recorder, "stop").mockImplementation(() => {
    throw new DOMException("", "InvalidStateError");
  });
  await act(async () => {
    track.onended?.();
    stopped?.();
  });
  expect(stop).toHaveBeenCalledOnce();
  expect(interrupted).toHaveBeenCalledOnce();
  expect(transcribe).toHaveBeenCalledOnce();
  expect(transcript).toHaveBeenCalledExactlyOnceWith("Результат.", "text");
  expect(track.stop).toHaveBeenCalledOnce();
});

it.each(["cancel", "unmount", "scope"])(
  "never starts interrupted Chat STT after %s during encoder flush",
  async (action) => {
    const convert = vi.spyOn(editorSpeech, "transcribeEditorSpeech").mockResolvedValue("Результат.");
    const chat = {
      conversationId: "chat",
      spaceId: "space",
      scope: "ALL_SPACES",
      draft: "",
      setDraft: vi.fn(),
      send: vi.fn(),
    } as unknown as ChatController;
    const { result, rerender, unmount } = renderHook(({ owner }) => useChatSpeech(owner), {
      initialProps: { owner: chat },
    });
    try {
      await act(async () => result.current.start());
      expect(convert).not.toHaveBeenCalled();
      const recorder = Recorder.current;
      const finalData = recorder.ondataavailable;
      const stopped = recorder.onstop;
      act(() => {
        track.onended?.();
        if (action === "cancel") result.current.speech.cancel();
        if (action === "unmount") unmount();
        if (action === "scope") rerender({ owner: { ...chat, scope: "space" } });
      });
      await act(async () => {
        finalData?.({ data: audio });
        stopped?.();
      });
      expect(convert).not.toHaveBeenCalled();
      expect(chat.setDraft).not.toHaveBeenCalled();
      expect(chat.send).not.toHaveBeenCalled();
      expect(track.stop).toHaveBeenCalledOnce();
    } finally {
      convert.mockRestore();
    }
  },
);

it("keeps Chat recovery inert after permission denial and after a successful retry of permission", async () => {
  const { result } = setup();
  vi.mocked(navigator.mediaDevices.getUserMedia).mockRejectedValueOnce(new DOMException("", "NotAllowedError"));
  await act(async () => result.current.start());
  expect(result.current.state).toMatchObject({ phase: "error", destination: "text" });
  expect(transcribe).not.toHaveBeenCalled();
  expect(interrupted).not.toHaveBeenCalled();
  await act(async () => result.current.start());
  expect(result.current.state.phase).toBe("recording");
  expect(transcribe).not.toHaveBeenCalled();
});

it("aborts interrupted STT on context change and ignores the old provider response", async () => {
  let reply!: (text: string) => void;
  const convert = vi.spyOn(editorSpeech, "transcribeEditorSpeech").mockImplementation(
    () =>
      new Promise((resolve) => {
        reply = resolve;
      }),
  );
  const original = {
    conversationId: "chat",
    spaceId: "space",
    scope: "ALL_SPACES",
    draft: "",
    setDraft: vi.fn(),
    send: vi.fn(),
  } as unknown as ChatController;
  const next = { ...original, scope: "space", setDraft: vi.fn(), send: vi.fn() } as ChatController;
  const { result, rerender } = renderHook(({ owner }) => useChatSpeech(owner), { initialProps: { owner: original } });
  try {
    await act(async () => result.current.start());
    await act(async () => track.onended?.());
    expect(convert).toHaveBeenCalledOnce();
    const [, signal] = convert.mock.calls[0];
    rerender({ owner: next });
    expect(signal.aborted).toBe(true);
    await act(async () => reply("Запоздалый результат"));
    expect(original.setDraft).not.toHaveBeenCalled();
    expect(next.setDraft).not.toHaveBeenCalled();
    expect(original.send).not.toHaveBeenCalled();
    expect(next.send).not.toHaveBeenCalled();
  } finally {
    convert.mockRestore();
  }
});

it.each(["Chat", "editor"])(
  "requires a fresh %s gesture after hiding during microphone permission",
  async (surface) => {
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    const request = vi.mocked(navigator.mediaDevices.getUserMedia);
    let grant!: (stream: MediaStream) => void;
    request.mockReturnValueOnce(
      new Promise((resolve) => {
        grant = resolve;
      }),
    );
    const { result } = surface === "Chat" ? setup() : renderHook(() => useSpeechRecorder(transcribe, transcript));
    const start = vi.spyOn(Recorder.prototype, "start");
    try {
      let starting!: Promise<void>;
      act(() => {
        starting = result.current.start();
      });
      expect(request).toHaveBeenCalledOnce();
      act(() => {
        hidden.mockReturnValue(true);
        document.dispatchEvent(new Event("visibilitychange"));
        hidden.mockReturnValue(false);
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await act(async () => {
        grant({ getTracks: () => [track] } as unknown as MediaStream);
        await starting;
      });
      expect(start).not.toHaveBeenCalled();
      expect(track.stop).toHaveBeenCalledOnce();
      expect(transcribe).not.toHaveBeenCalled();
      expect(transcript).not.toHaveBeenCalled();
      expect(interrupted).not.toHaveBeenCalled();
      expect(result.current.state.phase).toBe("idle");

      await act(async () => result.current.start());
      expect(request).toHaveBeenCalledTimes(2);
      expect(start).toHaveBeenCalledOnce();
      expect(result.current.state.phase).toBe("recording");
    } finally {
      hidden.mockRestore();
      start.mockRestore();
    }
  },
);
