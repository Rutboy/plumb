import { editorText as t, getLanguage } from "@/i18n";
("use client");

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { LoaderCircle, RotateCcw, TextCursorInput, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { AIComposerSubmit } from "@/components/ai/composer";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { SPEECH_MAX_SECONDS } from "@/lib/ai/speech";
import type { useSpeechRecorder } from "./use-speech-recorder";
import { RecordingWaveform } from "./recording-waveform";
import "./speech-recorder.css";

export const recorderCancelCopy = {
  idle: { label: "Закрыть сообщение", notice: "Сообщение закрыто" },
  permission: { label: "Отменить голосовой ввод", notice: "Голосовой ввод отменён" },
  recording: { label: "Отменить запись", notice: "Запись отменена" },
  transcribing: { label: "Отменить расшифровку", notice: "Расшифровка отменена" },
  error: { label: "Закрыть сообщение", notice: "Сообщение закрыто" },
};

export function Waveform({ analyser }: { analyser?: AnalyserNode }) {
  const bars = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!analyser || !bars.current) return;
    const elements = Array.from(bars.current.children) as HTMLElement[];
    const samples = new Uint8Array(analyser.fftSize);
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    const history = Array<number>(elements.length).fill(0);
    const heights = Array<number>(elements.length).fill(4);
    let frame = 0;
    let sampledAt = 0;
    let previousFrame = 0;
    let smoothed = 0;
    const draw = (now: number) => {
      const elapsed = Math.min(64, now - (previousFrame || now - 16));
      previousFrame = now;
      if (now - sampledAt >= (reduced.matches ? 500 : 64)) {
        // RMS of the actual time-domain signal: this is recorded loudness
        // history, not decorative equalizer frequencies or random animation.
        analyser.getByteTimeDomainData(samples);
        let energy = 0;
        for (const sample of samples) energy += ((sample - 128) / 128) ** 2;
        const amplitude = Math.min(1, Math.sqrt(energy / samples.length) * 4);
        smoothed += (amplitude - smoothed) * (amplitude > smoothed ? 0.65 : 0.3);
        history.shift();
        history.push(smoothed);
        sampledAt = now;
        if (reduced.matches) {
          elements.forEach((element, i) => {
            element.style.height = `${4 + history[i]! * 24}px`;
          });
        }
      }
      if (!reduced.matches) {
        const blend = 1 - Math.exp(-elapsed / 60);
        elements.forEach((element, i) => {
          heights[i] += (4 + history[i]! * 24 - heights[i]!) * blend;
          element.style.height = `${heights[i]}px`;
        });
      }
      frame = window.requestAnimationFrame(draw);
    };
    frame = window.requestAnimationFrame(draw);
    return () => window.cancelAnimationFrame(frame);
  }, [analyser]);
  return (
    <div ref={bars} className="kakdela-ai-waveform" aria-hidden="true">
      {Array.from({ length: 16 }, (_, i) => (
        <span key={i} />
      ))}
    </div>
  );
}

function RecordingTime({ started }: { started: number }) {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const timer = setInterval(
      () => setSeconds(Math.min(SPEECH_MAX_SECONDS, Math.floor((Date.now() - started) / 1000))),
      250,
    );
    return () => clearInterval(timer);
  }, [started]);
  return (
    <span
      className="kakdela-ai-recording-time"
      aria-label={
        getLanguage() === "en"
          ? Math.floor(seconds / 60) + " minutes " + (seconds % 60) + " seconds, maximum 10 minutes"
          : `Длительность записи ${Math.floor(seconds / 60)} минут ${seconds % 60} секунд, максимум 10 минут`
      }
    >
      {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
      {seconds >= SPEECH_MAX_SECONDS - 60 && <span className="kakdela-ai-recording-limit"> / 10:00</span>}
    </span>
  );
}

