import { X } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";
import { Button } from "./components/ui/button";
import type { Translate } from "./i18n";

export function Modal({
  title,
  t,
  close,
  children,
  className = "",
}: {
  title: string;
  t: Translate;
  close(): void;
  children: ReactNode;
  className?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = ref.current;
    element?.showModal();
    return () => {
      element?.close();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className={`modal ${className}`}
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      <header>
        <h2>{title}</h2>
        <Button type="button" variant="ghost" size="icon" aria-label={t("Close")} onClick={close}>
          <X aria-hidden="true" />
        </Button>
      </header>
      {children}
    </dialog>
  );
}

export function dateFormat(language: string, day: string, options: Intl.DateTimeFormatOptions = { dateStyle: "long" }) {
  return new Intl.DateTimeFormat(language, { ...options, timeZone: "UTC" }).format(new Date(day + "T12:00:00Z"));
}
