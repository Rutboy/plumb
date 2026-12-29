import { extractUniqueHashtags } from "./lib/hashtags";
import { rewriteWikiTitle } from "./lib/connections-rename";
import { findWikiLinks, normalizeWikiLinkTarget } from "./lib/wiki-links";
import type { Mutation, Note, WikiBinding, WikiRenameSave } from "./model";

type Draft = Pick<Note, "title" | "markdown" | "wikiBindings">;
type Save = (
  change: Extract<Mutation, { kind: "saveNote" }>,
  previousTitle: string,
  taskIds?: string[],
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
  private taskIds?: string[];
  private committedIds?: string[];
  private revision: number;
  private conflicted = false;
  private timer?: ReturnType<typeof setTimeout>;
  private deadline?: ReturnType<typeof setTimeout>;
  private writing?: Promise<boolean>;

  constructor(
    private readonly id: string,
    note: Pick<Note, "title" | "markdown" | "revision" | "wikiBindings" | "checklist">,
    private readonly save: Save,
    private readonly onStatus: (status: SaveStatus) => void,
    private readonly onSaved: (draft: Draft, revision: number, rename?: WikiRenameSave, current?: Draft) => void,
    private readonly pending?: (draft?: Draft) => void,
  ) {
    this.taskIds = this.committedIds = note.checklist?.map(({ id }) => id);
    this.revision = note.revision;
    this.committed = this.draft = {
      title: note.title,
      markdown: note.markdown,
      ...(note.wikiBindings ? { wikiBindings: note.wikiBindings } : {}),
    };
  }

  private get dirty() {
    return (
      (this.taskIds !== this.committedIds &&
        (this.taskIds?.length !== this.committedIds?.length ||
          this.taskIds?.some((id, i) => id !== this.committedIds?.[i]))) ||
      this.draft.title !== this.committed.title ||
      this.draft.markdown !== this.committed.markdown ||
      !wikiBindingsEqual(this.draft.wikiBindings, this.committed.wikiBindings)
    );
  }

  change(patch: Partial<Draft>, taskIds = this.taskIds) {
    this.taskIds = taskIds;
    this.draft = { ...this.draft, ...patch };
    if (this.conflicted) {
      this.pending?.(this.draft);
      return;
    }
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

  get currentDraft() {
    return this.draft;
  }

  restoredChecklist(note: Note) {
    this.taskIds = this.committedIds = note.checklist?.map(({ id }) => id);
  }

  pauseForConflict() {
    this.cancelTimers();
    this.conflicted = true;
    this.pending?.(this.draft);
  }

  // An external transaction may replace a clean base, never queued input.
  acceptVersion(note: Note, expected?: Draft) {
    if (
      this.writing ||
      (expected ? expected !== this.draft : this.dirty || this.conflicted || note.revision <= this.revision)
    )
      return false;
    this.cancelTimers();
    this.conflicted = false;
    this.revision = note.revision;
    this.taskIds = this.committedIds = note.checklist?.map(({ id }) => id);
    this.committed = this.draft = { title: note.title, markdown: note.markdown, wikiBindings: note.wikiBindings };
    this.pending?.();
    this.onStatus("saved");
    return true;
  }

  private cancelTimers() {
    clearTimeout(this.timer);
    clearTimeout(this.deadline);
    this.deadline = undefined;
  }

  async flush(): Promise<boolean> {
    this.cancelTimers();
    if (this.conflicted) return false;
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
    const taskIds = this.taskIds;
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
        ...(taskIds ? [taskIds] : []),
      );
      this.committedIds = taskIds;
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
