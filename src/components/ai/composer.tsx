import { editorText } from "@/i18n";
import { useImperativeHandle, useLayoutEffect, useRef, type ComponentProps } from "react";
import { ArrowUp, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

// Shared presentation only. Editor commands, speech and chat requests stay with
// their respective owners. The editor also applies this to its DOM-owned frame.
export const aiComposerSurfaceClassName =
  "min-w-0 rounded-[calc(var(--radius-lg)+var(--space-1))] border border-[var(--border-strong)] bg-background text-foreground has-[textarea:focus-visible]:outline has-[textarea:focus-visible]:outline-1 has-[textarea:focus-visible]:outline-[var(--focus-outline)] has-[textarea:focus-visible]:outline-offset-1";

export function AIComposerSurface({ className, ...props }: ComponentProps<"div">) {
  return <div data-slot="ai-composer-surface" className={cn(aiComposerSurfaceClassName, className)} {...props} />;
}

export function AIComposerBody({ className, ...props }: ComponentProps<"div">) {
  return <div data-slot="ai-composer-body" className={cn("min-w-0 p-2", className)} {...props} />;
}

function resizeComposerInput(target: HTMLTextAreaElement) {
  target.style.height = "auto";
  target.style.height = `${target.scrollHeight}px`;
}

export function AIComposerTextarea({ ref, value, placeholder, className, ...props }: ComponentProps<typeof Textarea>) {
  const input = useRef<HTMLTextAreaElement>(null);
  useImperativeHandle(ref, () => input.current!, []);
  useLayoutEffect(() => {
    const target = input.current;
    if (!target) return;
    resizeComposerInput(target);
  }, [value, placeholder]);
  useLayoutEffect(() => {
    const target = input.current;
    if (!target || typeof ResizeObserver === "undefined") return;
    let width = target.clientWidth;
    const observer = new ResizeObserver(() => {
      if (target.clientWidth === width) return;
      width = target.clientWidth;
      // Placeholder and draft wrapping both change with the available width.
      // Ignore our own height updates to avoid a ResizeObserver feedback loop.
      resizeComposerInput(target);
    });
    observer.observe(target);
    return () => observer.disconnect();
  }, []);
  return (
    <Textarea
      {...props}
      ref={input}
      value={value}
      placeholder={placeholder}
      rows={1}
      className={cn(
        "field-sizing-fixed min-h-control max-h-[min(160px,28dvh)] min-w-0 resize-none overflow-y-auto rounded-none border-0 bg-transparent px-0 py-2 text-base leading-6 shadow-none outline-none placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-0 disabled:bg-transparent aria-invalid:ring-0 dark:bg-transparent md:text-base [scrollbar-width:thin]",
        className,
      )}
    />
  );
}

export function AIComposerSubmit({
  stopping = false,
  className,
  children,
  type,
  "aria-label": label,
  ...props
}: ComponentProps<typeof Button> & { stopping?: boolean }) {
  return (
    <Button
      type={type ?? (stopping ? "button" : "submit")}
      size="icon"
      aria-label={label ?? editorText(stopping ? "Остановить ответ" : "Отправить сообщение")}
      className={cn("rounded-lg", className)}
      {...props}
    >
      {children ??
        (stopping ? (
          <Square aria-hidden="true" className="size-5 fill-current" />
        ) : (
          <ArrowUp aria-hidden="true" className="size-5" />
        ))}
    </Button>
  );
}
