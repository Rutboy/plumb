import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { ChatController } from "./use-chat-controller";

// The desktop controller owns navigation geometry for the current library.
// No private data is copied into WebView session storage.
export function useChatSourceReturn(chat: ChatController, id: string) {
  const viewport = useRef<HTMLDivElement>(null);
  const saved = chat.returnPosition;
  const [autoScroll, setAutoScroll] = useState(() => saved.current?.conversationId !== id);
  const restored = useRef(false);
  useLayoutEffect(() => {
    const position = saved.current;
    if (position?.conversationId !== id || chat.loading || chat.olderLoading || !chat.messages.length) return;
    restored.current = false;
    setAutoScroll(false);
    const row = chat.messages.find((r) => r.run === position.run);
    if (chat.before && (!row || (position.oldest !== undefined && chat.messages[0]!.cursor > position.oldest))) {
      if (!chat.error) void chat.olderMessages();
      return;
    }
    let frame = 0;
    const restore = () => {
      const el = viewport.current;
      if (!el || saved.current !== position) return;
      if (row && !position.citation) {
        const answer = el.querySelector<HTMLElement>('[data-chat-answer="' + CSS.escape(row.answerId) + '"]');
        if (!answer) return;
        answer.scrollIntoView({ block: "start" });
      } else {
        el.scrollTop = position.top;
        const opener = row
          ? el.querySelector<HTMLElement>(
              '[data-message-id="' +
                CSS.escape(row.answerId) +
                '"] [data-chat-citation="' +
                CSS.escape(position.citation) +
                '"]',
            )
          : el.closest(".chat-conversation")?.querySelector("h1");
        if (!opener || opener.getAttribute("aria-busy") === "true") return;
        opener.focus({ preventScroll: true });
      }
      restored.current = true;
      saved.current = null;
    };
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(restore);
    };
    const observer = new MutationObserver(schedule);
    const resize = new ResizeObserver(schedule);
    const element = viewport.current;
    if (element) {
      observer.observe(element, { childList: true, subtree: true, attributes: true, attributeFilter: ["aria-busy"] });
      resize.observe(element);
      if (element.firstElementChild) resize.observe(element.firstElementChild);
      element.addEventListener("scroll", schedule, { passive: true });
    }
    schedule();
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      resize.disconnect();
      element?.removeEventListener("scroll", schedule);
    };
  }, [chat, id, saved]);
  const cancelRestore = useCallback(() => {
    if (saved.current?.conversationId !== id) return;
    restored.current = true;
    saved.current = null;
  }, [id, saved]);
  const observeScroll = useCallback(() => {
    const element = viewport.current;
    if (restored.current && element && element.scrollHeight - element.scrollTop - element.clientHeight <= 72)
      setAutoScroll(true);
  }, []);
  return { viewport, observeScroll, cancelRestore, returning: !autoScroll };
}
