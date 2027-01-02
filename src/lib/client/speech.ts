import type { SpeechProvider } from "@/lib/ai/types";
import { aiPlatform } from "@/platform";
import { editorText as t, getLanguage } from "@/i18n";

export const speechSettingsChanged = "speech-settings-changed";

export function speechErrorCode(error: unknown) {
  return typeof error === "string" ? error : error instanceof Error ? error.message : "";
}

export function speechModelSize(bytes: number) {
  return (bytes / 1e6).toLocaleString(getLanguage(), { maximumFractionDigits: 1 }) + " " + t("МБ");
}

export function speechProviderName(provider: SpeechProvider | null) {
  return provider === "TINYASR"
    ? t("Локальная модель — TinyASR")
    : provider === "OPENAI"
      ? "OpenAI"
      : provider === "OPENROUTER"
        ? "OpenRouter"
        : t("Не выбрано");
}

export function speechModelError(error: unknown) {
  switch (speechErrorCode(error)) {
    case "OFFLINE":
      return t("Подключитесь к интернету для загрузки TinyASR. После установки она работает офлайн.");
    case "INTERRUPTED":
      return t("Установка прервана. Попробуйте снова.");
    case "CORRUPT":
      return t("Файлы модели повреждены. Переустановите TinyASR для распознавания.");
    case "STORAGE":
      return t("Не удалось установить модель. Проверьте свободное место и повторите.");
    case "BUSY":
      return t("Дождитесь окончания распознавания или отмените задачу.");
    default:
      return t("Не удалось скачать модель. Проверьте подключение и повторите.");
  }
}

export function transcriptionMessage(error: unknown, local: boolean) {
  switch (speechErrorCode(error)) {
    case "NO_AUDIO":
      return t("В видео нет аудиодорожки.");
    case "NO_SPEECH":
      return t("Речь не обнаружена.");
    case "LANGUAGE_UNCERTAIN":
      return t("Не удалось определить язык. Выберите язык распознавания и повторите.");
    case "CHANGED":
      return t("Настройки транскрибации изменились. Проверьте провайдера и повторите.");
    case "MODEL_UNAVAILABLE":
      if (local) return t("TinyASR недоступна. Проверьте состояние модели в настройках.");
      break;
    case "TIMEOUT":
    case "UNAVAILABLE":
    case "INVALID_RESPONSE":
      if (local) return t("Не удалось расшифровать запись. Попробуйте ещё раз.");
      break;
  }
  return undefined;
}

export function speechAccessError(error: unknown) {
  return ["PROVIDER_REQUIRED", "PROVIDER_KEY_REQUIRED", "MODEL_UNAVAILABLE", "CREDENTIALS", "AUTH"].includes(
    speechErrorCode(error),
  );
}

export async function activateTinyASR() {
  const settings = await aiPlatform.speechSettings();
  if (settings.model.status === "downloading" || settings.model.status === "preparing") return;
  if (settings.model.status === "installed")
    await aiPlatform.speechConfigure({ action: "select", provider: "TINYASR" });
  else await aiPlatform.speechModel("install");
  window.dispatchEvent(new Event(speechSettingsChanged));
}
