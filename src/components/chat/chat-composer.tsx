import { ApprovalPolicySelect } from "./actions/approval-policy";
import { useLayoutEffect } from "react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Check, ChevronDown, Layers, Globe2, Mic } from "lucide-react";
import { AIComposerBody, AIComposerSubmit, AIComposerSurface, AIComposerTextarea } from "@/components/ai/composer";
import { AccessOffer } from "@/components/ai/access-offer";
import { SpeechRecorder } from "@/components/ai/speech/speech-recorder";
import { Button } from "@/components/ui/button";
import { editorText as t } from "@/i18n";
import { CHAT_MAX_MESSAGE_CHARS } from "@/lib/client/ai-chat";
import { useChatSpeech } from "./use-chat-speech";
import { failure, type ChatController } from "./use-chat-controller";

export function ChatComposer({ chat }: { chat: ChatController }) {
  const voice = useChatSpeech(chat);
  const { input } = voice;
  const microphone = !chat.busy && !chat.active && chat.draft.length === 0;
  const stopping = !!chat.active;
  const tooLong = chat.draft.length > CHAT_MAX_MESSAGE_CHARS;
  const all = chat.scope === "ALL_SPACES";
  const space = chat.spaces.find((s) => s.id === chat.scope);
  const label = all ? t("Все пространства") : (space?.name ?? t("Пространство недоступно"));
  const labelPoints = Array.from(label),
    longLabel = labelPoints.length > 24;
  const blocked = chat.loading || chat.busy || chat.mutationPending;
  const unavailable = !all && !space;
  useLayoutEffect(() => {
    if (!chat.loading) input.current?.focus({ preventScroll: true });
  }, [input, chat.loading]);
  return (
    <div className="chat-composer-column">
      {chat.error === "PROVIDER_REQUIRED" || chat.error === "PROVIDER_KEY_REQUIRED" ? (
        <AccessOffer code={chat.error} onOpenSettings={chat.openAISettings} onDismiss={() => chat.setError(null)} />
      ) : chat.error ? (
        <div role="alert" className="chat-error">
          <p>{failure(chat.error)}</p>
          <Button variant="ghost" onClick={chat.checkCurrentState}>
            {t("Проверить состояние")}
          </Button>
        </div>
      ) : null}
      <AIComposerSurface
        className={"has-[textarea:focus-visible]:-outline-offset-1 " + (voice.active ? "chat-speech-surface" : "")}
      >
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
            <AIComposerTextarea
              ref={input}
              aria-label={t("Сообщение для ИИ")}
              placeholder={t("Спросите или поделитесь идеей…")}
              value={chat.draft}
              readOnly={chat.busy || chat.loading}
              maxLength={CHAT_MAX_MESSAGE_CHARS}
              onChange={(event) => chat.setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && !stopping) {
                  event.preventDefault();
                  if (!voice.active && !unavailable && !blocked && !tooLong) void chat.send();
                }
              }}
            />
            <div className="chat-composer-toolbar" data-extra-controls>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    className="chat-scope-trigger"
                    disabled={blocked || stopping}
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
              <ApprovalPolicySelect
                value={chat.mode === "AUTO" ? "auto" : "ask"}
                onChange={(next) => void chat.policyChange(next === "auto" ? "AUTO" : "ASK")}
                disabled={blocked}
              />

              <Button
                type="button"
                variant={chat.web ? "secondary" : "ghost"}
                size="compact"
                className={chat.web ? "text-primary" : "text-muted-foreground"}
                aria-pressed={chat.web}
                data-web-search-enabled={chat.web}
                title={t("Находит информацию в интернете. Может увеличить стоимость ответа.")}
                disabled={blocked || stopping}
                onClick={() => void chat.toggleWeb()}
              >
                <Globe2 aria-hidden />
                <span className="sr-only">{t("Поиск в интернете")}</span>
              </Button>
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
                  disabled={!stopping && (unavailable || blocked || tooLong || !chat.draft.trim())}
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
        <p role="status" className="ui-meta">
          {t("Пространство недоступно")}
        </p>
      ) : (
        chat.contextNotice && (
          <p role="status" className="ui-meta">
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
      <p className="chat-disclaimer">{t("ИИ может ошибаться. Не отправляйте персональные данные.")}</p>
    </div>
  );
}
