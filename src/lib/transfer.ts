import { z } from "zod";
import { noteProjections } from "@/autosave";
import type { Attachment, Area, Folder, Named, Note, WikiBinding } from "@/model";
import { dateKeySchema } from "./date";
import { findWikiLinks, normalizeWikiLinkTarget as key, formatWikiLink } from "./wiki-links";
import { localWikiTargets } from "./editor/wiki-note-targets";
import { resolveInternalNoteLink } from "./internal-note-links";
import { projectMarkdown, relativePath, resolvePath } from "./transfer-markdown";

export type BodyRange = { offset: number; length: number };
export type BodyStore = {
  limit?: number;
  read: (range: BodyRange) => Promise<string>;
  write: (text: string) => Promise<BodyRange>;
};
type SourceDates = { createdAt?: string | null; modifiedAt?: string | null };
type CatalogNote = Note & SourceDates & { body?: BodyRange };
async function content(record: { markdown: string; body?: BodyRange }, store?: BodyStore) {
  if (!record.body) return record.markdown;
  if (!store) throw new Error("missing text session");
  return store.read(record.body);
}
export type Library = {
  spaces: (Named & { notes: CatalogNote[]; folders: Folder[] })[];
  assets: (Attachment & { sha256?: string | null })[];
};
export type Entry = {
  path: string;
  text?: string;
  body?: BodyRange;
  nonblank?: boolean;
  asset?: Attachment;
  issue?: "encoding" | "size" | "damaged";
  note?: boolean;
};
export type Selection = { operation: string; entries: Entry[]; archive: boolean; paged?: boolean };
type Issue = {
  path: string;
  reason:
    | "onDemand"
    | "previewFailed"
    | "previewSize"
    | "assetSize"
    | "encoding"
    | "size"
    | "damaged"
    | "date"
    | "name"
    | "link"
    | "missing"
    | "unsupported"
    | "excluded"
    | "ambiguous"
    | "anchor"
    | "escaped"
    | "unused"
    | "empty";
};
const segment = z
  .string()
  .min(1)
  .max(200)
  .refine((s) => !!s.trim() && !/[/\\\p{Cc}]/u.test(s) && s !== "." && s !== "..");
function sourceInstant(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length !== 24 || value.startsWith("0000")) return;
  const date = new Date(value);
  if (Number.isFinite(date.getTime()) && date.toISOString() === value) return value;
}
const sourceDate = z.unknown().transform(sourceInstant).optional();
const metadata = z.object({
  title: z.string().max(200),
  day: dateKeySchema.nullable(),
  area: z.enum(["notes", "archive", "templates"]),
  folder: z.array(segment),
  wiki: z.array(z.tuple([z.number().int().nonnegative(), z.string().max(1024).nullable(), z.string()])),
  createdAt: sourceDate,
  modifiedAt: sourceDate,
});
const manifest = z.object({
  version: z.union([z.literal(1), z.literal(2)]),
  notes: z.record(z.string(), metadata),
  spaces: z.record(z.string(), z.string().max(200)),
  names: z.record(z.string(), z.string().max(440)).optional(),
});
type Meta = z.output<typeof metadata>;
type Source = Meta & { path: string; space: string; markdown: string; body?: BodyRange; nonblank?: boolean };
const byPath = (a: Entry, b: Entry) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

