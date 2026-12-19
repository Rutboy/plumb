import { extractUniqueHashtags } from "./lib/hashtags";
import { findWikiLinks, normalizeWikiLinkTarget } from "./lib/wiki-links";
import type { Mutation, Note } from "./model";

type Draft = Pick<Note, "title" | "markdown">;
type Save = (change: Extract<Mutation, { kind: "saveNote" }>) => Promise<number>;
export type SaveStatus = "saved" | "saving" | "error";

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
  private writing?: Promise<boolean>;

  constructor(
    private readonly id: string,
    note: Pick<Note, "title" | "markdown" | "revision">,
    private readonly save: Save,
    private readonly onStatus: (status: SaveStatus) => void,
    private readonly onSaved: (draft: Draft, revision: number) => void,
  ) {
    this.revision = note.revision;
    this.committed = this.draft = { title: note.title, markdown: note.markdown };
  }

  private get dirty() {
    return this.draft.title !== this.committed.title || this.draft.markdown !== this.committed.markdown;
  }

  change(patch: Partial<Draft>) {
    this.draft = { ...this.draft, ...patch };
    if (!this.dirty && !this.writing) {
      this.onStatus("saved");
      return;
    }
    this.onStatus("saving");
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      void this.flush();
    }, 180);
  }

  async flush(): Promise<boolean> {
    clearTimeout(this.timer);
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
      this.revision = await this.save({
        kind: "saveNote",
        id: this.id,
        revision: this.revision,
        ...draft,
        ...noteProjections(draft.markdown),
      });
      this.committed = draft;
      this.onSaved(draft, this.revision);
      this.onStatus(this.dirty ? "saving" : "saved");
      return true;
    } catch {
      this.onStatus("error");
      return false;
    }
  }
}
