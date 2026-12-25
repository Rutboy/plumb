import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { useJournalController } from "@/components/journal/shared/journal-controller";
import { useJournalNavigation } from "@/components/navigation/journal-navigation-state";
import { editorText as t } from "@/i18n";
import { chatRequest } from "@/platform";
import { CHAT_MAX_MESSAGE_CHARS, isActive, type ChatConversationDTO, type ChatRun } from "@/lib/client/ai-chat";
import { aiMessage } from "@/lib/client/editor-ai";
import { confirmAction } from "@/confirm-action";

export function failure(code: unknown) {
  switch (code) {
    case "receipt_timeout":
    case "UNKNOWN":
      return t("Не удалось подтвердить отправку. Проверьте состояние перед повтором.");
    case "WEB_LIMIT":
      return t("Для веб-поиска нужен более короткий запрос.");
    case "WEB_UNAVAILABLE":
      return t("Веб-поиск недоступен или нет подтверждённых источников.");
    case "INVALID_RESPONSE":
      return t("Получен неполный ответ.");
    case "CONTEXT_LIMIT":
      return t("Достигнут лимит контекста. Начните новый диалог.");
    case "OUTPUT_LIMIT":
      return t("Ответ достиг ограничения длины.");
    case "CHANGED":
      return t("Диалог или подключение изменились. Проверьте состояние.");
    default:
      return aiMessage(code).message || t("Подключите провайдера в настройках ИИ.");
  }
}

