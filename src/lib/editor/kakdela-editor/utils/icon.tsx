import DOMPurify from "dompurify";
import { useMemo, type PointerEventHandler } from "react";

type EditorIconProps = {
  className?: string;
  icon?: string | null;
  onPointerDown?: PointerEventHandler<HTMLSpanElement>;
};

/** Renders repository-owned SVG markup used by the KakDela Editor controls. */
export function EditorIcon({ className, icon, onPointerDown }: EditorIconProps) {
  const markup = useMemo(() => ({ __html: icon ? DOMPurify.sanitize(icon.trim()) : "" }), [icon]);

  return (
    <span
      className={["milkdown-icon", className].filter(Boolean).join(" ")}
      onPointerDown={onPointerDown}
      // biome-ignore lint/security/noDangerouslySetInnerHtml: Repository-owned SVG is sanitized with DOMPurify before rendering.
      dangerouslySetInnerHTML={markup}
    />
  );
}
