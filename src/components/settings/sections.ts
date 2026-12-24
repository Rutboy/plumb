import { editorText } from "@/i18n";
export const SETTINGS_SECTIONS = [
  {
    id: "general",
    get title() {
      return editorText("Основные");
    },
  },
  {
    id: "calendar",
    get title() {
      return editorText("Встречи");
    },
  },
  {
    id: "ai",
    get title() {
      return editorText("ИИ");
    },
  },
  {
    id: "storage",
    get title() {
      return editorText("Хранилище");
    },
  },
] as const;
export type SettingsSectionId = (typeof SETTINGS_SECTIONS)[number]["id"];
export const getSettingsSections = () => SETTINGS_SECTIONS;
