import { ApprovalPolicySelect } from "./actions/approval-policy";
import { DraftDocuments } from "./chat-documents";
import { local } from "@/platform";
import styles from "./chat-documents.module.css";
import { Paperclip } from "lucide-react";
import { useState, useEffect, useRef, useLayoutEffect } from "react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Check, ChevronDown, Layers, Globe2, Mic } from "lucide-react";
import { AIComposerBody, AIComposerSubmit, AIComposerSurface, AIComposerTextarea } from "@/components/ai/composer";
import { AccessOffer, SpeechAccessOffer } from "@/components/ai/access-offer";
import { SpeechRecorder } from "@/components/ai/speech/speech-recorder";
import { Button } from "@/components/ui/button";
import { editorText as t } from "@/i18n";
import { CHAT_MAX_MESSAGE_CHARS } from "@/lib/client/ai-chat";
import { ChatRequestNotice } from "./chat-activity";
import { useChatSpeech } from "./use-chat-speech";
import { failure, type ChatController } from "./use-chat-controller";

export function ChatComposer({ chat }: { chat: ChatController }) {
  const voice = useChatSpeech(chat);
  const { input } = voice;
  const add = useRef<HTMLButtonElement>(null);
  const [dragging, setDragging] = useState(false);
  const hasFiles = chat.documents.documents.length > 0;
  const choose = chat.documents.add;
  const locked = chat.stopping || chat.busy || chat.loading || chat.documents.pending || voice.active;
  useEffect(() => {
    const clear = () => setDragging(false);
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") clear();
    };
    window.addEventListener("keydown", escape);
    const listen = local.onDrop((drop) => {
      clear();
      if (!locked && document.elementFromPoint(drop.x, drop.y)?.closest("[data-chat-files]")) void choose(drop.ticket);
    });
    return () => {
      window.removeEventListener("keydown", escape);
      void listen.then((stop) => stop());
    };
  }, [choose, locked]);
  const microphone = !hasFiles && !chat.busy && !chat.active && chat.draft.length === 0;
  const stopping = !!chat.active && !(chat.active.durable && (chat.draft.length > 0 || hasFiles));
  const tooLong = chat.draft.length > CHAT_MAX_MESSAGE_CHARS;
  const all = chat.scope === "ALL_SPACES";
  const space = chat.spaces.find((s) => s.id === chat.scope);
  const label = all ? t("Все пространства") : (space?.name ?? t("Пространство недоступно"));
  const labelPoints = Array.from(label),
    longLabel = labelPoints.length > 24;
  const blocked = chat.stopping || chat.documents.blocked || chat.loading || chat.busy || chat.mutationPending;
  const unavailable = !all && !space;
  useLayoutEffect(() => {
    if (!chat.loading) input.current?.focus({ preventScroll: true });
  }, [input, chat.loading]);
  return (
    <div
      data-chat-files
      data-document-drag-over={dragging || undefined}
      className={"chat-composer-column " + styles.composer}
      onDragOver={(event) => {
        if (!locked && event.dataTransfer.types.includes("Files")) setDragging(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
      }}
    >
      {chat.documents.error && (
        <p role="alert" className="chat-error">
          {chat.documents.error}
        </p>
      )}
      {chat.error === "PROVIDER_REQUIRED" || chat.error === "PROVIDER_KEY_REQUIRED" || chat.error === "CREDENTIALS" ? (
        <AccessOffer code={chat.error} onOpenSettings={chat.openAISettings} onDismiss={() => chat.setError(null)} />
      ) : chat.error === "UNKNOWN" ? (
        <ChatRequestNotice kind="unknown" pending={chat.checking} onAction={chat.checkCurrentState} />
      ) : chat.error === "PAYMENT_REQUIRED" ? (
        <ChatRequestNotice kind="access" onAction={chat.openAISettings} />
      ) : chat.error ? (
        <div role="alert" className="chat-error">
          <p tabIndex={0}>{failure(chat.error)}</p>
          <Button variant="ghost" onClick={chat.checkCurrentState}>
            {t("Проверить состояние")}
          </Button>
        </div>
      ) : null}
      {voice.offer && (
        <SpeechAccessOffer
          settings={voice.offer}
          onOpenSettings={() => chat.openAISettings("speech")}
          onDismiss={voice.dismissOffer}
        />
      )}
      <AIComposerSurface
        className={"has-[textarea:focus-visible]:-outline-offset-1 " + (voice.active ? "chat-speech-surface" : "")}
      >
        {dragging && (
          <div className={styles.drop} role="status">
            {t("Отпустите файлы, чтобы добавить к сообщению")}
          </div>
        )}
        {voice.active && <SpeechRecorder speech={voice.speech} expanded />}
        <form
          inert={voice.active || undefined}
          onSubmit={(event) => {
            event.preventDefault();
            if (!voice.active && !unavailable && !blocked && !tooLong) void chat.send();
          }}
          aria-label={t("Новое сообщение")}
        >
          <AIComposerBody>
            {hasFiles && <DraftDocuments chat={chat} add={add} />}
            <AIComposerTextarea
              ref={input}
              aria-label={t("Сообщение для ИИ")}
              placeholder={t("Спросите или поделитесь идеей…")}
              value={chat.draft}
              readOnly={chat.busy || chat.loading}
              maxLength={CHAT_MAX_MESSAGE_CHARS}
              onChange={(event) => chat.setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (
                  event.key === "Enter" &&
                  !event.shiftKey &&
                  !event.nativeEvent.isComposing &&
                  !stopping &&
                  window.matchMedia("(hover: hover) and (pointer: fine)").matches
                ) {
                  event.preventDefault();
                  if (!voice.active && !unavailable && !blocked && !tooLong) void chat.send();
                }
              }}
            />
            <div className="chat-composer-toolbar" data-extra-controls>
              <Button
                ref={add}
                type="button"
                data-add-document
                variant="ghost"
                size="icon"
                className="text-muted-foreground"
                disabled={locked}
                aria-label={t("Добавить файл")}
                onClick={() => void choose()}
              >
                <Paperclip aria-hidden />
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    className="chat-scope-trigger"
                    disabled={blocked || !!chat.active}
                    aria-label={t("Контекст") + " · " + label}
                  >
                    {all ? <Globe2 aria-hidden="true" /> : <Layers aria-hidden="true" />}
                    <span className="chat-scope-label" aria-hidden="true">
                      <span className="chat-scope-prefix">
                        {longLabel ? labelPoints.slice(0, -12).join("") : label}
                      </span>
                      {longLabel && <span className="chat-scope-suffix">{labelPoints.slice(-12).join("")}</span>}
                    </span>
                    <ChevronDown aria-hidden="true" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" className="w-72" aria-label={t("Пространство контекста")}>
                  {chat.spaces.map((space) => (
                    <DropdownMenuItem
                      key={space.id}
                      onSelect={() => void chat.contextChange(space.id)}
                      aria-label={space.name}
                    >
                      <Layers aria-hidden="true" />
                      <span className="min-w-0 flex-1 break-words">{space.name}</span>
                      {chat.scope === space.id && <Check aria-hidden="true" />}
                    </DropdownMenuItem>
                  ))}
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={() => void chat.contextChange("ALL_SPACES")}>
                    <Globe2 aria-hidden="true" />
                    <span className="flex-1">{t("Все пространства")}</span>
                    {all && <Check aria-hidden="true" />}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
              <div data-composer-extra>
                <ApprovalPolicySelect
                  value={chat.mode === "AUTO" ? "auto" : "ask"}
                  onChange={(next) => void chat.policyChange(next === "auto" ? "AUTO" : "ASK")}
                  disabled={blocked}
                />
              </div>
              {microphone ? (
                <AIComposerSubmit
                  type="button"
                  data-composer-submit
                  className="[&_svg]:size-4"
                  aria-label={t("Начать голосовой ввод")}
                  disabled={blocked}
                  onClick={voice.start}
                >
                  <Mic aria-hidden />
                </AIComposerSubmit>
              ) : (
                <AIComposerSubmit
                  stopping={stopping}
                  aria-label={stopping ? t("Остановить генерацию") : t("Отправить сообщение")}
                  data-composer-submit
                  className="[&_svg]:size-4"
                  variant={stopping ? "secondary" : "default"}
                  disabled={
                    chat.stopping ||
                    (!stopping && (unavailable || blocked || tooLong || (!hasFiles && !chat.draft.trim())))
                  }
                  onPointerDown={(event) => {
                    if (document.activeElement === input.current) event.preventDefault();
                  }}
                  onClick={stopping ? () => void chat.stop() : undefined}
                />
              )}
            </div>
          </AIComposerBody>
        </form>
      </AIComposerSurface>
      {!chat.loading && !all && !space ? (
        <p role="status" className="chat-context-notice">
          {t("Выбранное пространство больше недоступно. Выберите новый контекст в поле сообщения.")}
        </p>
      ) : (
        chat.contextNotice && (
          <p role="status" className="chat-context-notice">
            {t("История сохранена. Новый контекст применяется со следующего сообщения.")}
          </p>
        )
      )}
      {voice.speech.state.phase === "idle" && voice.speech.state.message && (
        <p role="status" className="chat-error">
          {t(voice.speech.state.message)}
        </p>
      )}
      {voice.notice && (
        <span className="sr-only" role="status">
          {voice.notice}
        </span>
      )}
      {tooLong && (
        <p role="alert" className="chat-error">
          {t("Сообщение длиннее 100 000 символов. Сократите текст перед отправкой.")}
        </p>
      )}
      <p className="chat-disclaimer">
        {hasFiles || chat.messages.some((row) => row.documents?.length)
          ? t(
              "После отправки провайдер может получить текст файлов и звук записей. Веб-поиск может использовать выбранные документы.",
            )
          : t("ИИ может ошибаться. Не отправляйте персональные данные.")}
      </p>
    </div>
  );
}
