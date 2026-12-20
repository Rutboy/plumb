export const JOURNAL_MOBILE_MAX_WIDTH = 900;

export type ExperienceMode = "mobile" | "desktop";

export function resolveJournalExperience(viewportWidth: number): ExperienceMode {
  return viewportWidth <= JOURNAL_MOBILE_MAX_WIDTH ? "mobile" : "desktop";
}