export type Guard = RefObject<(() => Promise<boolean>) | undefined>;
export function useChatController(guard: Guard) {
  const { view, activeSpace, router, openAISettings } = useJournalController();
  const nav = useJournalNavigation();
  const inChat = view.kind === "chat";
  const conversationId = inChat ? view.conversationId : undefined;
  const spaceId = activeSpace.id;
  const route = (id?: string) => "/chat" + (id ? "/" + id : "") + "?spaceId=" + spaceId;
  const [historyQuery, setHistoryQuery] = useState("");
  const [conversations, setConversations] = useState<ChatConversationDTO[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState("");
  const [cursor, setCursor] = useState(0);
  const historyGeneration = useRef(0);
  const showHistory = inChat || nav.peek === "chat" || nav.mobileSection === "chat";
  const query = nav.searchOpen ? historyQuery : "";
  const loadHistory = useCallback(
    async (offset = 0) => {
      const token = ++historyGeneration.current;
      setHistoryLoading(true);
      setHistoryError("");
      try {
        const list = await chatRequest({ kind: "history", query, offset });
        if (token !== historyGeneration.current) return;
        setConversations((old) => [...(offset ? old : []), ...list.slice(0, 30)]);
        setCursor(list.length > 30 ? offset + 30 : 0);
      } catch {
        if (token === historyGeneration.current) setHistoryError(t("Не удалось загрузить диалоги."));
      } finally {
        if (token === historyGeneration.current) setHistoryLoading(false);
      }
    },
    [query],
  );
  useEffect(() => {
    if (showHistory) void loadHistory();
    return () => {
      historyGeneration.current++;
    };
  }, [loadHistory, showHistory]);
  useEffect(() => {
    if (!nav.searchOpen) setHistoryQuery("");
  }, [nav.searchOpen]);

  const [editing, setEditing] = useState<ChatConversationDTO | null>(null);
  const [deleting, setDeleting] = useState<ChatConversationDTO | null>(null);
  const [title, setTitle] = useState("");
  const [mutationError, setMutationError] = useState("");
  const [mutationPending, setMutationPending] = useState(false);
  const [draft, setText] = useState("");
  const [heading, setHeading] = useState("");
  const [messages, setMessages] = useState<ChatRun[]>([]);
  const [loading, setLoading] = useState(true);
  const [before, setBefore] = useState<number>();
  const [web, setWeb] = useState(false);
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const [olderLoading, setOlderLoading] = useState(false);
  const active = isActive(messages.at(-1)) ? messages.at(-1) : undefined;
  const epoch = useRef(0);
  const poll = useRef(0);
  const writing = useRef(Promise.resolve(true));
  const lock = useRef(false);
  const pendingReceipt = useRef<string | null>(null);
  const latest = useRef("");
  function setDraft(text: string) {
    latest.current = text;
    setText(text);
    const token = epoch.current;
    writing.current = writing.current.then(async () => {
      if (token !== epoch.current || latest.current !== text) return true;
      try {
        await chatRequest({ kind: "draft", id: conversationId, text });
        return true;
      } catch {
        setError("STORAGE");
        return false;
      }
    });
  }
  const flush = useCallback(async () => {
    let pending: Promise<boolean>;
    do {
      pending = writing.current;
      if (!(await pending) && pending === writing.current) return false;
    } while (pending !== writing.current);
    return !lock.current;
  }, []);
  const refresh = useCallback(
    async (initial = false) => {
      const token = ++poll.current;
      try {
        const page = await chatRequest({ kind: "read", id: conversationId });
        if (token !== poll.current) return;
        setWeb(page.web);
        setHeading(page.title);
        if (initial) {
          latest.current = page.draft;
          setText(page.draft);
          setBefore(page.rows.length > 20 ? page.rows[19]?.cursor : undefined);
        }
        const rows = page.rows.slice(0, 20).reverse();
        setMessages((old) => (initial ? rows : [...old.filter((r) => r.cursor < (rows[0]?.cursor ?? 0)), ...rows]));
        setLoading(false);
        return page;
      } catch (e) {
        if (token === poll.current) setError(e);
      }
    },
    [conversationId],
  );
  useLayoutEffect(() => {
    if (!inChat) return;
    writing.current = Promise.resolve(true);
    pendingReceipt.current = null;
    const token = ++epoch.current;
    guard.current = flush;
    setError(null);
    setBusy(false);
    setLoading(true);
    setMessages([]);
    setHeading("");
    setText("");
    setBefore(undefined);
    void refresh(true);
    function changed() {
      if (token === epoch.current) void refresh();
    }
    window.addEventListener("chat-web", changed);
    return () => {
      epoch.current++;
      poll.current++;
      window.removeEventListener("chat-web", changed);
      if (guard.current === flush) guard.current = undefined;
    };
  }, [inChat, refresh, guard, flush]);
  useEffect(() => {
    if (!active || !inChat || !conversationId) return;
    const id = conversationId;
    let cancelled = false;
    let timer: number;
    async function observe() {
      try {
        const row = await chatRequest({ kind: "progress", id });
        if (cancelled) return;
        if (
          row.run === active?.run &&
          row.status === active.status &&
          row.answer === active.answer &&
          row.sources.length === active.sources.length
        ) {
          timer = window.setTimeout(observe, 200);
          return;
        }
        setMessages((old) => (old.at(-1)?.run === row.run && isActive(old.at(-1)) ? [...old.slice(0, -1), row] : old));
      } catch (e) {
        if (!cancelled) {
          setError(e);
          timer = window.setTimeout(observe, 1500);
        }
      }
    }
    timer = window.setTimeout(observe, 200);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [active, inChat, conversationId]);
  async function olderMessages() {
    if (!before || olderLoading) return;
    const token = epoch.current;
    setOlderLoading(true);
    try {
      const page = await chatRequest({ kind: "read", id: conversationId, before });
      if (token !== epoch.current) return;
      setMessages((old) => [...page.rows.slice(0, 20).reverse(), ...old]);
      setBefore(page.rows.length > 20 ? page.rows[19]?.cursor : undefined);
    } catch (e) {
      setError(e);
    } finally {
      setOlderLoading(false);
    }
  }
  async function mutate(remove: boolean) {
    const row = remove ? deleting : editing;
    if (!row || mutationPending) return;
    setMutationPending(true);
    try {
      if (remove) {
        if (row.id === conversationId && !(await flush())) throw Error();
        await chatRequest({ kind: "delete", id: row.id });
        window.dispatchEvent(new CustomEvent("chat-deleted", { detail: row.id }));
        if (row.id === conversationId) router.replace(route());
      } else {
        await chatRequest({ kind: "rename", id: row.id, title });
        if (row.id === conversationId) setHeading(title.trim());
      }
      setEditing(null);
      setDeleting(null);
      void loadHistory();
    } catch {
      setMutationError(t("Не удалось сохранить изменения."));
    } finally {
      setMutationPending(false);
    }
  }
  async function toggleWeb() {
    if (mutationPending || busy) return;
    setMutationPending(true);
    try {
      await chatRequest({ kind: "web", enabled: !web });
      setWeb(!web);
      window.dispatchEvent(new Event("chat-web"));
    } catch {
      setError("STORAGE");
    } finally {
      setMutationPending(false);
    }
  }
  async function send(text = draft, retry = false) {
    if (
      lock.current ||
      pendingReceipt.current ||
      active ||
      loading ||
      mutationPending ||
      !text.trim() ||
      text.length > CHAT_MAX_MESSAGE_CHARS
    )
      return;
    const token = epoch.current;
    lock.current = true;
    setBusy(true);
    setError(null);
    let accepted: string | undefined;
    try {
      if (
        retry &&
        !(await confirmAction(
          t("Повторить запрос?"),
          t("Повторить"),
          t("Провайдер мог списать средства. Повторный запрос может привести к новым расходам."),
        ))
      )
        return;
      if (!(await writing.current) || token !== epoch.current) throw "STORAGE";
      const run = await chatRequest({ kind: "prepare" });
      try {
        accepted = await chatRequest({
          kind: "send",
          id: conversationId,
          run,
          text,
          after: messages.at(-1)?.run,
          web,
          retry,
        });
      } catch (e) {
        pendingReceipt.current = run;
        const id = await chatRequest({ kind: "lookup", run }).catch(() => {
          throw "UNKNOWN";
        });
        pendingReceipt.current = null;
        if (!id) throw e;
        accepted = id;
      }
      if (token !== epoch.current) return;
      if (!retry && latest.current === text) {
        latest.current = "";
        setText("");
      }
      if (conversationId) await refresh();
      void loadHistory();
    } catch (e) {
      if (token === epoch.current) setError(e);
    } finally {
      lock.current = false;
      setBusy(false);
    }
    if (accepted && !conversationId && token === epoch.current) router.replace(route(accepted));
  }
  async function stop() {
    if (!active) return;
    try {
      await chatRequest({ kind: "stop", run: active.run });
    } catch (e) {
      if (e !== "CANCELLED") setError(e);
    }
    await refresh();
  }
  return {
    spaceId,
    conversationId,
    heading,
    route,
    draft,
    setDraft,
    web,
    toggleWeb,
    active,
    busy: busy || error === "UNKNOWN",
    loading,
    send,
    stop,
    error,
    setError,
    openAISettings,
    checkCurrentState: async () => {
      const run = pendingReceipt.current;
      if (run) {
        const token = epoch.current;
        try {
          const id = await chatRequest({ kind: "lookup", run });
          if (token !== epoch.current) return;
          pendingReceipt.current = null;
          if (id && !conversationId) {
            router.replace(route(id));
            return;
          }
          if (id) {
            setError(null);
            await refresh(true);
            return;
          }
        } catch {
          setError("UNKNOWN");
          return;
        }
      }
      if (error === "STORAGE" && !loading) setDraft(latest.current);
      setError(null);
      void refresh(loading);
    },
    messages,
    before,
    olderMessages,
    olderLoading,
    conversations,
    historyQuery,
    setHistoryQuery,
    historyLoading,
    historyError,
    cursor,
    loadHistory,
    editing,
    setEditing,
    deleting,
    setDeleting,
    mutationPending,
    mutationError,
    title,
    setTitle,
    openRename(row: ChatConversationDTO) {
      setMutationError("");
      setTitle(row.title);
      setEditing(row);
    },
    openDelete(row: ChatConversationDTO) {
      setMutationError("");
      setDeleting(row);
    },
    saveTitle: () => mutate(false),
    remove: () => mutate(true),
  };
}
export type ChatController = ReturnType<typeof useChatController>;
