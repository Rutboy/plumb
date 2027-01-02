import { editorText } from "@/i18n";

import { SpeechRecorder } from "@/components/ai/speech/speech-recorder";
import { SpeechAccessOffer } from "@/components/ai/access-offer";
import { useDictationProvider } from "@/components/ai/speech/use-dictation-provider";
import { useSpeechRecorder, type SpeechTranscriber } from "@/components/ai/speech/use-speech-recorder";
import { Mic, ArrowLeft, Check, ChevronDown, ChevronRight, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { AIComposerBody, AIComposerSubmit, AIComposerTextarea } from "@/components/ai/composer";
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Input } from "@/components/ui/input";
import { actions, generationActions, isSubmenu, type ActionItem } from "./actions";
import type { AIOperationKind, AIOperationRange } from "./types";
import { AI_MAX_INSTRUCTION_CHARS } from "@/lib/ai/types";

interface Props {
  scope: AIOperationRange["type"];
  scopeId: string;
  kind: AIOperationKind;
  onKindChange(kind: AIOperationKind): void;
  isEditorTarget(target: EventTarget | null): boolean;
  onClose(): void;
  onConfirm(instruction: string, label: string | undefined, kind: AIOperationKind): void;
  transcribe?: SpeechTranscriber;
  openSpeechSettings?: () => void;
  initialPrompt?: string;
}

