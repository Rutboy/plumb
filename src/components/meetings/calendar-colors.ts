import { editorText } from "@/i18n";
export const calendarColors = [
  {
    id: "blue",
    get name() {
      return editorText("Синий");
    },
    value: "var(--brand)",
  },
  {
    id: "green",
    get name() {
      return editorText("Зелёный");
    },
    value: "var(--success)",
  },
  ...(
    [
      ["red", "Красный"],
      ["orange", "Оранжевый"],
      ["amber", "Янтарный"],
      ["teal", "Бирюзовый"],
      ["cyan", "Голубой"],
      ["indigo", "Индиго"],
      ["violet", "Фиолетовый"],
      ["pink", "Розовый"],
      ["brown", "Коричневый"],
    ] as const
  ).map(([id, name]) => ({
    id,
    get name() {
      return editorText(name);
    },
    value: `var(--calendar-${id})`,
  })),
  {
    id: "neutral",
    get name() {
      return editorText("Графитовый");
    },
    value: "var(--text-secondary)",
  },
];
export const calendarColor = (id: string) => calendarColors.find((c) => c.id === id)?.value ?? "var(--brand)";
