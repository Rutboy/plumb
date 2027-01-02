"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { SPEECH_MAX_SECONDS } from "@/lib/ai/speech";
import { CAPTURE_MIME_TYPES, reserveMicrophone } from "@/lib/client/microphone";
import type { SpeechSettings } from "@/lib/ai/types";

export type SpeechDestination = "text" | "send";
export type SpeechTranscriber = (
  audio: Blob,
  signal: AbortSignal,
  expected?: Pick<SpeechSettings, "provider" | "language">,
) => Promise<string>;
export type SpeechRecorderOptions = {
  interruption?: "transcribe";
  errorView?: boolean;
  onInterrupted?: () => void;
  prepare?(retry: boolean): Promise<boolean>;
};
type State =
  | { phase: "idle"; message?: string }
  | { phase: "permission" }
  | { phase: "recording"; started: number; analyser?: AnalyserNode }
  | { phase: "transcribing"; destination: SpeechDestination; message?: string }
  | { phase: "error"; message: string; audio?: Blob; destination: SpeechDestination };

export const RECORDING_LIMIT_MESSAGE = "Достигнут лимит записи — 10 минут";

function microphoneError(error: unknown): string {
  const name = error instanceof Error ? error.name : "";
  if (name === "NotAllowedError" || name === "SecurityError")
    return "Нет доступа к микрофону. Разрешите его использование в системных настройках.";
  if (name === "NotFoundError" || name === "DevicesNotFoundError")
    return "Микрофон не найден. Подключите микрофон или введите промпт текстом.";
  if (name === "NotReadableError") return "Микрофон недоступен. Возможно, его использует другое приложение.";
  return "Не удалось начать запись. Попробуйте ещё раз или введите промпт текстом.";
}