export function inspect(selection: Selection) {
  const raw = selection.archive ? selection.entries.find((e) => e.path === "plumb.json")?.text : undefined;
  const index = raw === undefined ? undefined : manifest.parse(JSON.parse(raw));
  if (index && index.version !== (selection.paged ? 2 : 1)) throw new Error("archive profile");
  const pages = new Set(["plumb.json"]);
  if (selection.paged) {
    if (!index) throw new Error("manifest");
    const parts = selection.entries.filter((e) => /^plumb\/\d+\.json$/.test(e.path));
    for (const [i, entry] of parts.entries()) {
      if (entry.path !== "plumb/" + (i + 1) + ".json" || !entry.text) throw new Error("manifest");
      pages.add(entry.path);
      const part = manifest.parse(JSON.parse(entry.text));
      if (part.version !== 2) throw new Error("page version");
      for (const field of ["notes", "spaces", "names"] as const) {
        const into = (index[field] ??= {});
        for (const [key, value] of Object.entries(part[field] ?? {})) {
          if (Object.hasOwn(into, key)) throw new Error("duplicate manifest key");
          Object.defineProperty(into, key, { value, enumerable: true });
        }
      }
    }
  }
  const notes: Source[] = [],
    issues: Issue[] = [];
  const spaces = new Map<string, string>();
  let found = 0,
    skipped = 0;
  const names: Record<string, string> = {};
  for (const entry of [...selection.entries].sort(byPath)) {
    const { path, text, issue } = entry;
    if (pages.has(path) && index) continue;
    if (entry.asset) {
      const name = index?.names?.[path];
      if (name) names[entry.asset.id] = name;
      continue;
    }
    if (entry.note || text !== undefined) found++;
    if (issue && selection.paged) throw new Error("incomplete archive");
    if (issue) {
      if (!entry.note) {
        issues.push({ path, reason: issue === "size" ? "assetSize" : issue });
        continue;
      }
      skipped++;
      issues.push({ path, reason: issue });
      continue;
    }
    if (text === undefined) {
      issues.push({ path, reason: "unsupported" });
      continue;
    }
    const markdown = /\.txt$/i.test(path) ? text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n") : text;
    // Keep intentionally empty notes on Plumb round trips.
    if (!index && !markdown.trim()) {
      skipped++;
      issues.push({ path, reason: "empty" });
      continue;
    }
    if (!index && /(^|\/)(?:__MACOSX|\.obsidian|\.git)\//i.test(path)) {
      skipped++;
      issues.push({ path, reason: "unsupported" });
      continue;
    }
    const folder = path.split("/");
    const base = folder.pop()!.replace(/\.(?:md|markdown|txt)$/i, "");
    const multi =
      selection.archive && folder[0] === "spaces" && ["notes", "journal", "archive", "templates"].includes(folder[2]);
    const space = multi ? folder.splice(0, 2)[1] : "";
    const meta = index?.notes[path];
    if (index && !meta) throw new Error("manifest");
    if (
      !selection.paged &&
      meta &&
      (meta.folder.length > 64 || meta.wiki.some(([, , original]) => original.length > 2048))
    )
      throw new Error("legacy metadata");
    if (selection.archive && folder[0] === "notes") folder.shift();
    const day = meta ? meta.day : /^\d{4}-\d{2}-\d{2}$/.test(base) ? dateKeySchema.safeParse(base).data : null;
    if (day === undefined) {
      skipped++;
      issues.push({ path, reason: "date" });
      continue;
    }
    if (!meta && !day && (!base.trim() || base.length > 200 || folder.some((f) => !segment.safeParse(f).success))) {
      skipped++;
      issues.push({ path, reason: "name" });
      continue;
    }
    if (selection.paged && !Object.hasOwn(index!.spaces, space)) throw new Error("workspace");
    spaces.set(space, index?.spaces[space] ?? space);
    notes.push({
      path,
      space,
      markdown,
      body: entry.body,
      nonblank: entry.nonblank,
      ...(meta ?? { day, title: day ? "" : base, area: "notes" as const, folder: day ? [] : folder, wiki: [] }),
    });
  }
  if (!notes.length) for (const e of selection.entries) if (e.asset) issues.push(unusedResource(e.path, e.asset));
  if (index && notes.length !== Object.keys(index.notes).length) throw new Error("manifest");
  if (selection.paged && index) {
    const assets = new Set(selection.entries.filter((e) => e.asset).map((e) => e.path));
    if (Object.keys(index.names ?? {}).some((path) => !assets.has(path))) throw new Error("missing original");
    for (const note of notes)
      for (const [, path] of note.wiki)
        if (path !== null && !Object.hasOwn(index.notes, path)) throw new Error("missing wiki destination");
  }
  return { selection, notes, issues, spaces, found, skipped, names };
}
function unusedResource(path: string, asset: Attachment): Issue {
  return { path, reason: asset.kind === "file" && !/^files\/\d+\//.test(path) ? "unsupported" : "unused" };
}
export type Preview = ReturnType<typeof inspect>;
export type Mapping = Map<string, { id: string; name?: string }>;
export function conflicts(preview: Preview, mapping: Mapping, library: Library) {
  const days = new Set(
    library.spaces.flatMap((s) => s.notes.filter((n) => n.day && !n.deletedAt).map((n) => s.id + n.day)),
  );
  const append = new Set<string>();
  for (const note of preview.notes) {
    const dst = mapping.get(note.space);
    if (!note.day || !dst) continue;
    const k = dst.id + note.day;
    if (days.has(k) && (note.nonblank ?? note.markdown.trim())) append.add(k);
    days.add(k);
  }
  return append.size;
}
type RecordInput = SourceDates & {
  workspace: string;
  id: string;
  revision: number | null;
  title: string;
  day: string | null;
  markdown: string;
  folder: string[];
  area: Area;
  wikiBindings: WikiBinding[];
};
// KakDela lib/note-import.ts. Existing whitespace is part of the note.
const divider = "\n\n---\n\n";
export function appendImportedMarkdown(current: string, incoming: string) {
  if (!incoming.trim()) return current;
  return current + (current.trim() ? divider : "") + incoming;
}
export type Progress = (done: number, total: number) => Promise<void>;
const noop = async () => {};
export async function planImport(
  preview: Preview,
  mapping: Mapping,
  library: Library,
  progress: Progress = noop,
  bodies?: BodyStore,
) {
  const issues = [...preview.issues],
    targets = new Map<string, RecordInput>(),
    days = new Map<string, RecordInput>();
  const used = new Map<string, Attachment>(),
    spaces: Record<string, string> = {};
  const entries = new Map(preview.selection.entries.map((e) => [e.path.normalize("NFC"), e]));
  const groups = new Map<RecordInput, Source[]>();
  let selected = 0;
  const existingDays = new Map(
    library.spaces.flatMap((s) =>
      s.notes.filter((n) => !!n.day && !n.deletedAt).map((n) => [s.id + n.day, n] as const),
    ),
  );
  const lookup = new Map<string, Source[]>();
  function wikiKey(space: string, title: string) {
    return space + "\0" + key(title);
  }
  let skipped = preview.skipped;
  for (const source of preview.notes) {
    const dest = mapping.get(source.space);
    if (!dest) {
      issues.push({ path: source.path, reason: "excluded" });
      skipped++;
      continue;
    }
    const workspace = dest.id;
    if (dest.name !== undefined) spaces[workspace] = dest.name;
    const { day, folder, title, area } = source;
    const old = day ? existingDays.get(workspace + day) : undefined;
    const target = (day && days.get(workspace + day)) || {
      workspace,
      id: old?.id ?? crypto.randomUUID(),
      title: old?.title ?? title,
      revision: old?.revision ?? null,
      markdown: old?.markdown ?? "",
      wikiBindings: [...(old?.wikiBindings ?? [])],
      day,
      area,
      folder,
      createdAt: day ? undefined : source.createdAt,
      modifiedAt: day ? undefined : source.modifiedAt,
    };
    if (day) days.set(workspace + day, target);
    targets.set(source.path.normalize("NFC"), target);
    const group = groups.get(target) ?? [];
    group.push(source);
    groups.set(target, group);
    selected++;
    if (!day && area !== "templates") {
      for (const name of new Set([key(title), key([...folder, title].join("/"))])) {
        const id = wikiKey(source.space, name);
        const list = lookup.get(id) ?? [];
        list.push(source);
        lookup.set(id, list);
      }
    }
  }
  let done = 0;
  const notes: (RecordInput & ReturnType<typeof noteProjections> & { body?: BodyRange })[] = [];
  // Resolve all identities first. Process just one destination at a time,
  // preserving path order within each Journal merge.
  const ordered = [...groups];
  if (preview.selection.paged) ordered.sort((a, b) => (a[1][0].body?.offset ?? 0) - (b[1][0].body?.offset ?? 0));
  const encoder = new TextEncoder();
  for (const [target, sources] of ordered) {
    const prior = target.day ? existingDays.get(target.workspace + target.day) : undefined;
    const original = prior ? await content(prior, bodies) : "";
    target.markdown = original;
    let dayBytes = target.day ? encoder.encode(original).length : 0;
    for (const source of sources) {
      await progress(done++, selected);
      const incoming = await content(source, bodies);
      if (target.day && target.revision !== null && !incoming.trim()) {
        skipped++;
        issues.push({ path: source.path, reason: "empty" });
        continue;
      }
      function warn(ref: string, reason: Issue["reason"]) {
        issues.push({ path: source.path + " → " + ref, reason });
      }
      let markdown = projectMarkdown(
        incoming,
        (href, image, obsidian) => {
          if (/^(?:https?:|mailto:|tel:|\/\/|#)/i.test(href)) return;
          const path = resolvePath(source.path, href);
          let entry = path ? entries.get(path) : undefined;
          if (!entry && obsidian && path && !href.includes("/")) {
            const matches = [...entries.values()].filter((e) => e.path.split("/").at(-1) === href);
            if (matches.length > 1) {
              warn(href, "ambiguous");
              return;
            }
            entry = matches[0];
          }
          const note = path && targets.get(path);
          if (note && !image) {
            if (href.includes("#")) warn(href, "anchor");
            const prefix = note.workspace === target.workspace ? "" : "/spaces/" + note.workspace;
            return prefix + (note.day ? "/day/" + note.day : "/notes/" + note.id);
          }
          if (!entry?.asset) {
            if (
              !entry?.issue &&
              (image ||
                path ||
                href.startsWith("/api/") ||
                resolveInternalNoteLink(href) ||
                /\.(?:md|markdown|txt)(?:#|$)/i.test(href))
            )
              warn(
                href,
                entry || (!image && /\.(?:md|markdown|txt)$/i.test(path ?? href.split("#", 1)[0])) ? "link" : "missing",
              );
            if (/^\/(?:api|spaces|day|notes)\//.test(href)) return "#unavailable";
            return;
          }
          const asset = entry.asset;
          if (image && asset.kind !== "image") {
            warn(href, "unsupported");
            return;
          }
          used.set(asset.id, asset);
          return "/api/" + { image: "images", audio: "audio", file: "note-files" }[asset.kind] + "/" + asset.id;
        },
        true,
        !!target.markdown.trim(),
        (token) => warn(token, "escaped"),
      );
      const ordinals = findWikiLinks(target.markdown).length;
      const hints = new Map(source.wiki.map(([ordinal, path, original]) => [ordinal, { path, original }]));
      for (const link of findWikiLinks(markdown).reverse()) {
        if (link.date) continue;
        const hint = hints.get(link.ordinal);
        const name = key(link.target.replace(/\.md$/i, ""));
        const matches = hint ? [] : (lookup.get(wikiKey(source.space, name)) ?? []);
        const path = hint ? hint.path : matches.length === 1 ? matches[0].path : null;
        const bound = path ? targets.get(path.normalize("NFC")) : undefined;
        const available = bound && bound.workspace === target.workspace && !bound.day && bound.area !== "templates";
        if (!available) warn(link.raw, matches.length > 1 ? "ambiguous" : "link");
        // An opaque missing ID prevents a later same-title note taking this occurrence.
        target.wikiBindings.push({
          kind: "WIKI",
          ordinal: ordinals + link.ordinal,
          targetId: available ? bound.id : crypto.randomUUID(),
        });
        if (hint?.original && !/[\r\n]/.test(hint.original)) {
          markdown =
            markdown.slice(0, link.from) +
            formatWikiLink(hint.original, null, link.inTable).slice(0, -2) +
            markdown.slice(link.targetTo);
        }
      }
      target.wikiBindings.sort((a, b) => a.ordinal - b.ordinal);
      if (target.day && bodies?.limit !== undefined) {
        const append = target.revision !== null || target.markdown.length > 0;
        if (!append || markdown.trim()) {
          dayBytes += encoder.encode(markdown).length + (append && target.markdown.trim() ? divider.length : 0);
          if (dayBytes > bodies.limit) throw "too_large";
        }
      }
      target.markdown =
        target.day && (target.revision !== null || target.markdown.length > 0)
          ? appendImportedMarkdown(target.markdown, markdown)
          : markdown;
    }
    if (!prior || target.markdown !== original) {
      const projections = noteProjections(target.markdown);
      const body = preview.selection.paged && bodies ? await bodies.write(target.markdown) : undefined;
      notes.push({ ...target, ...projections, body, markdown: body ? "" : target.markdown });
    }
    target.markdown = "";
  }
  for (const { asset, path } of entries.values()) {
    if (!asset || used.has(asset.id) || !preview.notes.length) continue;
    issues.push(unusedResource(path, asset));
  }
  const assets = [...used.values()];
  const count = (kind: Attachment["kind"]) => assets.filter((a) => a.kind === kind).length;
  return {
    payload: { operation: preview.selection.operation, notes, spaces, names: preview.names, assets: [...used.keys()] },
    report: {
      found: preview.found,
      imported: preview.found - skipped,
      regular: notes.filter((n) => !n.day).length,
      created: notes.filter((n) => n.day && n.revision === null).length,
      appended: notes.filter((n) => n.revision !== null).length,
      image: count("image"),
      audio: count("audio"),
      file: count("file"),
      skipped,
      unused: issues.filter((i) => i.reason === "unused").length,
      unsupported: issues.filter((i) => i.reason === "unsupported").length,
      unavailable: issues.filter((i) => ["damaged", "missing", "assetSize"].includes(i.reason)).length,
      links: issues.filter((i) => ["anchor", "escaped", "link", "ambiguous"].includes(i.reason)).length,
      issues,
    },
  };
}

export async function verifiedImport(
  preview: Preview,
  mapping: Mapping,
  library: Library,
  progress: Progress,
  verify: (asset: Attachment) => Promise<boolean | "limited" | "onDemand">,
  bodies?: BodyStore,
) {
  let plan = await planImport(preview, mapping, library, progress, bodies);
  const used = new Set(plan.payload.assets);
  const invalid = new Set<string>();
  const warnings: Issue[] = [];
  for (const { asset, path } of preview.selection.entries) {
    if (asset?.kind !== "image" || !used.has(asset.id)) continue;
    const valid = await verify(asset);
    if (valid === "limited") warnings.push({ path, reason: "previewSize" });
    else if (valid === "onDemand") warnings.push({ path, reason: "onDemand" });
    else if (!valid && preview.selection.paged) warnings.push({ path, reason: "previewFailed" });
    else if (!valid) invalid.add(asset.id);
  }
  if (invalid.size) {
    const entries = preview.selection.entries.map((entry) =>
      entry.asset && invalid.has(entry.asset.id) ? { path: entry.path, issue: "damaged" as const } : entry,
    );
    plan = await planImport(inspect({ ...preview.selection, entries }), mapping, library, progress, bodies);
  }
  for (const warning of warnings) plan.report.issues.push(warning);
  return plan;
}

// Adapted from KakDela lib/export.ts. Allocate all paths before projecting any links.
function basename(value: string) {
  let safe =
    Array.from(
      value
        .normalize("NFC")
        .replace(/[<>:"/\\|?*\p{Cc}]/gu, "_")
        .trim(),
    )
      .slice(0, 52)
      .join("")
      .replace(/[ .]+$/, "") || "Untitled";
  if (/^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|(?:COM|LPT)[1-9¹²³])$/i.test(safe.split(".", 1)[0].trimEnd()))
    safe = "_" + safe;
  return safe;
}
function fileBasename(name: string) {
  const ext = name.match(/\.[a-z0-9]{1,12}$/i)?.[0];
  return ext ? basename(name.slice(0, -ext.length)) + ext : basename(name);
}
export async function exportPackage(library: Library, progress: Progress = noop, bodies?: BodyStore, compact = false) {
  const paths = new Map<string, string>(),
    days = new Map<string, string>(),
    occupied = new Set<string>();
  const regular = new Map<string, string>();
  const resources = new Map<string, string>(),
    assets = new Map(library.assets.map((a) => [a.id, a]));
  function page(): z.input<typeof manifest> {
    return { version: 2, notes: {}, spaces: Object.create(null), names: {} };
  }
  let index = page(),
    count = 0;
  const pages: [string, string][] = [];
  let pageNumber = 0;
  function flush() {
    manifest.parse(index);
    pages.push([pageNumber ? "plumb/" + pageNumber + ".json" : "plumb.json", JSON.stringify(index)]);
    pageNumber++;
    index = page();
    count = 0;
  }
  function reserve() {
    if (count === 256) flush();
    count++;
  }
  const shortPrefix = compact ? crypto.randomUUID().slice(0, 8) + "-" : "";
  const metadataById = new Map<string, z.input<typeof metadata>>();
  const documents: [string, string][] = [];
  const ranges: BodyRange[] = [];
  async function emit(path: string, text: string) {
    if (bodies) ranges.push(await bodies.write(text));
    documents.push([path, bodies ? "" : text]);
  }
  const suffixes = new Map<string, number>();
  function allocate(root: string, label: string, extension = "") {
    const base = basename(label);
    const safe = base === "__proto__" ? "___proto__" : base;
    let name = root + safe + extension;
    const key = name.toUpperCase();
    let i = suffixes.get(key) ?? 2;
    while (occupied.has(name.toUpperCase())) name = root + safe + " (" + i++ + ")" + extension;
    suffixes.set(key, i);
    occupied.add(name.toUpperCase());
    return name;
  }
  for (const space of library.spaces) {
    const slug = library.spaces.length > 1 ? allocate("", space.name) : "";
    reserve();
    index.spaces[slug] = space.name;
    const prefix = slug ? "spaces/" + slug + "/" : "";
    const folders = new Map<string, string>();
    const targets = localWikiTargets(space.notes, space.folders, { includeArchived: true });
    for (const note of space.notes) {
      if (note.deletedAt) continue;
      let root = prefix + note.area + "/";
      const folder = note.folderId ? targets.folderPath(note.folderId) : [];
      for (const segment of compact ? [] : folder) {
        const id = root + "\0" + segment;
        if (!folders.has(id)) folders.set(id, allocate(root, segment) + "/");
        root = folders.get(id)!;
      }
      let path = note.day
        ? prefix + "journal/" + note.day.slice(0, 4) + "/" + note.day.slice(5, 7) + "/" + note.day + ".md"
        : allocate(root, compact ? shortPrefix + (paths.size + 1) : note.title, ".md");
      // Preserve the logical tree in the manifest even when a physical
      // ZIP path would exceed the reader's traversal or UTF-8 limits.
      if (path.split("/").length > 65 || new TextEncoder().encode(path).length > 1024)
        path = allocate(prefix + note.area + "/", note.title, ".md");
      paths.set(note.id, path);
      if (note.day) days.set(space.id + note.day, path);
      else regular.set(space.id + note.id, path);
      metadataById.set(note.id, {
        title: note.title,
        folder,
        area: note.area,
        day: note.day,
        wiki: [],
        createdAt: note.day ? undefined : sourceInstant(note.createdAt),
        modifiedAt: note.day ? undefined : sourceInstant(note.modifiedAt),
      });
    }
  }
  let done = 0;
  for (const space of library.spaces) {
    const targets = localWikiTargets(space.notes, space.folders, { includeArchived: true });
    for (const note of space.notes) {
      if (note.deletedAt) continue;
      await progress(done++, paths.size);
      const path = paths.get(note.id)!;
      let text = projectMarkdown(await content(note, bodies), (href) => {
        const ref = /^\/api\/(images|audio|note-files)\/([^/]+)(?:\/download)?$/i.exec(href);
        if (ref) {
          const asset = assets.get(ref[2].toLowerCase());
          if (!asset || ref[1] !== { image: "images", audio: "audio", file: "note-files" }[asset.kind])
            throw new Error("asset");
          let output = resources.get(asset.id);
          if (!output) {
            output =
              asset.kind === "file"
                ? "files/" + (resources.size + 1) + "/" + fileBasename(asset.name)
                : ref[1] + "/" + asset.id + "." + asset.filename.split(".").at(-1);
            resources.set(asset.id, output);
            reserve();
            index.names![output] = asset.name;
          }
          return relativePath(path, output);
        }
        const internal = resolveInternalNoteLink(href);
        if (!internal) return;
        const dest =
          internal.kind === "journal"
            ? days.get((internal.workspace ?? space.id) + internal.date)
            : regular.get((internal.workspace ?? space.id) + internal.id);
        return dest ? relativePath(path, dest) : undefined;
      });
      reserve();
      index.notes[path] = metadataById.get(note.id)!;
      for (const link of findWikiLinks(text).reverse()) {
        if (link.date) continue;
        const id = note.wikiBindings?.find((b) => b.ordinal === link.ordinal)?.targetId;
        const matches = targets.matches(link.target, id);
        const dest = matches.length === 1 ? paths.get(matches[0].id) : undefined;
        index.notes[path].wiki.push([link.ordinal, dest ?? null, link.target]);
        if (dest)
          text =
            text.slice(0, link.from) +
            formatWikiLink(dest, null, link.inTable).slice(0, -2) +
            text.slice(link.targetTo);
      }
      await emit(path, text);
      metadataById.delete(note.id);
      if (bodies) while (pages.length) await emit(...pages.shift()!);
    }
  }
  if (count || !pageNumber) flush();
  for (const part of pages) await emit(...part);
  return {
    documents,
    ranges,
    assets: [...resources].map(([id, path]): [string, string, string | null] => [
      path,
      id,
      assets.get(id)?.sha256 ?? null,
    ]),
  };
}

// Keep the clean-restore preflight and the real IPC packet byte-identical.
export function* importRecords(payload: Awaited<ReturnType<typeof planImport>>["payload"]) {
  const { notes, ...header } = payload;
  yield JSON.stringify(header).slice(0, -1) + ',"notes":[';
  for (const [i, note] of notes.entries()) {
    if (i) yield ",";
    yield JSON.stringify(note);
  }
  yield "]}";
}

// A relative link can expand to two UUIDs. Count the actual restored projections,
// including tags and bindings, without retaining or writing a second set of bodies.
export async function checkRestore(
  pkg: Awaited<ReturnType<typeof exportPackage>>,
  assets: Library["assets"],
  read: BodyStore["read"],
  limit: number,
  progress: Progress = noop,
) {
  const entries: Entry[] = [];
  const originals = new Map(assets.map((asset) => [asset.id, asset]));
  let source = 0,
    pages = 0,
    largest = 0;
  for (const [i, [path]] of pkg.documents.entries()) {
    const body = pkg.ranges[i];
    if (path.endsWith(".md")) {
      largest = Math.max(largest, body.length);
      source += body.length;
      entries.push({ path, text: "", body });
    } else {
      pages += body.length;
      if (pages > limit) throw "too_large";
      entries.push({ path, text: await read(body) });
    }
  }
  if (pages + largest > limit) throw "too_large";
  for (const [path, id] of pkg.assets) entries.push({ path, asset: originals.get(id) });
  const preview = inspect({ operation: crypto.randomUUID(), archive: true, paged: true, entries });
  const mapping: Mapping = new Map();
  for (const [key, name] of preview.spaces) mapping.set(key, { id: crypto.randomUUID(), name });
  const encoder = new TextEncoder();
  let total = 0;
  const { payload } = await planImport(preview, mapping, { spaces: [], assets: [] }, progress, {
    read,
    limit,
    async write(text) {
      const offset = total;
      const length = encoder.encode(text).length;
      total += length;
      if (length > limit || total > source * 64 + limit) throw "too_large";
      return { offset, length };
    },
  });
  for (const { folder } of payload.notes) {
    // Mirrors the native 64-bit ancestor allocation for deep logical paths.
    if (folder.length > 64 && folder.length ** 2 * 24 > limit) throw "too_large";
  }
  let bytes = 0;
  for (const record of importRecords(payload)) {
    bytes += encoder.encode(record).length;
    if (bytes > limit) throw "too_large";
  }
  return bytes;
}
