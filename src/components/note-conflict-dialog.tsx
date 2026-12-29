// KakDela components/note-conflict-dialog.tsx, desktop library adaptation.
import type { Translate } from "@/i18n";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { XIcon } from "lucide-react";

export interface NoteConflictVersion<T> {
  title?: string | null;
  markdown: string;
  /** Observed version, independent of the storage key. */
  token: string;
  unavailable?: boolean;
  source: T;
}
type LocalVersion = { title?: string | null; markdown: string; token?: string };

/** Plain, selectable Markdown has no editor, media, lease or autosave side effects. */
export function NoteConflictDialog<T>({
  t,
  local,
  prepareLocal,
  loadRemote,
  onChooseRemote,
  onChooseLocal,
  readOnly,
}: {
  t: Translate;
  local: LocalVersion | (() => LocalVersion);
  prepareLocal?(): Promise<void>;
  loadRemote(signal: AbortSignal): Promise<NoteConflictVersion<T>>;
  onChooseRemote(source: T, signal: AbortSignal): Promise<void>;
  onChooseLocal(source: T, signal: AbortSignal): Promise<void>;
  readOnly: boolean;
}) {
  const [open, setOpen] = useState(true);
  const [remote, setRemote] = useState<NoteConflictVersion<T> | null>(null);
  const [pending, setPending] = useState(true);
  const [resolving, setResolving] = useState(false);
  const [error, setError] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const [tab, setTab] = useState("local");
  const [localSnapshot, setLocalSnapshot] = useState<LocalVersion | null>(typeof local === "function" ? null : local);
  const displayedLocal = typeof local === "function" ? localSnapshot : local;
  const controller = useRef<AbortController | null>(null);
  const reader = useRef(loadRemote);
  const localReader = useRef(local);
  const preparer = useRef(prepareLocal);
  const decision = useRef(false);
  const writable = useRef(!readOnly);
  useLayoutEffect(() => {
    reader.current = loadRemote;
    localReader.current = local;
    preparer.current = prepareLocal;
    writable.current = !readOnly;
  }, [loadRemote, local, prepareLocal, readOnly]);
  useEffect(() => {
    if (!open) return;
    const request = new AbortController();
    controller.current = request;
    let active = true;
    void Promise.resolve()
      .then(async () => {
        if (!active) return null;
        setPending(true);
        setError(undefined);
        const preparation = preparer.current?.();
        setLocalSnapshot(typeof localReader.current === "function" ? localReader.current() : localReader.current);
        await preparation;
        if (!active) return null;
        setLocalSnapshot(typeof localReader.current === "function" ? localReader.current() : localReader.current);
        return reader.current(request.signal);
      })
      .then((version) => {
        if (active) setRemote(version);
      })
      .catch(() => {
        if (active) {
          setRemote(null);
          setError(t("Could not load the saved version. Your text is safe. Try again."));
        }
      })
      .finally(() => {
        if (active) setPending(false);
      });
    return () => {
      active = false;
      request.abort();
    };
  }, [open, attempt]);

  async function choose(which: "local" | "remote") {
    if (
      !remote ||
      (remote.unavailable && which === "remote") ||
      pending ||
      decision.current ||
      (which === "local" && readOnly)
    )
      return;
    const request = controller.current;
    if (!request || request.signal.aborted) return;
    decision.current = true;
    setResolving(true);
    setPending(true);
    setError(undefined);
    try {
      await preparer.current?.();
      if (request.signal.aborted) return;
      const current = await reader.current(request.signal);
      if (request.signal.aborted) return;
      const currentLocal = typeof localReader.current === "function" ? localReader.current() : localReader.current;
      if (
        currentLocal.token !== displayedLocal?.token ||
        currentLocal.markdown !== displayedLocal?.markdown ||
        currentLocal.title !== displayedLocal?.title
      ) {
        setLocalSnapshot(currentLocal);
        setRemote(current);
        setError(t("Your draft changed. Compare the updated text and choose again."));
        return;
      }
      if (
        current.token !== remote.token ||
        current.markdown !== remote.markdown ||
        current.title !== remote.title ||
        current.unavailable !== remote.unavailable
      ) {
        setRemote(current);
        setError(t("The saved version changed. Compare the updated text and choose again."));
        return;
      }
      if (which === "local" && !writable.current) throw new Error("READ_ONLY");
      await (which === "local"
        ? onChooseLocal(current.source, request.signal)
        : onChooseRemote(current.source, request.signal));
    } catch {
      if (!request.signal.aborted) {
        setRemote(null);
        setError(t("Could not resolve the conflict. Your text is safe. Try again."));
      }
    } finally {
      decision.current = false;
      if (!request.signal.aborted) {
        setPending(false);
        setResolving(false);
      }
    }
  }

  const remoteLabel = t("Saved version");
  return (
    <>
      {!open && (
        <div className="flex flex-wrap items-center gap-2 text-sm" role="status">
          <p>{t("Conflict unresolved. Your draft is unchanged.")}</p>
          <Button variant="outline" onClick={() => setOpen(true)}>
            {t("Compare versions")}
          </Button>
        </div>
      )}
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogContent
          className="max-h-[calc(100dvh-2rem)] overflow-y-auto data-[size=default]:max-w-3xl data-[size=default]:sm:max-w-3xl"
          onEscapeKeyDown={(event) => {
            event.preventDefault();
            if (!resolving) setOpen(false);
          }}
        >
          <AlertDialogHeader className="place-items-start pr-10 text-left">
            <AlertDialogTitle>{t("This note has changed")}</AlertDialogTitle>
            <AlertDialogDescription>
              {remote?.unavailable
                ? t("Save your draft as a separate note.")
                : t("Choose which version to keep. The other text will remain in history.")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogCancel variant="ghost" size="icon" className="absolute top-2 right-2" disabled={resolving}>
            <XIcon />
            <span className="sr-only">{t("Resolve later")}</span>
          </AlertDialogCancel>
          <Tabs value={tab} onValueChange={setTab} className="gap-3">
            <TabsList variant="line" className="w-full justify-start md:hidden" aria-label={t("Note versions")}>
              <TabsTrigger value="local">{t("My version")}</TabsTrigger>
              <TabsTrigger value="remote">{remoteLabel}</TabsTrigger>
            </TabsList>
            <div className="grid min-w-0 overflow-hidden rounded-lg border bg-muted/20 md:grid-cols-2 md:divide-x">
              <TabsContent
                value="local"
                forceMount
                className="min-w-0 p-4 data-[state=inactive]:hidden md:data-[state=inactive]:block"
              >
                <p className="mb-3 hidden text-xs font-medium text-muted-foreground md:block">{t("Local version")}</p>
                {displayedLocal?.title !== undefined && (
                  <p className="mb-3 break-words text-sm font-medium whitespace-pre-wrap">
                    {displayedLocal.title || t("Untitled")}
                  </p>
                )}
                <Textarea
                  readOnly
                  aria-label={t("Local version text")}
                  value={displayedLocal?.markdown ?? ""}
                  rows={8}
                  className="min-h-32 max-h-64 resize-none rounded-none border-0 bg-transparent p-0 leading-relaxed shadow-none focus-visible:focus-indicator md:min-h-48 dark:bg-transparent"
                />
              </TabsContent>
              <TabsContent
                value="remote"
                forceMount
                className="min-w-0 p-4 data-[state=inactive]:hidden md:data-[state=inactive]:block"
              >
                <p className="mb-3 hidden text-xs font-medium text-muted-foreground md:block">{remoteLabel}</p>
                {remote?.title !== undefined && (
                  <p className="mb-3 break-words text-sm font-medium whitespace-pre-wrap">
                    {remote.title || t("Untitled")}
                  </p>
                )}
                {remote ? (
                  remote.unavailable ? (
                    <p>{t("The note was deleted or moved. Your draft is still on this device.")}</p>
                  ) : (
                    <Textarea
                      readOnly
                      aria-label={t("Saved version text")}
                      value={remote.markdown}
                      rows={8}
                      className="min-h-32 max-h-64 resize-none rounded-none border-0 bg-transparent p-0 leading-relaxed shadow-none focus-visible:focus-indicator md:min-h-48 dark:bg-transparent"
                    />
                  )
                ) : (
                  <p role="status">{pending ? t("Loading saved version…") : t("Saved version unavailable.")}</p>
                )}
              </TabsContent>
            </div>
          </Tabs>
          {error && (
            <p className="text-sm text-destructive" role="alert">
              {error}
            </p>
          )}
          {(!remote || remote.unavailable) && !pending && (
            <Button variant="outline" onClick={() => setAttempt((value) => value + 1)}>
              {t("Retry")}
            </Button>
          )}
          <AlertDialogFooter className="grid grid-cols-1 border-t-0 pt-0 md:grid-cols-2 sm:[&>*]:w-full">
            <Button
              variant={tab === "local" ? "default" : "outline"}
              className={tab === "local" || remote?.unavailable ? "" : "hidden md:inline-flex"}
              disabled={pending || !remote || readOnly}
              onClick={() => void choose("local")}
            >
              {remote?.unavailable ? t("Save a copy") : t("Keep my version")}
            </Button>
            <Button
              variant={tab === "remote" ? "default" : "outline"}
              className={tab === "remote" ? "" : "hidden md:inline-flex"}
              disabled={pending || !remote || remote.unavailable}
              onClick={() => void choose("remote")}
            >
              {t("Keep saved version")}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