export function useSpeechRecorder(
  transcribe: SpeechTranscriber | undefined,
  onTranscript: (text: string, destination: SpeechDestination) => void,
  options: SpeechRecorderOptions = {},
) {
  const [state, render] = useState<State>({ phase: "idle" });
  const current = useRef(state);
  const callbacks = useRef({ transcribe, onTranscript, options });
  useEffect(() => {
    callbacks.current = { transcribe, onTranscript, options };
  }, [transcribe, onTranscript, options]);
  const resources = useRef<{
    microphone?: ReturnType<typeof reserveMicrophone>;
    context?: AudioContext;
    recorder?: MediaRecorder;
    timer?: ReturnType<typeof setTimeout>;
    watcher?: ReturnType<typeof setInterval>;
    visibility?: () => void;
    abort?: AbortController;
    stop?: (destination: SpeechDestination, message?: string, interrupted?: boolean) => void;
  }>({});
  const generation = useRef(0);
  const preparing = useRef(false);
  const transition = (next: State) => {
    current.current = next;
    render(next);
  };

  const releaseMicrophone = () => {
    const resource = resources.current;
    clearTimeout(resource.timer);
    clearInterval(resource.watcher);
    resource.timer = undefined;
    resource.watcher = undefined;
    if (resource.visibility) document.removeEventListener("visibilitychange", resource.visibility);
    resource.visibility = undefined;
    resource.microphone?.release();
    resource.microphone = undefined;
    if (resource.context) void resource.context.close().catch(() => undefined);
    resource.context = undefined;
  };
  const dispose = () => {
    generation.current++;
    const recorder = resources.current.recorder;
    if (recorder) {
      recorder.ondataavailable = null;
      recorder.onstop = null;
      recorder.onerror = null;
      if (recorder.state !== "inactive") {
        try {
          recorder.stop();
        } catch {
          /* Already interrupted. */
        }
      }
    }
    resources.current.recorder = undefined;
    resources.current.stop = undefined;
    resources.current.abort?.abort();
    resources.current.abort = undefined;
    releaseMicrophone();
  };
  useLayoutEffect(
    () => () => {
      // Retire capture synchronously when the composer leaves the DOM.
      dispose();
      current.current = { phase: "idle" };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    },
    [],
  );

  const cancel = () => {
    dispose();
    transition({ phase: "idle" });
  };
  const captureError = (message: string) =>
    transition(options.errorView ? { phase: "error", message, destination: "text" } : { phase: "idle", message });
  const convert = async (audio: Blob, destination: SpeechDestination, message?: string) => {
    const id = generation.current;
    const abort = new AbortController();
    resources.current.abort = abort;
    transition({ phase: "transcribing", destination, message });
    let text: string;
    try {
      text = await callbacks.current.transcribe!(audio, abort.signal);
    } catch (error) {
      if (generation.current === id && !abort.signal.aborted) {
        transition({
          phase: "error",
          message: error instanceof Error ? error.message : "Не удалось расшифровать запись. Попробуйте ещё раз.",
          audio,
          destination,
        });
      }
      return;
    } finally {
      if (resources.current.abort === abort) resources.current.abort = undefined;
    }
    if (generation.current !== id || abort.signal.aborted) return;
    if (!text.trim()) {
      transition({
        phase: "error",
        message: "Не удалось распознать речь. Попробуйте ещё раз или запишите заново.",
        audio,
        destination,
      });
      return;
    }
    transition({ phase: "idle", message });
    // Execution errors belong to the existing execution flow, not STT retry.
    callbacks.current.onTranscript(text, destination);
  };

  const start = async () => {
    if (
      document.hidden ||
      preparing.current ||
      (current.current.phase !== "idle" && !(current.current.phase === "error" && !current.current.audio))
    )
      return;
    if (!transcribe || typeof MediaRecorder === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      captureError("Голосовой ввод недоступен на этом устройстве. Используйте текстовый ввод.");
      return;
    }
    const mimeType = CAPTURE_MIME_TYPES.find((type) => MediaRecorder.isTypeSupported(type));
    if (!mimeType) {
      captureError("Браузер не поддерживает формат записи. Используйте текстовый ввод.");
      return;
    }
    if (callbacks.current.options.prepare) {
      preparing.current = true;
      const request = generation.current;
      try {
        if (!(await callbacks.current.options.prepare(false)) || generation.current !== request || document.hidden)
          return;
      } catch {
        if (generation.current === request) captureError("Не удалось загрузить настройки транскрибации.");
        return;
      } finally {
        preparing.current = false;
      }
    }
    dispose();
    const microphone = reserveMicrophone();
    if (!microphone) {
      captureError("Микрофон уже используется для другой записи.");
      return;
    }
    resources.current.microphone = microphone;
    const id = generation.current;
    resources.current.visibility = () => {
      if (!document.hidden || generation.current !== id) return;
      if (current.current.phase === "permission") cancel();
      else
        resources.current.stop?.(
          "text",
          "Запись остановлена при скрытии страницы. Можно расшифровать записанную часть.",
          true,
        );
    };
    document.addEventListener("visibilitychange", resources.current.visibility);
    transition({ phase: "permission" });
    // Resume in the initiating gesture, including Safari/iOS. Visualization is
    // optional: microphone recording still works if Web Audio is unavailable.
    try {
      resources.current.context = new AudioContext();
      void resources.current.context.resume().catch(() => undefined);
    } catch {
      /* Keep recording without an analyser. */
    }
    try {
      const stream = await microphone.request({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
        video: false,
      });
      if (generation.current !== id) return;
      if (document.hidden) {
        cancel();
        return;
      }
      if (stream.getTracks().some((track) => track.readyState === "ended")) throw new Error();
      const recorder = new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 64_000 });
      resources.current.recorder = recorder;
      let analyser: AnalyserNode | undefined;
      try {
        if (resources.current.context) {
          analyser = resources.current.context.createAnalyser();
          analyser.fftSize = 256;
          resources.current.context.createMediaStreamSource(stream).connect(analyser);
        }
      } catch {
        /* Recording does not depend on waveform support. */
      }
      let chunks: Blob[] = [];
      let bytes = 0;
      let finish: { destination: SpeechDestination; message?: string; interrupted?: boolean } | undefined;
      let interruptionNotified = false;
      const stop = (destination: SpeechDestination, message?: string, interrupted = false) => {
        if (generation.current !== id || resources.current.recorder !== recorder) return;
        // Capture can fail while explicit Stop is flushing its final chunk.
        if (interrupted && finish) {
          finish.destination = "text";
          finish.interrupted = true;
          finish.message = message;
        }
        if (interrupted && options.interruption === "transcribe") {
          if (!interruptionNotified) {
            interruptionNotified = true;
            callbacks.current.options.onInterrupted?.();
          }
        }
        if (finish || generation.current !== id) return;
        finish = { destination, message, interrupted };
        transition({ phase: "transcribing", destination, message });
        clearTimeout(resources.current.timer);
        clearInterval(resources.current.watcher);
        // Safari finishes its MP4 container asynchronously. Keep capture alive
        // until the final dataavailable + stop events have flushed the encoder.
        try {
          if (recorder.state !== "inactive") recorder.stop();
        } catch {
          finish.destination = "text";
          finish.interrupted = true;
          handleStop();
        }
      };
      resources.current.stop = stop;
      recorder.ondataavailable = (event) => {
        if (generation.current !== id || !event.data.size) return;
        bytes += event.data.size;
        if (bytes > 24 * 1024 * 1024) {
          dispose();
          chunks = [];
          transition({ phase: "idle", message: "Запись слишком большая. Попробуйте записать более короткий промпт." });
          return;
        }
        chunks.push(event.data);
      };
      function handleStop() {
        if (generation.current !== id || resources.current.recorder !== recorder) return;
        releaseMicrophone();
        resources.current.recorder = undefined;
        resources.current.stop = undefined;
        recorder.ondataavailable = null;
        recorder.onstop = null;
        recorder.onerror = null;
        const audio = new Blob(chunks, { type: recorder.mimeType || mimeType });
        chunks = [];
        const interrupted = !finish || finish.interrupted || document.hidden;
        if (interrupted && options.interruption === "transcribe" && !interruptionNotified) {
          interruptionNotified = true;
          callbacks.current.options.onInterrupted?.();
        }
        if (generation.current !== id) return;
        if (!audio.size) {
          captureError("Запись пуста. Попробуйте ещё раз.");
          return;
        }
        if (interrupted && options.interruption === "transcribe") {
          void convert(audio, "text");
          return;
        }
        if (!finish || interrupted) {
          transition({
            phase: "error",
            audio,
            destination: "text",
            message: finish?.message ?? "Запись прервалась. Можно расшифровать сохранённую часть или отменить запись.",
          });
          return;
        }
        void convert(audio, finish.destination, finish.message);
      }
      recorder.onstop = handleStop;
      recorder.onerror = () => stop("text", "Запись прервалась. Попробуйте расшифровать записанную часть.", true);
      stream.getTracks().forEach((track) => {
        track.onended = () => stop("text", undefined, true);
      });
      recorder.start(1000);
      const started = Date.now();
      transition({ phase: "recording", started, analyser });
      const checkLimit = () => {
        if (Date.now() - started >= SPEECH_MAX_SECONDS * 1000) stop("text", RECORDING_LIMIT_MESSAGE);
      };
      resources.current.timer = setTimeout(checkLimit, SPEECH_MAX_SECONDS * 1000);
      resources.current.watcher = setInterval(checkLimit, 250);
    } catch (error) {
      if (generation.current !== id) return;
      dispose();
      captureError(microphoneError(error));
    }
  };
  const finish = (destination: SpeechDestination) => {
    if (current.current.phase !== "recording") return;
    // Even a delayed timer/click after background suspension cannot auto-send.
    const limit = Date.now() - current.current.started >= SPEECH_MAX_SECONDS * 1000;
    resources.current.stop?.(limit ? "text" : destination, limit ? RECORDING_LIMIT_MESSAGE : undefined);
  };
  const retry = async () => {
    const failed = current.current;
    if (preparing.current || failed.phase !== "error" || !failed.audio) return;
    if (callbacks.current.options.prepare) {
      preparing.current = true;
      const request = generation.current;
      try {
        if (!(await callbacks.current.options.prepare(true)) || generation.current !== request) return;
      } catch {
        if (generation.current === request)
          transition({ ...failed, message: "Не удалось загрузить настройки транскрибации." });
        return;
      } finally {
        preparing.current = false;
      }
    }
    void convert(failed.audio, callbacks.current.options.prepare ? "text" : failed.destination);
  };
  return { state, start, cancel, finish, retry };
}
