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