export function ComposerPanel({
  scope,
  scopeId,
  kind,
  onKindChange,
  isEditorTarget,
  onClose,
  onConfirm,
  transcribe,
  openSpeechSettings,
  initialPrompt = "",
}: Props) {
  const [prompt, setPrompt] = useState(initialPrompt);
  const [menu, setMenu] = useState<"mode" | "actions" | null>(null);
  const [submenu, setSubmenu] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const textarea = useRef<HTMLTextAreaElement>(null);
  const composer = useRef<HTMLDivElement>(null);
  const menuContent = useRef<HTMLDivElement>(null);
  const submit = (value = prompt) => {
    if (value.trim() && value.trim().length <= AI_MAX_INSTRUCTION_CHARS)
      onConfirm(value.trim(), editorText("Выполняю инструкцию"), kind);
  };
  const provider = useDictationProvider(transcribe, Boolean(openSpeechSettings));
  const speech = useSpeechRecorder(
    provider.transcribe,
    (text, destination) => {
      setPrompt(text);
      if (destination === "send") submit(text);
    },
    { prepare: provider.prepare },
  );
  const recordingMode = speech.state.phase !== "idle";
  const showCommands = !recordingMode && prompt.trim().length === 0;
  const tooLong = prompt.trim().length > AI_MAX_INSTRUCTION_CHARS;
  const lastPhase = useRef(speech.state.phase);
  useEffect(() => {
    if (speech.state.phase === "idle" && lastPhase.current !== "idle") textarea.current?.focus({ preventScroll: true });
    lastPhase.current = speech.state.phase;
  }, [speech.state.phase]);

  // Changing a menu page must not leave focus on a removed button. Button focus
  // also avoids summoning the software keyboard just to choose a preset.
  useEffect(() => {
    if (menu === "actions")
      menuContent.current?.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true });
  }, [submenu, menu]);

  const resetMenu = () => {
    setMenu(null);
    setSubmenu(null);
    setQuery("");
  };
  const run = (item: ActionItem) =>
    onConfirm(
      item.prompt,
      item.streamingLabel.startsWith("Перевожу:")
        ? [editorText("Перевожу"), editorText(item.label)].join(": ")
        : editorText(item.streamingLabel),
      item.kind,
    );
  const scopeLabel =
    scope === "selection"
      ? editorText("Выделенный текст")
      : kind === "continuation"
        ? editorText("Вставка в текущую позицию")
        : editorText("Вся заметка");
  const modeLabel = kind === "continuation" ? editorText("Написать здесь") : editorText("Изменить заметку");
  const activeSubmenu = actions.find((item) => item.id === submenu && isSubmenu(item));
  const options =
    activeSubmenu && isSubmenu(activeSubmenu)
      ? activeSubmenu.items.filter((option) =>
          editorText(option.label).toLocaleLowerCase().includes(query.toLocaleLowerCase()),
        )
      : [];
  const popoverProps = {
    "data-ai-scope-id": scopeId,
    side: "top" as const,
    align: "start" as const,
    collisionPadding: 12,
    onInteractOutside: (event: { target: EventTarget | null; preventDefault(): void }) => {
      if (isEditorTarget(event.target)) event.preventDefault();
    },
    onOpenAutoFocus: (event: Event) => {
      event.preventDefault();
      (event.target as HTMLElement).querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true });
    },
  };

  return (
    <AIComposerBody
      ref={composer}
      className="kakdela-ai-composer"
      data-speech-phase={speech.state.phase}
      onKeyDown={(event) => {
        if (event.key === "Escape" && recordingMode) {
          event.preventDefault();
          event.stopPropagation();
          speech.cancel();
        }
      }}
    >
      <div className="kakdela-ai-context">
        <span id={scopeId} className="sr-only" aria-live="polite">
          {scopeLabel}
        </span>
        {scope === "selection" ? (
          <span className="kakdela-ai-scope-label">{editorText("Выделенный текст")}</span>
        ) : (
          <Popover
            open={menu === "mode"}
            onOpenChange={(open) => {
              resetMenu();
              if (open) setMenu("mode");
            }}
          >
            <PopoverTrigger asChild>
              <Button
                variant="ghost"
                className="kakdela-ai-mode"
                disabled={recordingMode}
                aria-label={`${editorText("Режим ИИ")}: ${modeLabel}`}
              >
                <span className="kakdela-ai-scope-label">
                  {kind === "continuation" ? editorText("Написать здесь") : editorText("Вся заметка")}
                </span>
                <ChevronDown aria-hidden="true" />
              </Button>
            </PopoverTrigger>
            <PopoverContent
              {...popoverProps}
              className="kakdela-ai-submenu kakdela-ai-mode-menu ym-hide-content"
              onCloseAutoFocus={(event) => {
                event.preventDefault();
                textarea.current?.focus({ preventScroll: true });
              }}
            >
              <div className="kakdela-ai-submenu-options" role="group" aria-label={editorText("Режим ИИ")}>
                {(["transformation", "continuation"] as const).map((mode) => (
                  <Button
                    key={mode}
                    variant="ghost"
                    aria-pressed={kind === mode}
                    onClick={() => {
                      resetMenu();
                      onKindChange(mode);
                    }}
                  >
                    <span>
                      <span>
                        {mode === "continuation" ? editorText("Написать здесь") : editorText("Изменить заметку")}
                      </span>
                      <small>
                        {mode === "continuation"
                          ? editorText("Вставка в текущую позицию")
                          : editorText("Изменение всей заметки")}
                      </small>
                    </span>
                    {kind === mode && <Check aria-hidden="true" />}
                  </Button>
                ))}
              </div>
            </PopoverContent>
          </Popover>
        )}
        <Button
          className="kakdela-ai-close"
          variant="ghost"
          size="icon"
          aria-label={editorText("Закрыть ИИ")}
          title={editorText("Закрыть ИИ · Esc")}
          onClick={onClose}
        >
          <X aria-hidden="true" />
        </Button>
      </div>
      {provider.offer && openSpeechSettings && (
        <SpeechAccessOffer settings={provider.offer} onOpenSettings={openSpeechSettings} onDismiss={provider.dismiss} />
      )}
      {recordingMode ? (
        <SpeechRecorder speech={speech} />
      ) : (
        <form
          className="kakdela-ai-prompt"
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <AIComposerTextarea
            ref={textarea}
            className="kakdela-ai-prompt-input"
            value={prompt}
            aria-label={editorText("Инструкция для ИИ")}
            aria-describedby={`${scopeId} ${scopeId}-status`}
            aria-invalid={tooLong || undefined}
            placeholder={
              kind === "continuation"
                ? editorText("Что написать здесь?")
                : scope === "selection"
                  ? editorText("Что сделать с текстом?")
                  : editorText("Что сделать с заметкой?")
            }
            onChange={(event) => {
              setPrompt(event.target.value);
              if (event.target.value.length > 0) resetMenu();
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) {
                event.preventDefault();
                submit();
              }
            }}
          />
          {prompt.trim() ? (
            <AIComposerSubmit
              className="kakdela-ai-submit"
              aria-label={editorText("Отправить инструкцию")}
              title={editorText("Отправить инструкцию · Enter")}
              disabled={tooLong}
            />
          ) : transcribe ? (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="kakdela-ai-mic"
              aria-label={editorText("Начать голосовой ввод")}
              title={editorText("Начать голосовой ввод")}
              onClick={() => {
                setPrompt("");
                resetMenu();
                void speech.start();
              }}
            >
              <Mic aria-hidden />
            </Button>
          ) : null}
        </form>
      )}
      {showCommands && (
        <div className="kakdela-ai-commands" role="group" aria-label={editorText("Действия ИИ")}>
          {(kind === "continuation" ? generationActions : actions.slice(0, 2)).map(
            (item) =>
              !isSubmenu(item) && (
                <Button
                  key={item.id}
                  variant="ghost"
                  className="kakdela-ai-command"
                  aria-label={editorText(item.label)}
                  onClick={() => run(item)}
                >
                  {item.id === "grammar" ? editorText("Исправить ошибки") : editorText(item.label)}
                </Button>
              ),
          )}
          {kind === "transformation" && (
            <Popover
              open={menu === "actions"}
              onOpenChange={(open) => {
                resetMenu();
                if (open) setMenu("actions");
              }}
            >
              <PopoverAnchor virtualRef={composer} />
              <PopoverTrigger asChild>
                <Button variant="ghost" className="kakdela-ai-command" aria-label={editorText("Ещё действия ИИ")}>
                  {editorText("Ещё")}
                  <ChevronDown aria-hidden="true" />
                </Button>
              </PopoverTrigger>
              <PopoverContent
                {...popoverProps}
                align="end"
                ref={menuContent}
                className="kakdela-ai-submenu ym-hide-content"
              >
                {activeSubmenu && isSubmenu(activeSubmenu) ? (
                  <>
                    <Button
                      variant="ghost"
                      className="kakdela-ai-submenu-back"
                      aria-label={editorText("Назад к действиям ИИ")}
                      onClick={() => {
                        setSubmenu(null);
                        setQuery("");
                      }}
                    >
                      <ArrowLeft aria-hidden="true" />
                      {editorText(activeSubmenu.title)}
                    </Button>
                    <Input
                      value={query}
                      placeholder={editorText(activeSubmenu.placeholder)}
                      aria-label={editorText(activeSubmenu.placeholder)}
                      onChange={(event) => setQuery(event.target.value)}
                    />
                    <div className="kakdela-ai-submenu-options">
                      {options.map((option) => (
                        <Button key={option.id} variant="ghost" onClick={() => run(option)}>
                          {editorText(option.label)}
                        </Button>
                      ))}
                      {options.length === 0 && (
                        <p className="kakdela-ai-submenu-empty" role="status">
                          {editorText("Ничего не найдено")}
                        </p>
                      )}
                    </div>
                  </>
                ) : (
                  <div className="kakdela-ai-submenu-options">
                    {actions.slice(2).map((item) => (
                      <Button
                        key={item.id}
                        variant="ghost"
                        aria-label={editorText(item.label)}
                        onClick={() => {
                          if (isSubmenu(item)) {
                            setSubmenu(item.id);
                            setQuery("");
                          } else run(item);
                        }}
                      >
                        {editorText(item.label).replace("…", "")}
                        {isSubmenu(item) && <ChevronRight aria-hidden="true" />}
                      </Button>
                    ))}
                  </div>
                )}
              </PopoverContent>
            </Popover>
          )}
        </div>
      )}
      <div
        id={`${scopeId}-status`}
        className={recordingMode ? "sr-only" : "kakdela-ai-status"}
        role="status"
        aria-live="polite"
        aria-atomic="true"
      >
        {tooLong
          ? editorText("Сократите инструкцию до 32 000 символов.")
          : editorText(
              speech.state.phase === "recording"
                ? "Запись началась"
                : speech.state.phase === "permission"
                  ? "Ожидаем разрешение на микрофон"
                  : speech.state.phase === "transcribing"
                    ? "Расшифровываем…"
                    : (speech.state.message ?? ""),
            )}
      </div>
    </AIComposerBody>
  );
}
