import { Monitor, Moon, Sun } from "lucide-react";
import { useState } from "react";
import { Control, Modal } from "./components";
import type { Translate } from "./i18n";
import { readAutoDateLinksPreference, writeAutoDateLinksPreference } from "./lib/editor/editor-preferences";
import type { Settings } from "./model";

const themes = [
  ["system", "System", Monitor],
  ["light", "Light", Sun],
  ["dark", "Dark", Moon],
] as const;

export function SettingsDialog({
  settings,
  t,
  onChange,
  onBackup,
  onRestore,
  onClose,
}: {
  settings: Settings;
  t: Translate;
  onChange(patch: Partial<Settings>): void;
  onBackup(): void;
  onRestore(): void;
  onClose(): void;
}) {
  const [section, setSection] = useState<"General" | "Storage">("General");
  const [autoDateLinks, setAutoDateLinks] = useState(readAutoDateLinksPreference);
  return (
    <Modal title={t("Settings")} t={t} close={onClose} className="plumb-settings-dialog">
      <div className="plumb-settings-body">
        <nav aria-label={t("Settings")} className="plumb-settings-nav">
          {(["General", "Storage"] as const).map((item) => (
            <Control key={item} label={t(item)} aria-current={section === item} onClick={() => setSection(item)} />
          ))}
        </nav>
        <section className="plumb-settings-content">
          <h3>{t(section)}</h3>
          {section === "General" ? (
            <>
              <div className="plumb-settings-setting">
                <p>{t("Theme")}</p>
                <div className="plumb-theme-options" role="group" aria-label={t("Theme")}>
                  {themes.map(([value, label, icon]) => (
                    <Control
                      key={value}
                      icon={icon}
                      label={t(label)}
                      aria-pressed={settings.theme === value}
                      onClick={() => onChange({ theme: value })}
                    />
                  ))}
                </div>
              </div>
              <label className="plumb-settings-language">
                {t("Language")}
                <select
                  className="field"
                  aria-label={t("Language")}
                  value={settings.language}
                  onChange={(event) => onChange({ language: event.target.value as Settings["language"] })}
                >
                  <option value="en">English</option>
                  <option value="ru">Русский</option>
                </select>
              </label>
              <label className="plumb-settings-language">
                {t("Automatically recognize dates")}
                <input
                  type="checkbox"
                  role="switch"
                  checked={autoDateLinks}
                  onChange={(event) => {
                    const enabled = event.target.checked;
                    setAutoDateLinks(enabled);
                    writeAutoDateLinksPreference(enabled);
                  }}
                />
              </label>
            </>
          ) : (
            <div className="plumb-settings-setting">
              <p>{t("Backups")}</p>
              <div className="toolbar">
                <Control tone="outline" label={t("Create backup")} onClick={onBackup} />
                <Control tone="outline" label={t("Restore backup")} onClick={onRestore} />
              </div>
            </div>
          )}
        </section>
      </div>
    </Modal>
  );
}
