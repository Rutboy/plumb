import type { Language } from "./model";
import { editorTranslations } from "./editor-translations";

const ru = {
  "Workspace": "Рабочее пространство", "Workspaces": "Рабочие пространства", "New workspace": "Новое пространство",
  "Rename workspace": "Переименовать пространство", "Journal": "Журнал", "Notes": "Заметки", "Tasks": "Задачи",
  "Boards": "Доски", "Calendar": "Календарь", "Meetings": "Встречи", "Settings": "Настройки",
  "Recent": "Недавнее", "Archive": "Архив", "Templates": "Шаблоны", "Trash": "Корзина", "Tags": "Теги",
  "Folders": "Папки", "New folder": "Новая папка", "New smart folder": "Новая умная папка",
  "Rename folder": "Переименовать папку", "Edit folder": "Изменить папку", "Delete folder": "Удалить папку",
  "Smart folder": "Умная папка", "Parent folder": "Родительская папка", "Root folder": "Корневая папка",
  "Search filter": "Фильтр поиска", "Filter by text or #tag": "Фильтр по тексту или #тегу",
  "No notes here": "Здесь пока нет заметок", "No matches": "Совпадений нет", "Search notes": "Поиск заметок",
  "Search": "Поиск", "New note": "Новая заметка", "Untitled": "Без названия", "Title": "Заголовок",
  "Open search": "Открыть поиск", "Close search": "Закрыть поиск", "Smart folders": "Умные папки",
  "Main navigation": "Основная навигация", "No meetings today": "На этот день встреч нет",
  "Open calendar": "Открыть календарь", "Create meeting": "Создать встречу",
  "Start writing…": "Начните писать…", "How are you today?": "Как дела сегодня?", "Today": "Сегодня",
  "Previous day": "Предыдущий день", "Next day": "Следующий день", "Choose date": "Выбрать дату",
  "Open note": "Открыть заметку", "Note actions": "Действия с заметкой", "Toggle sidebar": "Скрыть или показать панель",
  "Move note": "Переместить заметку", "Move to trash": "Переместить в корзину", "Restore": "Восстановить",
  "Delete permanently": "Удалить навсегда", "Delete this note and its versions?": "Удалить заметку и все её версии?",
  "New note from template": "Новая заметка из шаблона", "Version history": "История версий",
  "No earlier versions": "Предыдущих версий пока нет", "Restore this version": "Восстановить эту версию",
  "Markdown": "Markdown", "Rich text": "Визуальный редактор", "Attachments": "Вложения",
  "Attach files": "Прикрепить файлы", "Save file": "Сохранить файл", "Backlinks": "Обратные ссылки",
  "Broken link": "Заметка по этой ссылке не найдена", "No document selected": "Выберите или создайте заметку",
  "Saved": "Сохранено", "Saving…": "Сохранение…", "Retry save": "Повторить сохранение", "Could not save your changes": "Не удалось сохранить изменения",
  "Loading Plumb…": "Plumb загружается…", "Could not open Plumb": "Не удалось открыть Plumb", "Retry": "Повторить",
  "Save": "Сохранить", "Cancel": "Отмена", "Close": "Закрыть", "Name": "Название", "Edit": "Изменить", "Delete": "Удалить",
  "Notifications": "Уведомления",
  "General": "Основные", "Storage": "Хранилище",
  "Language": "Язык", "Theme": "Тема", "System": "Как в системе", "Light": "Светлая", "Dark": "Тёмная",
  "Backups": "Резервные копии", "Create backup": "Создать копию", "Restore backup": "Восстановить копию",
  "Select the Plumb backup folder. Restoring will replace the current library.": "Выберите папку резервной копии Plumb. Восстановление заменит текущую библиотеку.",
  "Backup created": "Копия создана", "Backup restored": "Копия восстановлена",
  "New board": "Новая доска", "Rename board": "Переименовать доску", "Delete board and its tasks?": "Удалить доску и все её задачи?",
  "New task": "Новая задача", "Edit task": "Изменить задачу", "Delete task?": "Удалить задачу?",
  "Note checklists": "Чек-листы в заметках", "No tasks yet": "Задач пока нет", "Status": "Статус",
  "All": "Все", "From notes": "Из заметок", "Show completed": "Показать завершённые", "Task filters": "Фильтры задач",
  "To do": "К выполнению", "In progress": "В работе", "Done": "Выполнено", "Canceled": "Отменено",
  "Due date": "Срок", "Repeat": "Повтор", "Never": "Не повторять", "Daily": "Каждый день",
  "Task dates": "Сроки задач", "All dates": "Все сроки", "Overdue": "Просроченные",
  "Upcoming": "Предстоящие", "No due date": "Без срока", "Tasks for this day": "Задачи на этот день",
  "Weekly": "Каждую неделю", "Monthly": "Каждый месяц",
  "New calendar": "Новый календарь", "Rename calendar": "Переименовать календарь", "Delete calendar and its events?": "Удалить календарь и все его события?",
  "All calendars": "Все календари", "New event": "Новое событие", "Edit event": "Изменить событие", "Delete event?": "Удалить событие?",
  "Import ICS": "Импортировать ICS", "No events scheduled": "Событий пока нет", "Previous month": "Предыдущий месяц",
  "Next month": "Следующий месяц", "All day": "Весь день", "Start": "Начало", "End": "Окончание",
  "Day": "День", "Week": "Неделя", "Month": "Месяц", "Calendar view": "Вид календаря",
  "Previous period": "Предыдущий период", "Next period": "Следующий период", "New event on this day": "Новое событие в этот день",
  "Location": "Место", "Description": "Описание", "Linked note": "Связанная заметка", "None": "Нет",
  "Import complete": "Импорт завершён", "Recurring events are included up to two years ahead.": "Повторяющиеся события добавлены на срок до двух лет вперёд.",
  "Could not read the calendar file": "Не удалось прочитать файл календаря", "Event title is required": "Укажите название события",
  "End must follow start": "Окончание должно быть после начала", "Could not complete the action": "Не удалось выполнить действие",
  "Invalid value": "Недопустимое значение", "Item is missing": "Элемент не найден", "The item has changed or already exists": "Элемент изменился или уже существует",
  "Move the items out of this folder first": "Сначала переместите содержимое папки", "Could not access local storage": "Не удалось открыть локальное хранилище",
  "Could not read or write the file": "Не удалось прочитать или записать файл", "The backup is incomplete or incompatible": "Копия неполная или несовместимая",
  "The calendar file is too large to import": "Файл календаря слишком большой для импорта",
  "Record": "Записать", "Stop recording": "Остановить запись", "Choose audio": "Выбрать аудио",
  "Replace audio": "Заменить аудио", "Could not record audio": "Не удалось записать аудио",
  "Could not load audio": "Не удалось открыть аудио", "Discard this recording?": "Удалить текущую запись?",
  "Audio recording": "Аудиозапись", "Remove audio block": "Удалить аудиоблок", "Recording…": "Идёт запись…",
  "Finish the attachment or recording first": "Сначала завершите добавление вложения или запись",
} as const;

export type Message = keyof typeof ru;
export type Translate = (key: Message) => string;
export const tFor = (language: Language): Translate => key => language === "ru" ? ru[key] : key;

let current: Language = "en";
export function setLanguage(language: Language) {
  current = language;
  document.documentElement.lang = language;
}

export const getLanguage = () => current;

export function editorText(key: string) {
  return current === "ru" ? key : editorTranslations[key] ?? key;
}

const errors: Record<string, Message> = {
  invalid: "Invalid value", missing: "Item is missing", conflict: "The item has changed or already exists",
  not_empty: "Move the items out of this folder first", database: "Could not access local storage",
  file: "Could not read or write the file", backup: "The backup is incomplete or incompatible",
  too_large: "The calendar file is too large to import",
  busy_media: "Finish the attachment or recording first", broken_link: "Broken link",
};

export function localizedError(error: unknown, t: Translate): string {
  return t(typeof error === "string" ? errors[error] ?? "Could not complete the action" : "Could not complete the action");
}
