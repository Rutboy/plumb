import { createRoot } from "react-dom/client";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "./components/ui/alert-dialog";
import { getLanguage, tFor } from "./i18n";

let showing = false;

// Tauri's dialog plugin replaces window.confirm with an async IPC call.
// Editor transactions and the main React tree share this local prompt.
export function confirmAction(title: string, action: string, description: string): Promise<boolean> {
  if (showing) return Promise.resolve(false);
  showing = true;
  const cancel = tFor(getLanguage())("Cancel");
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  return new Promise((resolve) => {
    let settled = false;
    function finish(accepted: boolean) {
      if (settled) return;
      settled = true;
      queueMicrotask(() => {
        root.unmount();
        container.remove();
        showing = false;
        resolve(accepted);
      });
    }
    root.render(
      <AlertDialog open onOpenChange={(open) => !open && finish(false)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{title}</AlertDialogTitle>
            <AlertDialogDescription>{description}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{cancel}</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => finish(true)}>
              {action}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>,
    );
  });
}
