import { getLanguage } from "@/i18n";
import { editorText } from "@/i18n";
import { useNoteListSource } from "@/hooks/use-note-list-source";
import { notePathForId } from "@/lib/app-view";

import type { MentionSuggestion } from "@/lib/note-search";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { NavigationTooltipButton } from "@/components/navigation/tooltip-button";
import { PlatformCloseProvider } from "@/components/ui/platform-close";
import { loadNoteSearch, type RegularNoteSearchResult } from "@/lib/client/note-search";
import { regularNoteDisplayTitle } from "@/lib/client/regular-notes";
import { dateKeyToLocalDate } from "@/lib/date";
import { NOTE_SEARCH_MAX_QUERY_LENGTH, type HashtagSuggestion, type NoteSearchResult } from "@/lib/note-search";
import { format } from "date-fns";
import { ru } from "date-fns/locale";
import { Search, X } from "lucide-react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { dayPath } from "@/lib/app-view";
import { Link } from "@/navigation";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

type SearchState =
  | { kind: "idle" | "loading" }
  | {
      kind: "ready";
      results: NoteSearchResult[];
      regularNotes: RegularNoteSearchResult[];
      tags: HashtagSuggestion[];
      mentions: MentionSuggestion[];
      mentionsTruncated: boolean;
      truncated: boolean;
      tagsTruncated: boolean;
    }
  | { kind: "error" };

