export const JOURNAL_THEME_PREFERENCES = ["system", "light", "dark"] as const;

export type JournalThemePreference = (typeof JOURNAL_THEME_PREFERENCES)[number];
export type ResolvedJournalTheme = Exclude<JournalThemePreference, "system">;

export function applyJournalTheme(theme: ResolvedJournalTheme) {
  document.documentElement.dataset.journalTheme = theme;
  document.documentElement.classList.toggle("dark", theme === "dark");
}

export function parseJournalThemePreference(value: unknown): JournalThemePreference {
  return JOURNAL_THEME_PREFERENCES.includes(value as JournalThemePreference)
    ? (value as JournalThemePreference)
    : "system";
}
