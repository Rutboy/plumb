/** Presets preserved from the original KakDela AI palette. */
import type { AIOperationKind } from "./types";

export interface ActionItem {
  id: string;
  label: string;
  prompt: string;
  streamingLabel: string;
  kind: AIOperationKind;
}

interface ActionSubmenu {
  id: string;
  label: string;
  title: string;
  placeholder: string;
  items: ActionItem[];
}

type RootAction = ActionItem | ActionSubmenu;

const action = (id: string, label: string, prompt: string, streamingLabel: string): ActionItem => ({
  id,
  label,
  prompt,
  streamingLabel,
  kind: "transformation",
});

export const actions: RootAction[] = [
  action("improve", "Улучшить текст", "Улучши текст, сохраняя исходный смысл.", "Улучшаю текст"),
  action(
    "grammar",
    "Исправить грамматику и орфографию",
    "Исправь грамматические и орфографические ошибки, не меняя смысл.",
    "Исправляю ошибки",
  ),
  action("shorter", "Сделать короче", "Сократи текст, сохранив ключевую информацию.", "Сокращаю"),
  action("longer", "Сделать подробнее", "Сделай текст подробнее, сохраняя исходные факты и смысл.", "Дополняю"),
  {
    id: "tone",
    label: "Изменить тон…",
    title: "Изменить тон",
    placeholder: "Найти тон…",
    items: [
      ["professional", "Профессиональный", "professional"],
      ["casual", "Непринуждённый", "casual"],
      ["confident", "Уверенный", "confident"],
      ["friendly", "Дружелюбный", "friendly"],
      ["direct", "Прямой", "direct"],
      ["formal", "Формальный", "formal"],
    ].map(([id, label, tone]) => action(id!, label!, `Перепиши текст в тоне: ${tone}.`, "Меняю тон")),
  },
  {
    id: "translate",
    label: "Перевести…",
    title: "Перевести",
    placeholder: "Найти язык…",
    items: [
      ["english", "Английский", "English"],
      ["chinese", "Китайский (упрощённый)", "Chinese (Simplified)"],
      ["japanese", "Японский", "Japanese"],
      ["korean", "Корейский", "Korean"],
      ["spanish", "Испанский", "Spanish"],
      ["french", "Французский", "French"],
      ["german", "Немецкий", "German"],
    ].map(([id, label, language]) => action(id!, label!, `Переведи текст на ${language}.`, `Перевожу: ${label}`)),
  },
];

export const generationActions: ActionItem[] = [
  {
    id: "continue",
    label: "Продолжить мысль",
    prompt: "Продолжи мысль в текущей позиции, учитывая контекст заметки.",
    streamingLabel: "Продолжаю мысль",
    kind: "continuation",
  },
];

export function isSubmenu(value: RootAction): value is ActionSubmenu {
  return "items" in value;
}
