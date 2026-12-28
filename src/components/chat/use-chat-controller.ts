import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { useJournalController } from "@/components/journal/shared/journal-controller";
import { useJournalNavigation } from "@/components/navigation/journal-navigation-state";
import { editorText as t } from "@/i18n";
import { localDateToDateKey } from "@/lib/date";
import { chatRequest } from "@/platform";
import {
  recoveryCommand,
  CHAT_MAX_MESSAGE_CHARS,
  isActive,
  type ChatConversationDTO,
  type ChatRun,
} from "@/lib/client/ai-chat";
import { aiMessage } from "@/lib/client/editor-ai";
import type { ChatCitationDTO } from "@/lib/client/ai-chat";
import { dayPath, regularNotePath, meetingsPath, folderPath } from "@/lib/app-view";
import { meetingWallTime } from "@/lib/meetings/time";
import { toast } from "sonner";
import { committing } from "@/lib/client/chat-fence";
import type { Policy, ChatAction } from "@/lib/client/ai-chat";
import { confirmAction } from "@/confirm-action";

import { useChatDocuments } from "./use-chat-documents";
export function failure(code: unknown) {
  switch (code) {
    case "receipt_timeout":
    case "UNKNOWN":
      return t("Не удалось подтвердить отправку. Проверьте состояние перед повтором.");
    case "FOLLOW_LIMIT":
      return t("До четырёх дополнений, всего до 32 000 символов.");
    case "WEB_LIMIT":
      return t("Поиск ограничен 8 материалами и 6000 байтами. Сократите запрос или выберите меньше файлов.");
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
  const {
    view,
    activeSpace,
    router,
    openAISettings,
    openCalendarSettings,
    spaces = [],
    reload,
  } = useJournalController();
  const nav = useJournalNavigation();
  const inChat = view.kind === "chat";
  const conversationId = inChat ? view.conversationId : undefined;
  const spaceId = activeSpace.id;
  const documents = useChatDocuments(conversationId, inChat);
  const resetDocuments = documents.reset;
  const [mode, setMode] = useState<Policy>("ASK");
  const [policyEpoch, setPolicyEpoch] = useState(0);
  const [scopeValue, setScope] = useState<string>();
  const [revision, setRevision] = useState(0);
  const [contextNotice, setContextNotice] = useState(false);
  const scope = scopeValue ?? spaceId;
  useEffect(() => {
    if (!conversationId) setScope(undefined);
  }, [spaceId, conversationId]);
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
  const [webDismissed, setWebDismissed] = useState(false);
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const [olderLoading, setOlderLoading] = useState(false);
  const active = isActive(messages.at(-1)) ? messages.at(-1) : undefined;
  const epoch = useRef(0);
  const poll = useRef(0);
  const writing = useRef(Promise.resolve(true));
  const lock = useRef(false);
  const sourceNotice = useRef<string | number | undefined>(undefined);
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
    return !lock.current && !committing();
  }, []);
  const refresh = useCallback(
    async (initial = false) => {
      const token = ++poll.current;
      try {
        const page = await chatRequest({ kind: "read", id: conversationId });
        if (token !== poll.current) return;
        setWeb(page.web);
        setWebDismissed(!!page.webDismissed);
        if (conversationId || initial) {
          setScope(page.scope);
          setRevision(page.revision ?? 0);
          setMode(page.mode ?? "ASK");
          setPolicyEpoch(page.epoch ?? 0);
        }
        setHeading(page.title);
        if (initial) {
          resetDocuments(page.documents ?? []);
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
    [conversationId, resetDocuments],
  );
  useLayoutEffect(() => {
    if (!inChat) return;
    if (sourceNotice.current !== undefined) {
      toast.dismiss(sourceNotice.current);
      sourceNotice.current = undefined;
    }
    writing.current = Promise.resolve(true);
    pendingReceipt.current = null;
    const token = ++epoch.current;
    guard.current = flush;
    setError(null);
    setBusy(false);
    setLoading(true);
    setMessages([]);
    setHeading("");
    setContextNotice(false);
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
          row.activity === active.activity &&
          row.webBlocked === active.webBlocked &&
          row.followups?.length === active.followups?.length &&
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
  useEffect(() => {
    function committed() {
      if (inChat) void reload().catch(() => setError("STORAGE"));
    }
    window.addEventListener("chat-commit", committed);
    return () => window.removeEventListener("chat-commit", committed);
  }, [inChat, reload]);
  async function policyChange(next: Policy) {
    if (mutationPending || busy || next === mode) return;
    if (!conversationId) {
      setMode(next);
      return;
    }
    const token = epoch.current;
    setMutationPending(true);
    try {
      await chatRequest({ kind: "policy", id: conversationId, mode: next, epoch: policyEpoch });
      if (token === epoch.current) await refresh();
    } catch (e) {
      if (token === epoch.current) setError(e);
    } finally {
      setMutationPending(false);
    }
  }
  function updateActions(run: string, actions: ChatAction[]) {
    setMessages((old) => old.map((r) => (r.run === run ? { ...r, actions } : r)));
  }
  async function contextChange(value: string) {
    if (active || busy || mutationPending || value === scope) return;
    if (!conversationId) {
      setScope(value);
      return;
    }
    const token = epoch.current;
    setMutationPending(true);
    try {
      await chatRequest({ kind: "scope", id: conversationId, scope: value, revision });
      if (epoch.current === token) {
        await refresh();
        setContextNotice(true);
      }
    } catch (e) {
      if (epoch.current === token) setError(e);
    } finally {
      setMutationPending(false);
    }
  }
  const followup = useRef<{
    conversationId?: string;
    message: { id: string; run: string; text: string; files: { id: string; version: string }[] };
  } | null>(null);
  async function send(text = draft, retry = false) {
    const pending = followup.current;
    const files = documents.documents.map(({ id, version }) => ({ id, version }));
    const replay =
      pending &&
      pending.conversationId === conversationId &&
      pending.message.text === text &&
      JSON.stringify(pending.message.files) === JSON.stringify(files)
        ? pending.message
        : null;
    if (
      (active?.durable || replay) &&
      !retry &&
      !documents.blocked &&
      (files.length || text.trim()) &&
      !lock.current &&
      !stoppingRun
    ) {
      const prior = active?.followups ?? [];
      if (!replay && (prior.length >= 4 || prior.join("").length + text.length > 32000)) {
        setError("FOLLOW_LIMIT");
        return;
      }
      const message = replay ?? { id: crypto.randomUUID(), run: active!.run, text, files };
      followup.current = { conversationId, message };
      lock.current = true;
      setBusy(true);
      try {
        if (!(await writing.current)) throw "STORAGE";
        // An acknowledgement can be lost just before completion. Re-deliver
        // the same UUID even after the active composer has disappeared.
        await chatRequest({ kind: "followup", ...message });
        followup.current = null;
        resetDocuments([]);
        setError(null);
        if (latest.current === text) setDraft("");
        await refresh();
      } catch (e) {
        if (e === "CHANGED" || e === "CANCELLED" || e === "CONTEXT_LIMIT") followup.current = null;
        setError(e);
      } finally {
        lock.current = false;
        setBusy(false);
      }
      return;
    }
    if (
      lock.current ||
      pendingReceipt.current ||
      active ||
      loading ||
      mutationPending ||
      (!retry && (documents.blocked || (!text.trim() && !documents.documents.length))) ||
      text.length > CHAT_MAX_MESSAGE_CHARS
    )
      return;
    const token = epoch.current;
    const previous = messages.at(-1);
    if (!retry && conversationId && !documents.documents.length) {
      const command = recoveryCommand(text);
      if (command === "read" || (previous?.uncertain && command !== "retry")) {
        lock.current = true;
        setBusy(true);
        try {
          const row = await chatRequest({ kind: "recovery", id: conversationId });
          if (token !== epoch.current) return;
          if (!row) {
            toast(t("Нет сохранённого ответа по записи. Новый запрос не отправлен."));
            return;
          }
          returnPosition.current = { conversationId, run: row.run, top: 0, citation: "" };
          if (command === "read" && latest.current === text) setDraft("");
          await refresh();
          toast(
            row.uncertain
              ? t("Результат не подтверждён. Новый платный запрос не отправлен.")
              : t("Показан сохранённый ответ. Новый запрос не отправлен."),
          );
        } catch (e) {
          setError(e);
        } finally {
          lock.current = false;
          setBusy(false);
        }
        return;
      }
      if (command === "retry" && previous?.mediaRun && previous.status !== "completed") {
        await send(previous.text, true);
        return;
      }
    }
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
          files: retry ? [] : files,
          id: conversationId,
          run,
          text,
          after: messages.at(-1)?.run,
          web,
          scope,
          revision,
          mode,
          epoch: policyEpoch,
          today: localDateToDateKey(new Date()),
          zone: calendarZone(spaces[0]?.id),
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
      if (!retry) resetDocuments([]);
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
  const oldest = messages[0]?.cursor;
  const openSource = useCallback(
    async (source: ChatCitationDTO) => {
      if (source.kind === "web-page" || !conversationId) return;
      const token = epoch.current;
      try {
        const target = await chatRequest({ kind: "source", run: source.run, index: source.index });
        if (token !== epoch.current) return;
        if (target.memory && !target.note) return;
        if (target.file) {
          await chatRequest({
            kind: "files",
            id: conversationId,
            action: { operation: "download", file: target.file },
          });
          return;
        }
        const space = { id: target.spaceId };
        const path = target.folder
          ? folderPath(space, target.folder)
          : (target.meeting || target.computed) && target.start
            ? meetingsPath(
                space,
                target.allDay
                  ? target.start
                  : meetingWallTime(new Date(target.start), calendarZone(spaces[0]?.id)).date,
              ) + (target.meeting ? "?meeting=" + target.meeting : "")
            : target.day
              ? dayPath(space, target.day)
              : regularNotePath(space, target.note!);
        const el = document.querySelector<HTMLElement>(".chat-messages");
        returnPosition.current = {
          conversationId,
          oldest,
          run: source.run,
          top: el?.scrollTop ?? 0,
          citation: source.id,
        };
        router.push(path + (target.task ? "?task=" + encodeURIComponent(target.task) : ""));
        // Each visit needs a fresh identity. A prior notice can still be
        // animating out when the next citation is opened.
        sourceNotice.current = toast(t("Рабочие данные"), {
          duration: Infinity,
          action: {
            label: t("Вернуться в диалог"),
            onClick: () => router.push("/chat/" + conversationId + "?spaceId=" + spaceId),
          },
        });
      } catch {
        toast.error(t("Источник недоступен"));
      }
    },
    [conversationId, router, spaceId, spaces, oldest],
  );
  const returnPosition = useRef<{
    oldest?: number;
    conversationId: string;
    run: string;
    top: number;
    citation: string;
  } | null>(null);
  const [stoppingRun, setStoppingRun] = useState<string>();
  const [checking, setChecking] = useState(false);
  async function stop() {
    if (!active || stoppingRun === active.run) return;
    const token = epoch.current;
    setStoppingRun(active.run);
    try {
      await chatRequest({ kind: "stop", run: active.run });
    } catch (e) {
      if (token === epoch.current && e !== "CANCELLED") setError(e);
    } finally {
      if (token === epoch.current) await refresh();
      setStoppingRun((current) => (current === active.run ? undefined : current));
    }
  }
  return {
    checking,
    stopping: !!active && stoppingRun === active.run,
    mode,
    documents,
    policyChange,
    updateActions,
    openSource,
    returnPosition,
    spaceId,
    spaces,
    scope,
    contextChange,
    contextNotice,
    conversationId,
    heading,
    route,
    draft,
    setDraft,
    web,
    webDismissed,
    active,
    busy: busy || error === "UNKNOWN",
    loading,
    send,
    stop,
    error,
    setError,
    openAISettings,
    openCalendarSettings,
    checkCurrentState: async () => {
      const run = pendingReceipt.current;
      if (run) {
        if (checking) return;
        const token = epoch.current;
        setChecking(true);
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
          if (token === epoch.current) setError("UNKNOWN");
          return;
        } finally {
          setChecking(false);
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

export function calendarZone(library?: string) {
  try {
    const zone = localStorage.getItem("kakdela:meetings:" + library + ":zone");
    if (zone) return new Intl.DateTimeFormat("en", { timeZone: zone }).resolvedOptions().timeZone;
  } catch {}
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}