export function SpeechRecorder({
  speech,
  expanded = false,
}: {
  speech: ReturnType<typeof useSpeechRecorder>;
  expanded?: boolean;
}) {
  const { state } = speech;
  const cancel = useRef<HTMLButtonElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const focusedAction = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!expanded) return;
    let pointerAction = false;
    const navigationKeys = new Set(["Tab", "Enter", " ", "Escape", "Home", "End", "PageUp", "PageDown"]);
    const keyboard = (event: KeyboardEvent) => {
      if (host.current && (navigationKeys.has(event.key) || event.key.startsWith("Arrow"))) {
        pointerAction = false;
        host.current.dataset.keyboardNavigation = "true";
      }
    };
    const pointer = () => {
      pointerAction = true;
      if (host.current) host.current.dataset.keyboardNavigation = "false";
    };
    const activate = (event: MouseEvent) => {
      if (!pointerAction && event.detail === 0 && event.isTrusted && host.current)
        host.current.dataset.keyboardNavigation = "true";
      pointerAction = false;
    };
    document.addEventListener("keydown", keyboard, true);
    document.addEventListener("pointerdown", pointer, true);
    document.addEventListener("click", activate, true);
    return () => {
      document.removeEventListener("keydown", keyboard, true);
      document.removeEventListener("pointerdown", pointer, true);
      document.removeEventListener("click", activate, true);
    };
  }, [expanded]);
  useLayoutEffect(() => {
    if (
      expanded &&
      focusedAction.current &&
      !focusedAction.current.isConnected &&
      document.activeElement === document.body
    ) {
      cancel.current?.focus({ preventScroll: true });
    }
  }, [expanded, state.phase]);
  useEffect(() => {
    cancel.current?.focus({ preventScroll: true });
  }, []);
  const copy = recorderCancelCopy[state.phase];
  const content = (
    <div
      className="kakdela-ai-recorder"
      role="group"
      aria-label={t("Голосовой ввод")}
      data-recording={state.phase === "recording"}
    >
      {state.phase === "recording" ? (
        <div className="kakdela-ai-recording-signal">
          <span className="kakdela-ai-recording-dot" aria-hidden="true" />
          {expanded ? <RecordingWaveform analyser={state.analyser} /> : <Waveform analyser={state.analyser} />}
          <RecordingTime started={state.started} />
        </div>
      ) : (
        <div className="kakdela-ai-recording-message">
          {state.phase !== "error" && <LoaderCircle className="kakdela-ai-spinner" aria-hidden="true" />}
          <div>
            {state.phase === "permission"
              ? t("Разрешите доступ к микрофону…")
              : state.phase === "error"
                ? t(state.message)
                : t("Расшифровываем…")}
            {state.phase === "transcribing" && state.message && <small>{t(state.message)}</small>}
          </div>
        </div>
      )}
      <div className="kakdela-ai-recording-actions">
        {expanded ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                ref={cancel}
                type="button"
                variant="ghost"
                size="icon"
                aria-label={t(copy.label)}
                onClick={speech.cancel}
              >
                <X aria-hidden="true" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top">{t(copy.label)} · Esc</TooltipContent>
          </Tooltip>
        ) : (
          <Button
            ref={cancel}
            type="button"
            variant="ghost"
            size="icon"
            aria-label={t("Отменить запись")}
            title={t("Отменить запись · Esc")}
            onClick={speech.cancel}
          >
            <X aria-hidden="true" />
          </Button>
        )}
        {state.phase === "recording" && (
          <>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  className="kakdela-ai-transcribe"
                  aria-label={t("Преобразовать в текст")}
                  onClick={() => speech.finish("text")}
                >
                  <TextCursorInput aria-hidden="true" />
                  {t("В текст")}
                </Button>
              </TooltipTrigger>
              <TooltipContent side="top">{t("Расшифровать и редактировать")}</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <AIComposerSubmit
                  type="button"
                  className="kakdela-ai-submit"
                  aria-label={t("Отправить")}
                  onClick={() => speech.finish("send")}
                />
              </TooltipTrigger>
              <TooltipContent side="top">{t("Расшифровать и отправить")}</TooltipContent>
            </Tooltip>
          </>
        )}
        {state.phase === "error" && state.audio && (
          <Button
            type="button"
            variant="secondary"
            className="kakdela-ai-retry"
            aria-label={t("Повторить расшифровку")}
            onClick={speech.retry}
          >
            <RotateCcw aria-hidden="true" />
            {t("Повторить")}
          </Button>
        )}
      </div>
    </div>
  );
  return (
    <TooltipProvider delayDuration={500}>
      {expanded ? (
        <div
          ref={host}
          className="kakdela-speech-expanded"
          data-keyboard-navigation={false}
          onFocusCapture={(event) => {
            focusedAction.current = event.target;
          }}
        >
          {content}
        </div>
      ) : (
        content
      )}
    </TooltipProvider>
  );
}
