import { editorText as t } from "@/i18n";

import { useEffect, useRef, useState, type CSSProperties, type PointerEvent } from "react";
import { Check } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import styles from "./save-note.module.css";

export function CreatedToast({ id, title, onOpen }: { id: string | number; title: string; onOpen: () => void }) {
  const gesture = useRef<{ x: number; y: number; time: number } | null>(null);
  const delta = useRef({ x: 0, y: 0 });
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [leaving, setLeaving] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  function move(event: PointerEvent<HTMLDivElement>) {
    if (!gesture.current) return;
    const x = event.clientX - gesture.current.x,
      y = event.clientY - gesture.current.y;
    delta.current = Math.abs(x) > Math.abs(y) ? { x, y: 0 } : { x: 0, y: Math.min(0, y) };
    setOffset(delta.current);
  }
  function finish(cancelled = false) {
    if (!gesture.current) return;
    const distance = Math.max(Math.abs(delta.current.x), -delta.current.y);
    const speed = distance / Math.max(1, performance.now() - gesture.current.time);
    gesture.current = null;
    setDragging(false);
    if (!cancelled && (distance >= 48 || (distance >= 12 && speed > 0.4))) {
      setLeaving(true);
      setOffset(delta.current.x ? { x: Math.sign(delta.current.x) * 560, y: 0 } : { x: 0, y: -160 });
      timer.current = setTimeout(
        () => toast.dismiss(id),
        window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 160,
      );
    } else {
      delta.current = { x: 0, y: 0 };
      setOffset(delta.current);
    }
  }
  return (
    <div
      data-save-success
      role="status"
      className={styles.successToast}
      data-dragging={dragging || undefined}
      data-leaving={leaving || undefined}
      style={{ "--toast-x": `${offset.x}px`, "--toast-y": `${offset.y}px` } as CSSProperties}
      onPointerDown={(event) => {
        // Lateral dismiss is local to this notice; native Chat selection is untouched.
        event.stopPropagation();
        if (leaving || event.button !== 0 || (event.target as Element).closest("button")) return;
        gesture.current = { x: event.clientX, y: event.clientY, time: performance.now() };
        setDragging(true);
        delta.current = { x: 0, y: 0 };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        event.stopPropagation();
        move(event);
      }}
      onPointerUp={(event) => {
        event.stopPropagation();
        finish();
      }}
      onPointerCancel={(event) => {
        event.stopPropagation();
        finish(true);
      }}
    >
      <Check className={styles.successCheck} aria-hidden="true" />
      <div className={styles.successText}>
        <p className="ui-label">{t("Заметка создана")}</p>
        <p className="ui-body line-clamp-2 break-words text-muted-foreground">{title}</p>
      </div>
      <Button variant="secondary" aria-label={t("Открыть заметку")} onClick={onOpen}>
        {t("Открыть")}
      </Button>
    </div>
  );
}
