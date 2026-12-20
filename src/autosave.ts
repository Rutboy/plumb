import { extractUniqueHashtags } from "./lib/hashtags";
import { rewriteWikiTitle } from "./lib/connections-rename";
import { findWikiLinks, normalizeWikiLinkTarget } from "./lib/wiki-links";
import type { Mutation, Note, WikiBinding, WikiRenameSave } from "./model";

type Draft = Pick<Note, "title" | "markdown" | "wikiBindings">;
type Save = (
  change: Extract<Mutation, { kind: "saveNote" }>,
  previousTitle: string,
) => Promise<number | WikiRenameSave>;
export type SaveStatus = "saved" | "saving" | "error";

export function wikiBindingsEqual(left: readonly WikiBinding[] = [], right: readonly WikiBinding[] = []) {
  return (
    left.length === right.length &&
    left.every(
      (binding, index) => binding.ordinal === right[index]?.ordinal && binding.targetId === right[index]?.targetId,
    )
  );
}

export function noteProjections(markdown: string) {
  return {
    tags: extractUniqueHashtags(markdown).map((reference) => reference.normalized),
    links: [
      ...new Set(
        findWikiLinks(markdown)
          .map((reference) => normalizeWikiLinkTarget(reference.target))
          .filter(Boolean),
      ),
    ],
  };
}

export class Autosave {
  private committed: Draft;
  private draft: Draft;
  private revision: number;
  private timer?: ReturnType<typeof setTimeout>;
  private deadline?: ReturnType<typeof setTimeout>;
  private writing?: Promise<boolean>;

  constructor(
    private readonly id: string,
    note: Pick<Note, "title" | "markdown" | "revision" | "wikiBindings">,
    private readonly save: Save,
    private readonly onStatus: (status: SaveStatus) => void,
    private readonly onSaved: (draft: Draft, revision: number, rename?: WikiRenameSave, current?: Draft) => void,
    private readonly pending?: (draft?: Draft) => void,
  ) {
    this.revision = note.revision;
    this.committed = this.draft = {
      title: note.title,
      markdown: note.markdown,
      ...(note.wikiBindings ? { wikiBindings: note.wikiBindings } : {}),
    };
  }

  private get dirty() {
    return (
      this.draft.title !== this.committed.title ||
      this.draft.markdown !== this.committed.markdown ||
      !wikiBindingsEqual(this.draft.wikiBindings, this.committed.wikiBindings)
    );
  }

  change(patch: Partial<Draft>) {
    this.draft = { ...this.draft, ...patch };
    if (!this.dirty && !this.writing) {
      this.cancelTimers();
      this.pending?.();
      this.onStatus("saved");
      return;
    }
    this.pending?.(this.draft);
    this.onStatus("saving");
    this.deadline ??= setTimeout(() => void this.flush(), 500);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      void this.flush();
    }, 180);
  }

  private cancelTimers() {
    clearTimeout(this.timer);
    clearTimeout(this.deadline);
    this.deadline = undefined;
  }

  async flush(): Promise<boolean> {
    this.cancelTimers();
    if (this.writing) {
      if (!(await this.writing)) return false;
      return this.dirty ? this.flush() : true;
    }
    if (!this.dirty) return true;
    this.writing = this.commit();
    const saved = await this.writing;
    this.writing = undefined;
    return saved && (!this.dirty || (await this.flush()));
  }

  private async commit(): Promise<boolean> {
    const draft = this.draft;
    this.onStatus("saving");
    try {
      const result = await this.save(
        {
          kind: "saveNote",
          id: this.id,
          revision: this.revision,
          ...draft,
          ...noteProjections(draft.markdown),
        },
        this.committed.title,
      );
      const rename = typeof result === "number" ? undefined : result;
      this.revision = typeof result === "number" ? result : result.revision;
      this.committed = rename ? { ...draft, markdown: rename.markdown } : draft;
      if (rename) {
        this.draft =
          this.draft === draft
            ? this.committed
            : {
                ...this.draft,
                markdown: rewriteWikiTitle(this.draft.markdown, this.draft.wikiBindings, this.id, rename.wikiTarget),
              };
        this.onSaved(this.committed, this.revision, rename, this.draft);
      } else {
        this.onSaved(this.committed, this.revision);
      }
      this.pending?.(this.dirty ? this.draft : undefined);
      this.onStatus(this.dirty ? "saving" : "saved");
      return true;
    } catch {
      this.onStatus("error");
      return false;
    }
  }
}
