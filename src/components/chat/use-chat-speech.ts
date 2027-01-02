import { editorText as t } from "@/i18n";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { toast } from "sonner";

import { useSpeechRecorder } from "@/components/ai/speech/use-speech-recorder";
import { recorderCancelCopy } from "@/components/ai/speech/speech-recorder";
import { useDictationProvider } from "@/components/ai/speech/use-dictation-provider";
import { transcribeEditorSpeech } from "@/lib/client/editor-ai";
import { CHAT_MAX_MESSAGE_CHARS } from "@/lib/client/ai-chat";
import type { ChatController } from "./use-chat-controller";

type SpeechChat = ChatController;
export function useChatSpeech(chat: SpeechChat) {
  const input = useRef<HTMLTextAreaElement>(null);
  const identity = JSON.stringify([chat.conversationId, chat.spaceId, chat.scope]);
  const latest = useRef({ chat, identity });
  useLayoutEffect(() => {
    latest.current = { chat, identity };
  });
  const session = useRef<string | null>(null);
  const focusAfterSpeech = useRef(false);
  const notification = useRef<string | number | undefined>(undefined);
  const [notice, setNotice] = useState("");
  const provider = useDictationProvider(transcribeEditorSpeech, true, identity);
  const speech = useSpeechRecorder(
    provider.transcribe,
    (text, destination) => {
      const current = latest.current;
      if (session.current !== current.identity) return;
      const owner = current.chat;
      const value = owner.draft.length ? `${owner.draft}\n${text}` : text;
      // Preserve every character, including over-limit STT, for manual recovery.
      owner.setDraft(value);
      setNotice(t("Расшифровка готова"));
      focusAfterSpeech.current = true;
      if (
        destination === "send" &&
        !owner.draft.length &&
        value.trim() &&
        value.length <= CHAT_MAX_MESSAGE_CHARS &&
        !owner.busy &&
        !owner.loading &&
        !owner.mutationPending &&
        !owner.active
      ) {
        // The controller revalidates its snapshot/lock and owns idempotency/recovery.
        void owner.send(value).catch(() => setNotice(t("Не удалось отправить сообщение. Текст сохранён.")));
      }
    },
    {
      prepare: provider.prepare,
      interruption: "transcribe",
      errorView: true,
      onInterrupted: () => {
        notification.current = toast.error(t("Запись прервалась"), { position: "top-center" });
      },
    },
  );
  const actions = useRef(speech);
  useLayoutEffect(() => {
    actions.current = speech;
  });
  useLayoutEffect(() => {
    // Cleanup happens before callbacks can target the next route/account/context.
    return () => {
      session.current = null;
      focusAfterSpeech.current = false;
      actions.current.cancel();
      if (notification.current !== undefined) toast.dismiss(notification.current);
    };
  }, [identity]);
  const cancel = () => {
    setNotice(t(recorderCancelCopy[speech.state.phase].notice));
    session.current = null;
    speech.cancel();
    if (notification.current !== undefined) toast.dismiss(notification.current);
    focusAfterSpeech.current = true;
  };
  const active = speech.state.phase !== "idle";
  useLayoutEffect(() => {
    // The textarea stays mounted, but cannot receive focus until inert is removed.
    if (!active && focusAfterSpeech.current) {
      focusAfterSpeech.current = false;
      input.current?.focus({ preventScroll: true });
    }
  }, [active]);
  useEffect(() => {
    if (!active) return;
    const escape = (event: KeyboardEvent) => {
      if (
        event.key === "Escape" &&
        !(event.target as Element | null)?.closest?.('[role="dialog"], [role="alertdialog"]')
      ) {
        event.preventDefault();
        event.stopPropagation();
        cancel();
      }
    };
    document.addEventListener("keydown", escape, true);
    return () => document.removeEventListener("keydown", escape, true);
  });
  return {
    input,
    speech: { ...speech, cancel },
    active,
    notice,
    offer: provider.offer,
    dismissOffer: provider.dismiss,
    start: () => {
      session.current = latest.current.identity;
      setNotice("");
      if (notification.current !== undefined) toast.dismiss(notification.current);
      void speech.start();
    },
  };
}
