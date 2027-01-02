import type { EditorAIProvider } from "@/lib/editor/kakdela-editor";
import { aiPlatform } from "@/platform";
import { editorText } from "@/i18n";
import type { SpeechSettings } from "@/lib/ai/types";
import { speechErrorCode, transcriptionMessage } from "./speech";

const errors: Record<string, string> = {
  MEDIA: "Не удалось прочитать аудиозапись. Проверьте формат и длительность.",
  STORAGE: "Не удалось сохранить изменения.",
  AUTH: "Проверьте API-ключ и доступ к модели у провайдера.",
  PAYMENT_REQUIRED: "Недостаточно средств у ИИ-провайдера.",
  RATE_LIMIT: "Слишком много запросов. Повторите позже.",
  MODEL_UNAVAILABLE: "Модель недоступна у провайдера.",
  CONTEXT_LIMIT: "Текст слишком длинный. Выделите меньший фрагмент.",
  OUTPUT_LIMIT: "Ответ превысил лимит. Выделите меньший фрагмент.",
  TIMEOUT: "Время ожидания истекло. Провайдер мог списать средства.",
  INVALID_REQUEST: "Провайдер не принял запрос.",
  INVALID_RESPONSE: "Не удалось получить полный ответ. Текст сохранён без изменений.",
  UNAVAILABLE: "Ошибка соединения. Провайдер мог списать средства.",
  CHANGED: "Подключение изменилось. Запустите действие ещё раз.",
  CANCELLED: "Запрос отменён.",
  CREDENTIALS: "Не удалось открыть хранилище ключей.",
  BUSY: "Дождитесь завершения текущего запроса.",
  PROTECTED: "Ответ меняет задачу, вложение или ссылку. Выделите только текст.",
  STALE: "Текст заметки изменился. Запусти ИИ ещё раз.",
};
export function aiMessage(error: unknown) {
  const code = error instanceof Error ? error.message : error;
  if (code === "PROVIDER_REQUIRED" || code === "PROVIDER_KEY_REQUIRED")
    return { code, message: "", settings: true } as const;
  if (code === "CREDENTIALS") return { code, message: editorText(errors.CREDENTIALS!), settings: true } as const;
  const known = typeof code === "string" && Object.hasOwn(errors, code) ? code : "INVALID_RESPONSE";
  return {
    code: undefined,
    message: editorText(errors[known]!),
    settings: ["AUTH", "PAYMENT_REQUIRED", "MODEL_UNAVAILABLE", "CREDENTIALS"].includes(known),
  };
}

export const streamEditorAIOperation: EditorAIProvider = async function* (context, signal) {
  signal.throwIfAborted();
  const id = await aiPlatform.prepare();
  if (signal.aborted) {
    await aiPlatform.cancel(id).catch(() => undefined);
    signal.throwIfAborted();
  }
  const queue: string[] = [];
  let wake: (() => void) | undefined;
  let done = false;
  let failure: unknown;
  const abort = () => {
    void aiPlatform.cancel(id).catch(() => undefined);
    wake?.();
  };
  signal.addEventListener("abort", abort, { once: true });
  try {
    void aiPlatform
      .editorText({ id, ...context }, (value) => {
        if (signal.aborted || done) return;
        if (value === null) done = true;
        else queue.push(value);
        wake?.();
      })
      .catch((error: unknown) => {
        failure = error ?? "INVALID_RESPONSE";
        done = true;
        wake?.();
      });
    while (!signal.aborted) {
      if (failure) throw failure;
      if (queue.length) yield queue.splice(0).join("");
      else if (done) return;
      else
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
    }
    signal.throwIfAborted();
  } finally {
    signal.removeEventListener("abort", abort);
    if (!done && !signal.aborted) abort();
  }
};

export async function transcribeEditorSpeech(
  audio: Blob,
  signal: AbortSignal,
  expected?: Pick<SpeechSettings, "provider" | "language">,
) {
  let id: string | undefined;
  const cancel = () => {
    if (id) void aiPlatform.cancel(id).catch(() => undefined);
  };
  try {
    signal.throwIfAborted();
    id = await aiPlatform.prepare();
    signal.addEventListener("abort", cancel, { once: true });
    if (signal.aborted) cancel();
    signal.throwIfAborted();
    const bytes = new Uint8Array(await audio.arrayBuffer());
    signal.throwIfAborted();
    return await (expected ? aiPlatform.speech(id, bytes, expected) : aiPlatform.speech(id, bytes));
  } catch (error) {
    cancel();
    signal.throwIfAborted();
    const message =
      transcriptionMessage(error, expected?.provider === "TINYASR") ||
      aiMessage(error).message ||
      editorText("Подключите провайдера транскрибации.");
    throw new Error(message, { cause: speechErrorCode(error) });
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}
