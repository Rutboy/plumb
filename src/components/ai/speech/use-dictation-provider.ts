import { useRef, useState } from "react";
import { confirmAction } from "@/confirm-action";
import { editorText as t } from "@/i18n";
import type { SpeechSettings } from "@/lib/ai/types";
import { speechAccessError, speechErrorCode, speechProviderName, transcriptionMessage } from "@/lib/client/speech";
import { aiPlatform } from "@/platform";
import type { SpeechTranscriber } from "./use-speech-recorder";

export function useDictationProvider(transcribe?: SpeechTranscriber, checkProvider = true, owner?: string) {
  const [access, setAccess] = useState<{ owner: string | undefined; settings: SpeechSettings }>();
  const showOffer = (settings?: SpeechSettings) => setAccess(settings ? { owner, settings } : undefined);
  const captured = useRef<SpeechSettings>(undefined);
  const trigger = useRef<HTMLElement | null>(null);
  const dismiss = () => {
    showOffer(undefined);
    if (trigger.current?.isConnected) trigger.current.focus({ preventScroll: true });
  };

  return {
    offer: access?.owner === owner ? access?.settings : undefined,
    dismiss,
    prepare: !checkProvider
      ? undefined
      : async (retry: boolean) => {
          if (!retry) trigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
          const settings = await aiPlatform.speechSettings();
          if (!settings.ready || !settings.provider) {
            showOffer(settings);
            return false;
          }
          if (
            retry &&
            captured.current?.provider !== settings.provider &&
            settings.provider !== "TINYASR" &&
            !(await confirmAction(
              t("Отправить аудио внешнему провайдеру?"),
              t("Расшифровать"),
              speechProviderName(settings.provider) +
                " · " +
                t("При транскрибации аудио отправляется выбранному провайдеру. Действуют его тарифы."),
            ))
          )
            return false;
          captured.current = settings;
          showOffer(undefined);
          return true;
        },
    transcribe: !checkProvider
      ? transcribe
      : async (audio: Blob, signal: AbortSignal) => {
          const expected = captured.current;
          const current = await aiPlatform.speechSettings();
          if (!current.ready) {
            if (!signal.aborted) showOffer(current);
            throw new Error(t("Подключите провайдера транскрибации."));
          }
          if (!expected || expected.provider !== current.provider || expected.language !== current.language) {
            throw new Error(transcriptionMessage("CHANGED", expected?.provider === "TINYASR"));
          }
          try {
            signal.throwIfAborted();
            return await transcribe!(audio, signal, expected);
          } catch (error) {
            const cause = error instanceof Error ? error.cause : error;
            if (!signal.aborted && speechAccessError(cause)) showOffer(current);
            if (!signal.aborted && speechErrorCode(cause) === "LANGUAGE_UNCERTAIN") showOffer(current);
            throw error;
          }
        },
  };
}
