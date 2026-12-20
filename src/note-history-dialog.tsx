import { useCallback, useEffect, useRef, useState } from "react";
import { XIcon } from "lucide-react";
import { MarkdownEditor } from "./components/markdown-editor";
import { Button } from "./components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "./components/ui/alert-dialog";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "./components/ui/dialog";
import type { Translate } from "./i18n";
import { KakDelaEditor } from "./lib/editor/kakdela-editor";
import { prepareMarkdownForMilkdown } from "./lib/editor/markdown-compat";
import {
  configureReliableImageBlockSchema,
  configureReliableImageClipboardSchema,
} from "./lib/editor/milkdown-reliability";
import { attachmentUrl, local } from "./platform";
import type { HistoryPage, Language, Version } from "./model";

/** KakDela components/note-history-dialog.tsx, with local revisions and a readonly preview. */
export function NoteHistoryDialog({
  t,
  language,
  workspace,
  noteId,
  current,
  journal,
  readonly,
  close,
  restore,
}: {
  t: Translate;
  language: Language;
  workspace: string;
  noteId: string;
  current: { title: string | null; markdown: string };
  journal: boolean;
  readonly: boolean;
  close(): void;
  restore(version: Version): Promise<boolean>;
}) {
  const [page, setPage] = useState<HistoryPage>({ revisions: [], nextCursor: null });
  const [loadingPage, setLoadingPage] = useState(true);
  const [pageError, setPageError] = useState(false);
  const [viewing, setViewing] = useState<{ revision: number; snapshot?: Version; failed?: boolean }>();
  const [confirm, setConfirm] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [restoreError, setRestoreError] = useState(false);
  const pageRequest = useRef<AbortController>(null);
  const previewRequest = useRef<AbortController>(null);
  const restoreTrigger = useRef<HTMLButtonElement>(null);
  const version = viewing?.snapshot;
  const date = new Intl.DateTimeFormat(language, {
    day: "numeric",
    month: "long",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const label = version ? date.format(new Date(version.updatedAt)) : t("Current version");
  const preview = version ?? current;
  const previewTitle = journal && preview.title === "" ? null : preview.title;

  const loadPage = useCallback(
    async (before: number | null, signal: AbortSignal) => {
      setLoadingPage(true);
      setPageError(false);
      try {
        const next = await local.historyPage(workspace, noteId, before);
        if (!signal.aborted)
          setPage((previous) => {
            if (before === null) return next;
            const seen = new Set(previous.revisions.map(({ revision }) => revision));
            return {
              revisions: [...previous.revisions, ...next.revisions.filter(({ revision }) => !seen.has(revision))],
              nextCursor: next.nextCursor,
            };
          });
      } catch {
        if (!signal.aborted) setPageError(true);
      } finally {
        if (!signal.aborted) setLoadingPage(false);
      }
    },
    [workspace, noteId],
  );

  useEffect(() => {
    const request = new AbortController();
    pageRequest.current = request;
    void loadPage(null, request.signal);
    return () => {
      pageRequest.current?.abort();
      previewRequest.current?.abort();
    };
  }, [loadPage]);

  function more() {
    if (loadingPage) return;
    pageRequest.current?.abort();
    const request = new AbortController();
    pageRequest.current = request;
    void loadPage(page.nextCursor, request.signal);
  }

  async function choose(revision?: number) {
    previewRequest.current?.abort();
    setRestoreError(false);
    if (revision === undefined) {
      setViewing(undefined);
      return;
    }
    const request = new AbortController();
    previewRequest.current = request;
    setViewing({ revision });
    try {
      const snapshot = await local.historySnapshot(workspace, noteId, revision);
      if (!request.signal.aborted) setViewing({ revision, snapshot });
    } catch {
      if (!request.signal.aborted) setViewing({ revision, failed: true });
    }
  }

  async function restoreSelected() {
    if (!version || restoring) return;
    setRestoring(true);
    setRestoreError(false);
    const restored = await restore(version);
    if (restored) close();
    else {
      setRestoring(false);
      setConfirm(false);
      setRestoreError(true);
    }
  }

  return (
    <>
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open && !restoring) close();
        }}
      >
        <DialogContent
          className="top-0 left-0 flex h-dvh max-h-dvh w-screen max-w-none translate-x-0 translate-y-0 flex-col gap-4 rounded-none p-4 sm:top-1/2 sm:left-1/2 sm:h-[min(48rem,90dvh)] sm:max-h-[calc(100dvh-2rem)] sm:w-[calc(100vw-2rem)] sm:max-w-4xl sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-xl"
          showCloseButton={false}
          onCloseAutoFocus={(event) => event.preventDefault()}
        >
          <DialogHeader className="pr-8">
            <DialogTitle>{t("Version history")}</DialogTitle>
            <DialogDescription>{t("Saved versions of this note.")}</DialogDescription>
          </DialogHeader>
          <DialogClose asChild>
            <Button variant="ghost" size="icon" className="absolute top-2 right-2" disabled={restoring}>
              <XIcon aria-hidden="true" />
              <span className="sr-only">{t("Close")}</span>
            </Button>
          </DialogClose>
          {restoreError && (
            <p role="alert" className="text-sm text-destructive">
              {t("Could not restore version")}
            </p>
          )}
          <div className="flex min-h-0 flex-1 flex-col gap-4 sm:flex-row">
            <nav
              aria-label={t("Note versions")}
              className="max-h-40 shrink-0 overflow-y-auto border-b pb-3 sm:max-h-none sm:w-52 sm:border-r sm:border-b-0 sm:pr-3"
            >
              <Button
                variant={viewing ? "ghost" : "secondary"}
                aria-pressed={!viewing}
                className="mb-3 w-full justify-start"
                disabled={restoring}
                onClick={() => void choose()}
              >
                {t("Current version")}
              </Button>
              <div className="space-y-1">
                {page.revisions.map((item) => (
                  <Button
                    key={item.revision}
                    variant={viewing?.revision === item.revision ? "secondary" : "ghost"}
                    className="w-full justify-start"
                    disabled={restoring}
                    aria-pressed={viewing?.revision === item.revision}
                    onClick={() => void choose(item.revision)}
                  >
                    {date.format(new Date(item.updatedAt))}
                  </Button>
                ))}
              </div>
              {loadingPage && (
                <p role="status" className="py-3 text-sm text-muted-foreground">
                  {t("Loading versions…")}
                </p>
              )}
              {pageError && (
                <p role="alert" className="py-3 text-sm text-destructive">
                  {t("Could not load version history")}
                </p>
              )}
              {!loadingPage && page.revisions.length === 0 && !pageError && (
                <p className="py-3 text-sm text-muted-foreground">
                  {t("No saved versions yet. They will appear after the note changes.")}
                </p>
              )}
              {page.nextCursor !== null && !pageError && (
                <Button variant="ghost" className="w-full" disabled={loadingPage || restoring} onClick={more}>
                  {t("Show more")}
                </Button>
              )}
              {pageError && (
                <Button variant="outline" disabled={loadingPage || restoring} onClick={more}>
                  {t("Retry")}
                </Button>
              )}
            </nav>
            <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-4">
              <section
                aria-label={t("Version preview")}
                className="note-history-preview min-h-0 min-w-0 flex-1 overflow-auto break-words"
              >
                {viewing && !version ? (
                  viewing.failed ? (
                    <>
                      <p role="alert" className="text-sm text-destructive">
                        {t("Could not load version")}
                      </p>
                      <Button variant="outline" onClick={() => void choose(viewing.revision)}>
                        {t("Retry")}
                      </Button>
                    </>
                  ) : (
                    <p role="status">{t("Loading version…")}</p>
                  )
                ) : (
                  <>
                    <p className="mb-3 text-sm text-muted-foreground">{label}</p>
                    {previewTitle !== null && (
                      <h2 className="mb-4 text-xl font-semibold">{previewTitle || t("Untitled")}</h2>
                    )}
                    <HistoryPreview
                      key={version?.revision ?? "current"}
                      markdown={preview.markdown}
                      label={t("Version preview")}
                    />
                  </>
                )}
              </section>
              {version && !readonly && (
                <Button ref={restoreTrigger} disabled={restoring} onClick={() => setConfirm(true)}>
                  {t("Restore this version")}
                </Button>
              )}
            </div>
          </div>
        </DialogContent>
      </Dialog>
      <AlertDialog
        open={confirm}
        onOpenChange={(open) => {
          if (!restoring) setConfirm(open);
        }}
      >
        <AlertDialogContent
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            restoreTrigger.current?.focus({ preventScroll: true });
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>{t("Restore this version?")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("The current version stays in history so you can return to it.")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={restoring}>{t("Cancel")}</AlertDialogCancel>
            <AlertDialogAction
              disabled={restoring}
              onClick={(event) => {
                event.preventDefault();
                void restoreSelected();
              }}
            >
              {t("Restore")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

function HistoryPreview({ markdown, label }: { markdown: string; label: string }) {
  const [failed, setFailed] = useState(false);
  if (failed) return <pre className="version-preview">{markdown}</pre>;
  return (
    <MarkdownEditor
      initialValue={markdown}
      readOnly
      label={label}
      create={(root, _persistence, experience) => ({
        instance: new KakDelaEditor({
          root,
          experience,
          initialValue: prepareMarkdownForMilkdown(markdown),
          viewOnly: true,
          configure(ctx) {
            configureReliableImageClipboardSchema(ctx);
            configureReliableImageBlockSchema(ctx);
          },
          images: {
            enabled: true,
            canCreate: () => false,
            async upload() {
              return null;
            },
            proxyDomURL: (url) => attachmentUrl(url, "image").catch(() => ""),
          },
        }),
        dispose() {},
      })}
      onChange={() => {}}
      onReady={() => {}}
      onError={() => setFailed(true)}
      onDestroy={() => {}}
    />
  );
}
