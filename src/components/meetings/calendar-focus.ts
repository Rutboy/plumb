import { editorText } from "@/i18n";
export function focusCalendarTrigger(...candidates: (HTMLElement | null)[]) {
  candidates
    .find(
      (candidate) =>
        candidate?.isConnected &&
        candidate.getClientRects().length &&
        !candidate.closest("[inert]") &&
        !(candidate instanceof HTMLButtonElement && candidate.disabled),
    )
    ?.focus({ preventScroll: true });
}

export function returnConnectionFocus(trigger: HTMLElement | null) {
  requestAnimationFrame(() => {
    if (document.activeElement?.closest('[data-slot="dialog-content"]')) return;
    const labels = ["Открыть навигацию", "Встречи"].map(editorText);
    focusCalendarTrigger(
      trigger,
      ...Array.from(document.querySelectorAll<HTMLButtonElement>("button[aria-label]")).filter(
        (button) => button.ariaLabel === editorText("Добавить подключённый календарь"),
      ),
      ...Array.from(document.querySelectorAll<HTMLButtonElement>("button[aria-label]")).filter((button) =>
        labels.includes(button.ariaLabel ?? ""),
      ),
    );
  });
}
