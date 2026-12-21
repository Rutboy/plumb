import { editorText } from "@/i18n";

/** Lightweight navigation boundary; no editor runtime or document content escapes here. */
type PendingImages = { pending(): boolean; cancel(): void; canContinue?(): boolean };
type Registry = { operations: Set<PendingImages>; detach(): void };
const registries = new WeakMap<Window, Registry>();

export function confirmImageUploadNavigation(owner: Window = window) {
  const pending = [...(registries.get(owner)?.operations ?? [])].filter(
    (operation) => operation.pending() && !operation.canContinue?.(),
  );
  if (!pending.length) return true;
  // The desktop host tracks its transfers across navigation. A foreground-only
  // operation must stay attached when synchronous confirmation is unavailable.
  if ("__TAURI_INTERNALS__" in owner) return false;
  if (
    owner.confirm(
      editorText(
        "Изображения ещё загружаются. Покинуть редактор и отменить их вставку? После возвращения изображения можно добавить снова.",
      ),
    ) !== true
  )
    return false;
  // Cancel the intent before navigation starts. An already completed HTTP upload
  // is not evidence that its managed asset can be deleted safely.
  pending.forEach((operation) => operation.cancel());

  return true;
}

export function registerImageUploadNavigation(owner: Window, operation: PendingImages) {
  let registry = registries.get(owner);
  if (!registry) {
    const operations = new Set<PendingImages>();
    const click = (event: MouseEvent) => {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        event.altKey
      )
        return;
      const target = event.target;
      const link = target instanceof Element ? target.closest<HTMLAnchorElement>("a[href]") : null;
      if (
        !link ||
        link.hasAttribute("download") ||
        link.target === "_blank" ||
        link.getAttribute("href")?.startsWith("#")
      )
        return;
      if (!confirmImageUploadNavigation(owner)) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    };
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (![...operations].some((candidate) => candidate.pending())) return;
      event.preventDefault();
      event.returnValue = "";
    };
    owner.document.addEventListener("click", click, true);
    owner.addEventListener("beforeunload", beforeUnload);
    registry = {
      operations,
      detach() {
        owner.document.removeEventListener("click", click, true);
        owner.removeEventListener("beforeunload", beforeUnload);
      },
    };
    registries.set(owner, registry);
  }
  registry.operations.add(operation);
  const registered = registry;
  return () => {
    registered.operations.delete(operation);
    if (!registered.operations.size) {
      registered.detach();
      registries.delete(owner);
    }
  };
}
