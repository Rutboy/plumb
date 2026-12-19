import { X, type LucideIcon } from "lucide-react";
import { useEffect, useRef, type ButtonHTMLAttributes, type ReactNode } from "react";
import type { Translate } from "./i18n";

export function Control({
  icon: Icon,
  label,
  compact,
  tone,
  className = "",
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  icon?: LucideIcon;
  label?: string;
  compact?: boolean;
  tone?: "primary" | "outline" | "danger";
}) {
  return (
    <button
      type="button"
      className={["control", compact ? "icon" : "", tone ?? "", className].join(" ")}
      aria-label={compact ? label : undefined}
      title={compact ? label : undefined}
      {...props}
    >
      {Icon && <Icon aria-hidden size={16} />}
      {compact ? children : (children ?? label)}
    </button>
  );
}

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
        <Control icon={X} compact label={t("Close")} onClick={close} />
      </header>
      {children}
    </dialog>
  );
}

export function dateFormat(language: string, day: string, options: Intl.DateTimeFormatOptions = { dateStyle: "long" }) {
  return new Intl.DateTimeFormat(language, { ...options, timeZone: "UTC" }).format(new Date(day + "T12:00:00Z"));
}
