const autoDateLinksKey = "plumb:auto-date-links";
let autoDateLinks: boolean | undefined;

export function readAutoDateLinksPreference(): boolean {
  if (autoDateLinks !== undefined) return autoDateLinks;
  try {
    autoDateLinks = window.localStorage.getItem(autoDateLinksKey) !== "off";
    return autoDateLinks;
  } catch {
    return true;
  }
}

export function writeAutoDateLinksPreference(enabled: boolean): void {
  autoDateLinks = enabled;
  try {
    window.localStorage.setItem(autoDateLinksKey, enabled ? "on" : "off");
  } catch {
    // Keep the change available for the current editor session.
  }
}