export function NoteSearch({
  account,
  onActiveChange,
  onNavigate,
  open = true,
  onClose,
  header,
  footer,
  children,
  context = false,
}: {
  account?: import("@/navigation").LibraryScope;
  onActiveChange?(active: boolean): void;
  onNavigate?(): void;
  open?: boolean;
  onClose?(): void;
  header?: ReactNode;
  footer?: ReactNode;
  children?: ReactNode;
  context?: boolean;
}) {
  const [query, setQuery] = useState("");
  const source = useNoteListSource();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [memberId, setMemberId] = useState<string | undefined>(undefined);
  const [spaceFilter, setSpaceFilter] = useState("all");
  const [state, setState] = useState<SearchState>({ kind: "idle" });
  const requestId = useRef(0);
  const activeController = useRef<AbortController | null>(null);
  const trimmed = query.trim();
  const accountId = account?.accountId;
  const CloseSearchButton = context ? NavigationTooltipButton : Button;
  // An autosave can replace the sidebar callbacks while the editor owns focus.
  const focusOnMount = Boolean(onClose);
  const focusInput = useCallback(
    (input: HTMLInputElement | null) => {
      inputRef.current = input;
      if (focusOnMount) input?.focus();
    },
    [focusOnMount],
  );

  const clearSearch = useCallback(() => {
    requestId.current += 1;
    activeController.current?.abort();
    setState({ kind: "idle" });
    setQuery("");
    setMemberId(undefined);
  }, []);
  const closeSearch = useCallback(() => {
    clearSearch();
    onClose?.();
  }, [clearSearch, onClose]);

  const runSearch = useCallback(
    (value: string) => {
      if (!accountId || !value) return () => undefined;
      activeController.current?.abort();
      const controller = new AbortController();
      activeController.current = controller;
      const currentRequest = ++requestId.current;
      setState({ kind: "loading" });
      void loadNoteSearch(
        accountId,
        value,
        controller.signal,
        spaceFilter === "all" ? undefined : spaceFilter,
        account?.systemSpaceId ?? account?.defaultSpaceId,
        account?.spaces,
        memberId,
      )
        .then(({ results, regularNotes, tags, mentions, nextOffset, nextTagOffset, nextMentionOffset }) => {
          if (!controller.signal.aborted && currentRequest === requestId.current)
            setState({
              kind: "ready",
              results,
              regularNotes,
              tags,
              mentions: mentions ?? [],
              mentionsTruncated: nextMentionOffset != null,
              truncated: nextOffset !== null,
              tagsTruncated: nextTagOffset !== null,
            });
        })
        .catch((error: Error) => {
          if (!controller.signal.aborted && currentRequest === requestId.current && error.name !== "AbortError")
            setState({ kind: "error" });
        });
      return () => {
        controller.abort();
        if (activeController.current === controller) activeController.current = null;
      };
    },
    [account?.defaultSpaceId, account?.systemSpaceId, account?.spaces, accountId, spaceFilter, memberId],
  );

  useEffect(() => {
    onActiveChange?.(trimmed.length > 0);
  }, [onActiveChange, trimmed]);

  useEffect(() => {
    if (!trimmed) {
      requestId.current += 1;
      activeController.current?.abort();
      activeController.current = null;
      return;
    }
    let cancel: () => void = () => undefined;
    const timer = window.setTimeout(() => {
      cancel = runSearch(trimmed);
    }, 300);
    return () => {
      window.clearTimeout(timer);
      cancel();
    };
  }, [runSearch, trimmed]);

  useEffect(() => {
    if (!trimmed) return;
    const refresh = () => {
      runSearch(trimmed);
    };
    window.addEventListener("pending-notes-changed", refresh);
    window.addEventListener("pending-regular-notes-changed", refresh);
    window.addEventListener("notes-imported", refresh);
    return () => {
      window.removeEventListener("pending-notes-changed", refresh);
      window.removeEventListener("pending-regular-notes-changed", refresh);
      window.removeEventListener("notes-imported", refresh);
    };
  }, [runSearch, trimmed]);

  useEffect(() => {
    const show = (event?: Event) => {
      const detail = (event as CustomEvent<{ query?: string; spaceId?: string; memberId?: string }> | undefined)
        ?.detail;
      if (!detail || typeof detail.query !== "string") return;
      activeController.current?.abort();
      requestId.current += 1;
      setState({ kind: "idle" });
      setQuery(detail.query);
      setSpaceFilter(detail.spaceId ?? "all");
      setMemberId(detail.memberId);
      requestAnimationFrame(() => inputRef.current?.focus());
    };
    show();
    window.addEventListener("open-note-search", show);
    return () => window.removeEventListener("open-note-search", show);
  }, []);
  const field = open && (
    <div className={context ? "navigation-search-field" : "note-search-field"}>
      {!context && <Search size={16} aria-hidden="true" />}
      <Input
        ref={focusInput}
        type="search"
        value={query}
        maxLength={NOTE_SEARCH_MAX_QUERY_LENGTH}
        onChange={(event) => {
          requestId.current += 1;
          setState({ kind: "idle" });
          setQuery(event.target.value);
          setMemberId(undefined);
        }}
        placeholder={context ? editorText("Найти заметку") : editorText("Поиск по заметкам")}
        aria-label={editorText("Поиск по заметкам")}
      />
      {(onClose || query) && (
        <CloseSearchButton
          type="button"
          variant="ghost"
          size="icon"
          className="note-search-clear"
          onClick={onClose ? closeSearch : clearSearch}
          aria-label={onClose ? editorText("Закрыть поиск") : editorText("Очистить поиск")}
        >
          <X size={16} aria-hidden="true" />
        </CloseSearchButton>
      )}
    </div>
  );
  const results = trimmed && (
    <div className="note-search-results note-search-results-grouped" aria-live="polite">
      {(account?.spaces?.length ?? 0) > 1 && (
        <div className="note-search-space-filter">
          <Select value={spaceFilter} onValueChange={setSpaceFilter}>
            <SelectTrigger size="default" className="w-full" aria-label={editorText("Фильтр по пространству")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{editorText("Все пространства")}</SelectItem>
              {account?.spaces?.map((space) => (
                <SelectItem key={space.id} value={space.id}>
                  {space.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}
      {state.kind === "loading" && <p className="sidebar-state">{editorText("Ищем…")}</p>}
      {state.kind === "error" && (
        <div className="sidebar-error" role="alert">
          <p>{editorText("Не удалось выполнить поиск")}</p>
          <Button type="button" variant="link" onClick={() => runSearch(trimmed)}>
            {editorText("Повторить")}
          </Button>
        </div>
      )}
      {state.kind === "ready" && trimmed.startsWith("#") && state.tags.length > 0 && (
        <div className="note-search-tags" aria-label={editorText("Хэштеги")}>
          {state.tags.map((tag) => (
            <Button
              key={tag.normalized}
              type="button"
              variant="secondary"
              size="default"
              onClick={() => {
                setQuery(tag.tag);
                setMemberId(undefined);
              }}
            >
              {tag.tag}
            </Button>
          ))}
        </div>
      )}
      {state.kind === "ready" && trimmed.startsWith("@") && state.mentions.length > 0 && (
        <div className="note-search-tags" aria-label={editorText("Упоминания")}>
          {state.mentions.map((mention) => (
            <Button
              key={mention.memberId ?? `text:${mention.normalized}`}
              type="button"
              variant="secondary"
              size="default"
              onClick={() => {
                setQuery(mention.mention);
                setMemberId(mention.memberId);
              }}
            >
              {mention.mention}
              {mention.context ? ` · ${mention.context}` : ""}
            </Button>
          ))}
        </div>
      )}
      {state.kind === "ready" && trimmed === "@" && state.mentions.length === 0 && (
        <p className="sidebar-state">{editorText("Упоминаний пока нет")}</p>
      )}
      {state.kind === "ready" && trimmed === "#" && state.tags.length === 0 && (
        <p className="sidebar-state">{editorText("Хэштегов пока нет")}</p>
      )}
      {state.kind === "ready" && trimmed.startsWith("#") && trimmed !== "#" && state.tags.length === 0 && (
        <p className="sidebar-state">{editorText("Хэштеги не найдены")}</p>
      )}
      {state.kind === "ready" &&
        !trimmed.startsWith("#") &&
        trimmed !== "@" &&
        state.results.length === 0 &&
        state.regularNotes.length === 0 && (
          <div className="sidebar-state grid gap-2">
            <p>{editorText("Ничего не найдено")}</p>
            <p>{editorText("Измените запрос или фильтр пространства.")}</p>
          </div>
        )}
      {state.kind === "ready" && state.regularNotes.length > 0 && (
        <section className="note-search-group" aria-labelledby="regular-note-search-heading">
          <h2 id="regular-note-search-heading">{editorText("Заметки")}</h2>
          {state.regularNotes.map((result) => {
            const before = result.snippet.slice(0, result.matchStart);
            const match = result.snippet.slice(result.matchStart, result.matchStart + result.matchLength);
            const after = result.snippet.slice(result.matchStart + result.matchLength);
            return (
              <Link
                key={`regular:${result.spaceId ?? "legacy"}:${result.id}`}
                href={notePathForId(
                  result.id,
                  result.spaceId ?? account?.systemSpaceId ?? account?.defaultSpaceId,
                  source,
                )}
                onClick={onNavigate}
                className="note-search-result ym-hide-content"
              >
                <strong>{regularNoteDisplayTitle(result.title)}</strong>
                {(result.spaceName || (result.folderPath && result.folderPath.length > 0)) && (
                  <small className="note-search-location">
                    {[result.spaceName, ...(result.folderPath ?? [])].filter(Boolean).join(" / ")}
                  </small>
                )}
                <span>
                  {before}
                  <mark>{match}</mark>
                  {after}
                </span>
              </Link>
            );
          })}
        </section>
      )}
      {state.kind === "ready" && state.results.length > 0 && (
        <section className="note-search-group" aria-labelledby="journal-note-search-heading">
          <h2 id="journal-note-search-heading">{editorText("Журнал")}</h2>
          {state.results.map((result) => {
            const before = result.snippet.slice(0, result.matchStart);
            const match = result.snippet.slice(result.matchStart, result.matchStart + result.matchLength);
            const after = result.snippet.slice(result.matchStart + result.matchLength);
            const resultSpace = {
              id: result.spaceId ?? account?.systemSpaceId ?? account?.defaultSpaceId,
              isDefault: false,
            };
            return (
              <Link
                key={`journal:${result.spaceId}:${result.date}`}
                href={resultSpace.id ? dayPath({ id: resultSpace.id }, result.date) : `/day/${result.date}`}
                onClick={onNavigate}
                className="note-search-result ym-hide-content"
              >
                <strong>
                  {format(dateKeyToLocalDate(result.date), "d MMMM yyyy", {
                    locale: getLanguage() === "ru" ? ru : undefined,
                  })}
                </strong>
                {result.spaceName && <small className="note-search-location">{result.spaceName}</small>}
                <span>
                  {before}
                  <mark>{match}</mark>
                  {after}
                </span>
              </Link>
            );
          })}
        </section>
      )}
      {state.kind === "ready" && state.truncated && (
        <p className="note-search-limit">{editorText("Показаны первые 50 результатов.")}</p>
      )}
      {state.kind === "ready" && state.tagsTruncated && (
        <p className="note-search-limit">{editorText("Показаны первые 50 хэштегов.")}</p>
      )}
      {state.kind === "ready" && state.mentionsTruncated && (
        <p className="note-search-limit">{editorText("Показаны первые 50 упоминаний.")}</p>
      )}
    </div>
  );
  return (
    <PlatformCloseProvider
      open={Boolean(header && open && onClose)}
      onOpenChange={(visible) => {
        if (!visible) closeSearch();
      }}
    >
      {() => (
        <div
          className={header ? "sidebar-navigation" : "note-search"}
          onKeyDown={(event) => {
            if (event.key === "Escape" && open && onClose) {
              event.stopPropagation();
              closeSearch();
            }
          }}
        >
          {header ? (
            <>
              <header className="sidebar-header">{open ? field : header}</header>
              <div className="sidebar-content">
                {results}
                <div hidden={trimmed.length > 0} className="sidebar-sections">
                  {children}
                </div>
              </div>
              {footer}
            </>
          ) : (
            <>
              {field}
              {results}
            </>
          )}
        </div>
      )}
    </PlatformCloseProvider>
  );
}
