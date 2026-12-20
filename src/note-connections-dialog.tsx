import { useRef, useState } from "react";
import { ArrowUpRight } from "lucide-react";
import { Button } from "./components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./components/ui/dialog";
import type { Translate } from "./i18n";
import type { WikiLinkOccurrence } from "./lib/wiki-links";

export function connectionExcerpt(content: string, link: WikiLinkOccurrence) {
  // KakDela lib/note-connections.ts:310–313 limits context to the surrounding line.
  const lineStart = content.lastIndexOf("\n", link.from - 1) + 1;
  const lineEnd = content.indexOf("\n", link.to);
  return {
    ordinal: link.ordinal,
    before: content.slice(Math.max(lineStart, link.from - 180), link.from),
    label: link.alias ?? link.target,
    after: content.slice(link.to, lineEnd < 0 ? link.to + 180 : Math.min(lineEnd, link.to + 180)),
  };
}

type Backlink = {
  id: string;
  title: string;
  references: ReturnType<typeof connectionExcerpt>[];
};
type Outgoing = { ordinal: number; label: string; follow?: () => void };
const PAGE_SIZE = 40;

/** KakDela components/note-connections-dialog.tsx, backed by Plumb's local notes. */
export function NoteConnectionsDialog({
  backlinks,
  outgoing,
  onOpen,
  onClose,
  restoreFocus,
  t,
}: {
  backlinks: Backlink[];
  outgoing: Outgoing[];
  onOpen(id: string, ordinal?: number): void;
  onClose(): void;
  restoreFocus(): void;
  t: Translate;
}) {
  const [limit, setLimit] = useState(PAGE_SIZE);
  const navigating = useRef(false);
  const page = backlinks.slice(0, limit);
  function navigate(action: () => void) {
    navigating.current = true;
    onClose();
    action();
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        className="max-h-[85dvh] overflow-y-auto sm:max-w-xl"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (!navigating.current) restoreFocus();
        }}
      >
        <DialogHeader>
          <DialogTitle>{t("Connections")}</DialogTitle>
          <DialogDescription>{t("Saved links to this note and their context.")}</DialogDescription>
        </DialogHeader>
        <div className="space-y-6">
          <section aria-label={t("Backlinks")} className="space-y-4">
            <h2 className="text-sm font-medium">
              {t("Links to this note")}
              {page.length ? ` · ${page.length}` : ""}
            </h2>
            {page.length === 0 && (
              <p className="text-sm text-muted-foreground">
                {t("No backlinks yet. Link to this note from another note or journal entry.")}
              </p>
            )}
            {page.map((entry) => (
              <div key={entry.id} className="space-y-2">
                <button
                  type="button"
                  onClick={() => navigate(() => onOpen(entry.id))}
                  className="inline-flex min-h-control items-center gap-2 text-sm font-medium underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring"
                >
                  {entry.title}
                  <ArrowUpRight size={16} aria-hidden="true" />
                </button>
                <ul className="space-y-2">
                  {entry.references.map((reference) => (
                    <li key={reference.ordinal}>
                      <button
                        type="button"
                        onClick={() => navigate(() => onOpen(entry.id, reference.ordinal))}
                        className="block min-h-control w-full rounded-md p-2 text-left text-sm leading-relaxed hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
                      >
                        {reference.before}
                        <mark className="bg-accent text-accent-foreground">{reference.label}</mark>
                        {reference.after}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
            {page.length < backlinks.length && (
              <Button variant="outline" onClick={() => setLimit((value) => value + PAGE_SIZE)}>
                {t("Show more")}
              </Button>
            )}
          </section>
          {outgoing.length > 0 && (
            <section aria-label={t("Outgoing links")} className="space-y-2">
              <h2 className="text-sm font-medium">{t("Links from this note")}</h2>
              <ul className="space-y-1">
                {outgoing.map((item) => (
                  <li key={item.ordinal}>
                    {item.follow ? (
                      <button
                        type="button"
                        onClick={() => navigate(item.follow!)}
                        className="inline-block min-h-control py-3 text-sm underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring"
                      >
                        {item.label}
                      </button>
                    ) : (
                      <span className="inline-block py-2 text-sm text-muted-foreground">
                        {t("{link} — unresolved link").replace("{link}", () => item.label)}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
