import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { editorText as t } from "@/i18n";
import {
  aiProviderIds,
  type AIProviderId,
  type SpeechChange,
  type SpeechLanguage,
  type SpeechProvider,
  type SpeechSettings,
} from "@/lib/ai/types";
import { speechModelError, speechModelSize, speechProviderName, speechSettingsChanged } from "@/lib/client/speech";
import { aiPlatform } from "@/platform";
import { AIKeyForm } from "./ai-key-form";

const installedBytes = 44_904_906;
const installing = (status?: SpeechSettings["model"]["status"]) => status === "downloading" || status === "preparing";

export function SpeechSection({ focus, textProvider }: { focus?: boolean; textProvider?: AIProviderId | null }) {
  const [settings, setSettings] = useState<SpeechSettings>();
  const [preview, setPreview] = useState(false);
  const [pending, setPending] = useState<SpeechChange["action"] | "install" | "cancel" | "remove">();
  const [cancelRequested, setCancelRequested] = useState(false);
  const [failure, setFailure] = useState("");
  const [keyError, setKeyError] = useState(false);
  const [saved, setSaved] = useState(false);
  const [revision, refresh] = useState(0);
  const running = useRef(false);
  const label = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (focus && label.current) {
      label.current.focus({ preventScroll: true });
      label.current.scrollIntoView({ block: "nearest" });
    }
  }, [focus]);

  useEffect(() => {
    const changed = () => refresh((r) => r + 1);
    window.addEventListener(speechSettingsChanged, changed);
    return () => window.removeEventListener(speechSettingsChanged, changed);
  }, []);

  useEffect(() => {
    if (pending) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      try {
        const value = await aiPlatform.speechSettings();
        if (!live || running.current) return;
        setSettings(value);
        if (!installing(value.model.status)) setCancelRequested(false);
        if (value.model.status === "installed") setPreview(false);
        if (installing(value.model.status)) timer = setTimeout(read, 500);
        else if (value.model.inUse) timer = setTimeout(read, 1200);
      } catch {
        if (live) setFailure(t("Не удалось загрузить настройки транскрибации."));
      }
    }
    void read();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [revision, pending]);

  async function update(change: SpeechChange | "install" | "cancel" | "remove") {
    if (running.current) return false;
    const action = typeof change === "string" ? change : change.action;
    running.current = true;
    setPending(action);
    if (action === "cancel") setCancelRequested(true);
    setFailure("");
    setKeyError(false);
    setSaved(false);
    try {
      const after = await (typeof change === "string"
        ? aiPlatform.speechModel(change)
        : aiPlatform.speechConfigure(change));
      setSettings(after);
      setSaved(action === "save");
      if (action === "save" || action === "delete") window.dispatchEvent(new Event(speechSettingsChanged));
      return true;
    } catch (error) {
      if (action === "cancel") setCancelRequested(false);
      if (action === "save") setKeyError(true);
      else if (typeof change === "string") setFailure(speechModelError(error));
      else setFailure(t("Не удалось сохранить настройки транскрибации. Попробуйте ещё раз."));
      return false;
    } finally {
      running.current = false;
      setPending(undefined);
    }
  }

  const model = settings?.model;
  const provider = preview ? "TINYASR" : (settings?.provider ?? null);
  const cloud = provider === "OPENAI" || provider === "OPENROUTER" ? provider : null;
  const transferring = installing(model?.status);
  const ready = model?.status === "installed";
  const failed = model?.status === "error";
  const showModel = provider === "TINYASR" || transferring || ready || failed;
  const size = speechModelSize(model?.totalBytes ?? 39_215_808);
  const progress = model && Math.max(0, Math.min(model.downloadedBytes, model.totalBytes));

  return (
    <section aria-labelledby="speech-settings-title" className="grid min-w-0 gap-4 border-t pt-6">
      <h3 ref={label} tabIndex={-1} className="ui-section-title" id="speech-settings-title">
        {t("Транскрибация")}
      </h3>
      {!settings && !failure && <p role="status">{t("Загрузка…")}</p>}
      {failure && (
        <div className="grid gap-2">
          <p role="alert" className="text-sm text-destructive">
            {failure}
          </p>
          {!settings && (
            <Button
              variant="outline"
              onClick={() => {
                setFailure("");
                refresh((r) => r + 1);
              }}
            >
              {t("Повторить")}
            </Button>
          )}
        </div>
      )}
      {settings && (
        <div className="grid gap-2">
          <Label htmlFor="speech-provider">{t("Провайдер транскрибации")}</Label>
          <Select
            value={provider ?? "NONE"}
            disabled={!!pending}
            onValueChange={(value) => {
              setFailure("");
              setKeyError(false);
              setSaved(false);
              if (value === "TINYASR" && !ready) setPreview(true);
              else {
                setPreview(false);
                void update({ action: "select", provider: value === "NONE" ? null : (value as SpeechProvider) });
              }
            }}
          >
            <SelectTrigger id="speech-provider" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="NONE">{speechProviderName(null)}</SelectItem>
              <SelectItem value="TINYASR">{speechProviderName("TINYASR")}</SelectItem>
              {aiProviderIds.map((id) => (
                <SelectItem key={id} value={id}>
                  {speechProviderName(id)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}
      {cloud && settings && (
        <div className="grid gap-3">
          <p className="text-sm text-muted-foreground">
            {t("При транскрибации аудио отправляется выбранному провайдеру. Действуют его тарифы.")}
          </p>
          {settings.vaultError ? (
            <div className="grid gap-2">
              <p role="alert" className="text-sm text-destructive">
                {t("Не удалось открыть хранилище ключей.")}
              </p>
              <Button variant="outline" onClick={() => refresh((r) => r + 1)}>
                {t("Повторить")}
              </Button>
            </div>
          ) : (
            <AIKeyForm
              key={cloud}
              id="speech-api-key"
              label={t("API-ключ") + " " + speechProviderName(cloud)}
              hasKey={settings.hasKey}
              pending={!!pending}
              error={keyError}
              saved={saved}
              shared={textProvider === cloud}
              onSave={(key) => update({ action: "save", provider: cloud, key })}
              onDelete={() => void update({ action: "delete", provider: cloud })}
            />
          )}
          {saved && (
            <p role="status" className="text-sm text-muted-foreground">
              {t("Ключ сохранён. Его действительность не проверялась.")}
            </p>
          )}
        </div>
      )}
      {showModel && model && (
        <div className="grid min-w-0 gap-2">
          <p className="font-medium">{t(ready ? "TinyASR установлена" : "TinyASR")}</p>
          <p className="ui-meta text-muted-foreground">
            {t("Английский, русский, украинский")} ·{" "}
            {ready ? speechModelSize(installedBytes) + " " + t("на устройстве") : size + " " + t("для загрузки")}
          </p>
          <p className="text-sm text-muted-foreground">
            {t(
              ready && provider !== "TINYASR"
                ? "Выберите TinyASR для обработки аудио на этом устройстве без интернета."
                : "После установки аудио обрабатывается на этом устройстве без интернета.",
            )}
          </p>
          {transferring ? (
            <>
              <p role="status" className="flex flex-wrap items-center gap-2 text-sm">
                <Spinner aria-hidden />
                {t(
                  cancelRequested
                    ? "Отменяем установку…"
                    : model.status === "downloading"
                      ? "Загрузка модели…"
                      : "Подготовка модели…",
                )}
              </p>
              {model.status === "downloading" && (
                <div className="grid gap-1">
                  <progress
                    value={progress}
                    max={model.totalBytes}
                    className="w-full accent-primary"
                    aria-label={t("Загрузка модели")}
                  />
                  <p className="ui-meta text-muted-foreground">
                    {speechModelSize(progress ?? 0)} / {size}
                  </p>
                </div>
              )}
              {model.status === "preparing" && (
                <p className="text-sm text-muted-foreground">{t("Проверяем файлы и совместимость модели.")}</p>
              )}
              <Button
                className="justify-self-start"
                variant="outline"
                disabled={!!pending || cancelRequested}
                onClick={() => void update("cancel")}
              >
                {t("Отменить установку")}
              </Button>
            </>
          ) : ready && provider === "TINYASR" ? (
            <div className="grid gap-2">
              <Label htmlFor="speech-language">{t("Язык распознавания")}</Label>
              <Select
                value={settings?.language ?? "auto"}
                disabled={!!pending}
                onValueChange={(language) => void update({ action: "language", language: language as SpeechLanguage })}
              >
                <SelectTrigger id="speech-language" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper" side="top">
                  <SelectItem value="auto">{t("Автоматически")}</SelectItem>
                  <SelectItem value="ru">
                    <span lang="ru">Русский</span>
                  </SelectItem>
                  <SelectItem value="en">
                    <span lang="en">English</span>
                  </SelectItem>
                  <SelectItem value="uk">
                    <span lang="uk">Українська</span>
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>
          ) : null}
          {failed && (
            <p role="alert" className="text-sm text-destructive">
              {speechModelError(model.error)}
            </p>
          )}
          {ready && model.error === "STORAGE" && (
            <p role="alert" className="text-sm text-destructive">
              {t("Модель установлена. Выберите TinyASR, чтобы подключить её.")}
            </p>
          )}
          {!transferring && !ready && !failed && (
            <p role="status" className="text-sm">
              {t("Не установлена")}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            {!transferring && !ready && (
              <Button
                disabled={!!pending}
                onClick={() => {
                  setPreview(true);
                  void update("install");
                }}
              >
                {t(failed ? "Переустановить" : "Установить локальную модель")}
              </Button>
            )}
            {(ready || model.error === "CORRUPT") && (
              <AlertDialog>
                <AlertDialogTrigger asChild>
                  <Button
                    variant="ghost"
                    className="text-destructive-action-foreground"
                    disabled={!!pending || model.inUse}
                  >
                    {t(model.error === "CORRUPT" ? "Удалить файлы" : "Удалить модель")}
                  </Button>
                </AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>{t("Удалить модель TinyASR?")}</AlertDialogTitle>
                    <AlertDialogDescription>
                      {t(
                        "Сохранённые расшифровки останутся доступны. Для нового распознавания модель можно загрузить снова.",
                      )}
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>{t("Отмена")}</AlertDialogCancel>
                    <AlertDialogAction
                      variant="destructive"
                      onClick={() => {
                        setPreview(true);
                        void update("remove");
                      }}
                    >
                      {t("Удалить модель")}
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            )}
          </div>
          {model.inUse && (
            <p className="text-sm text-muted-foreground">
              {t("Дождитесь окончания распознавания или отмените задачу.")}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
