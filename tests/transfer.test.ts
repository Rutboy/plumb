import { describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { local } from "@/platform";

vi.mock("@tauri-apps/api/core", async (original) => ({
  ...(await original<typeof import("@tauri-apps/api/core")>()),
  invoke: vi.fn(),
}));
import {
  appendImportedMarkdown,
  conflicts,
  checkRestore,
  exportPackage,
  inspect,
  planImport,
  verifiedImport,
  type Library,
  type Selection,
} from "@/lib/transfer";
import { resolvePath } from "@/lib/transfer-markdown";
import { collectNoteFileReferences } from "@/lib/note-files/markdown";
import type { Attachment, Note } from "@/model";
import { safeImageDimensions } from "@/lib/transfer-image";
import { pdfDocument } from "@/lib/client/pdf-document";

const uuid = () => crypto.randomUUID();
const workspace = uuid();
const asset = (kind: Attachment["kind"], name: string): Attachment => ({
  id: uuid(),
  kind,
  name,
  size: 32,
  filename: uuid() + "." + name.split(".").at(-1),
});
const note = (title: string, markdown = "", more: Partial<Note> = {}): Note => ({
  id: uuid(),
  title,
  markdown,
  revision: 0,
  folderId: null,
  day: null,
  updatedAt: "",
  deletedAt: null,
  area: "notes",
  ...more,
});
const mapping = new Map([["", { id: workspace }]]);
const empty: Library = { spaces: [], assets: [] };
const preview = (entries: Selection["entries"]) => inspect({ operation: uuid(), archive: true, entries });
const exported = (entries: Selection["entries"]) => inspect({ operation: uuid(), archive: true, paged: true, entries });
describe("portable notes", () => {
  it("keeps optional source dates when allocating a new note identity", async () => {
    const createdAt = "2024-02-29T23:59:59.001Z";
    const modifiedAt = "2026-03-03T08:01:02.003Z";
    const known = { ...note("Known", "first\r\n"), createdAt, modifiedAt };
    const unknown = note("Unknown", "second\r\n", { updatedAt: modifiedAt });
    const pkg = await exportPackage({
      spaces: [{ id: workspace, name: "Home", folders: [], notes: [known, unknown] }],
      assets: [],
    });
    const entries = pkg.documents.map(([path, text]) => ({ path, text }));
    const { payload } = await planImport(exported(entries), mapping, empty);
    const restored = payload.notes.find((n) => n.title === "Known")!;
    expect(restored).toMatchObject({ createdAt, modifiedAt, markdown: known.markdown });
    expect(restored.id).not.toBe(known.id);
    expect(payload.notes.find((n) => n.title === "Unknown")?.modifiedAt).toBeUndefined();

    for (const [created, modified] of [
      [true, { value: modifiedAt }],
      ["2025-02-29T23:59:59.001Z", "2024-02-29T24:00:00.001Z"],
      ["2024-02-29T00:00:00+00:00", "0000-01-01T00:00:00.001Z"],
    ]) {
      const damaged = entries.map((entry) => {
        if (entry.path !== "plumb.json") return entry;
        const index = JSON.parse(entry.text);
        const record = Object.values(index.notes).find(
          (n): n is { title: string; createdAt?: unknown; modifiedAt?: unknown } =>
            (n as { title: string }).title === "Known",
        )!;
        record.createdAt = created;
        record.modifiedAt = modified;
        return { ...entry, text: JSON.stringify(index) };
      });
      const { payload } = await planImport(exported(damaged), mapping, empty);
      const restored = payload.notes.find((n) => n.title === "Known")!;
      expect(restored.markdown).toBe(known.markdown);
      expect(restored.createdAt).toBeUndefined();
      expect(restored.modifiedAt).toBeUndefined();
    }

    const old = note("Legacy", "Original");
    const path = "notes/Legacy.md";
    const legacy = preview([
      { path, text: old.markdown },
      {
        path: "plumb.json",
        text: JSON.stringify({
          version: 1,
          spaces: { "": "Home" },
          notes: { [path]: { title: old.title, day: null, folder: [], area: "notes", wiki: [] } },
        }),
      },
    ]);
    const restoredLegacy = (await planImport(legacy, mapping, empty)).payload.notes[0];
    expect(restoredLegacy.markdown).toBe("Original");
    expect(restoredLegacy.createdAt).toBeUndefined();
    expect(restoredLegacy.modifiedAt).toBeUndefined();
  });

  it("reassembles imported workspace text with one snapshot token across UTF-8 boundaries", async () => {
    const workspace = uuid();
    const encoder = new TextEncoder();
    const bodies = ["", "x".repeat(1048575) + "😀", "", "\ufeffДень\r\n"];
    const notes = bodies.map((_, i) => note("n" + i, ""));
    const data = new Map(notes.map((n, i) => [n.id, encoder.encode(bodies[i])]));
    const header = {
      notes,
      bodyLengths: bodies.map((b) => encoder.encode(b).length),
      snapshotToken: "stable",
      references: [],
    };
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      if (command === "snapshot") return header;
      expect(command).toBe("snapshot_text");
      const msg = args as { token: string; ranges: [string, number, number][] };
      expect(msg.token).toBe("stable");
      const result = new Uint8Array(msg.ranges.reduce((n, r) => n + r[2], 0));
      let at = 0;
      for (const [id, offset, len] of msg.ranges) {
        result.set(data.get(id)!.subarray(offset, offset + len), at);
        at += len;
      }
      return result.buffer;
    });
    try {
      const result = await local.snapshot(workspace, false);
      expect(result.notes.map((n) => n.markdown)).toEqual(bodies);
      expect(vi.mocked(invoke)).toHaveBeenCalledTimes(3);
    } finally {
      vi.mocked(invoke).mockReset();
    }
  });
  it("restarts a large snapshot when a background write invalidates its token", async () => {
    const workspace = uuid();
    const id = uuid();
    const header = (snapshotToken: string) => ({
      snapshotToken,
      bodyLengths: [3],
      notes: [note("name", "", { id })],
      references: [],
    });
    const call = vi.mocked(invoke);
    call
      .mockResolvedValueOnce(header("old"))
      .mockRejectedValueOnce("conflict")
      .mockResolvedValueOnce(header("fresh"))
      .mockResolvedValueOnce(new TextEncoder().encode("new").buffer);
    try {
      expect((await local.snapshot(workspace, false)).notes[0].markdown).toBe("new");
      expect(call).toHaveBeenLastCalledWith("snapshot_text", { workspace, token: "fresh", ranges: [[id, 0, 3]] });
    } finally {
      call.mockReset();
    }
  });
  it("streams exact UTF-8 ranges through IPC, including split characters, empty notes and BOM", async () => {
    const session = uuid();
    const encoder = new TextEncoder();
    const values = ["", "a".repeat(131071) + "😀", "\ufeffПривет\r\n世界", "", "z".repeat(220000)];
    const original = encoder.encode(values.join(""));
    const written: Uint8Array[] = [];
    let sent = 0;
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      const message = args as { session: string; body: boolean; offset: number; chunk: string };
      expect(message.session).toBe(session);
      expect(message.body).toBe(true);
      if (command === "read_transfer") return original.slice(message.offset, message.offset + 131072).buffer;
      expect(command).toBe("write_transfer");
      expect(message.offset).toBe(sent);
      const data = encoder.encode(message.chunk);
      expect(data.length).toBeLessThanOrEqual(1024 * 1024);
      written.push(data);
      sent += data.length;
      return sent;
    });
    try {
      const bodies = local.transferBodies(session);
      const ranges = [];
      for (const value of values) ranges.push(await bodies.write(value));
      await bodies.flush();
      expect(Buffer.concat(written).equals(Buffer.from(original))).toBe(true);
      for (const i of [1, 3, 4, 0, 2]) expect(await bodies.read(ranges[i])).toBe(values[i]);
    } finally {
      vi.mocked(invoke).mockReset();
    }
  });
  it("streams a complete path catalogue before projecting forward links and Journal appends", async () => {
    const chunks: string[] = [];
    const store = {
      async read({ offset }: { offset: number }) {
        return chunks[offset];
      },
      async write(text: string) {
        return { offset: chunks.push(text) - 1, length: text.length };
      },
    };
    const day = "2026-03-01";
    const target = note("Target", "body");
    const notes = [
      note("Source", "[see](/notes/" + target.id + ")"),
      ...Array.from({ length: 260 }, (_, i) => note("n" + i, "x")),
      target,
      note("", "new", { day }),
    ];
    const pkg = await exportPackage(
      { spaces: [{ id: workspace, name: "Home", folders: [], notes }], assets: [] },
      async () => {},
      store,
    );
    expect(pkg.documents.every(([, text]) => text === "")).toBe(true);
    const input = exported(
      pkg.documents.map(([path], i) =>
        path.endsWith(".json")
          ? { path, text: chunks[pkg.ranges[i].offset] }
          : { path, text: "", body: pkg.ranges[i], nonblank: true },
      ),
    );
    const existing = { ...note("", "", { day, revision: 8 }), body: await store.write("before") };
    const library = { spaces: [{ id: workspace, name: "Home", folders: [], notes: [existing] }], assets: [] };
    expect(conflicts(input, mapping, library)).toBe(1);
    const { payload } = await planImport(input, mapping, library, async () => {}, store);
    expect(payload.notes.every((n) => n.body && n.markdown === "")).toBe(true);
    const read = (title: string) => chunks[payload.notes.find((n) => n.title === title)!.body!.offset];
    expect(read("")).toBe("before\n\n---\n\nnew");
    expect(read("Source")).toBe("[see](/notes/" + payload.notes.find((n) => n.title === "Target")!.id + ")");
  });
  it("checks clean restore metadata bytes and keeps bindings with compact paths", async () => {
    const chunks: string[] = [];
    const store = {
      async read({ offset }: { offset: number }) {
        return chunks[offset];
      },
      async write(text: string) {
        return { offset: chunks.push(text) - 1, length: new TextEncoder().encode(text).length };
      },
    };
    const folder = { id: uuid(), parentId: null, name: "Папка", filter: null, area: "notes" as const };
    const dst = note("Target", "body", { folderId: folder.id });
    const src = note("First", "[[Target]] [link](/notes/" + dst.id + ") [unknown](2.md)", {
      wikiBindings: [{ kind: "WIKI", ordinal: 0, targetId: dst.id }],
    });
    const notes = [src, ...Array.from({ length: 260 }, (_, i) => note("n" + i)), dst];
    const pkg = await exportPackage(
      { spaces: [{ id: workspace, name: "Home", folders: [folder], notes }], assets: [] },
      undefined,
      store,
      true,
    );
    const required = await checkRestore(pkg, [], store.read, 1_000_000);
    await expect(checkRestore(pkg, [], store.read, required + 1)).resolves.toBe(required);
    await expect(checkRestore(pkg, [], store.read, required)).resolves.toBe(required);
    await expect(checkRestore(pkg, [], store.read, required - 1)).rejects.toBe("too_large");
    const { payload } = await planImport(
      exported(pkg.documents.map(([path], i) => ({ path, text: chunks[pkg.ranges[i].offset] }))),
      mapping,
      empty,
    );
    expect(payload.notes).toHaveLength(notes.length);
    const restored = payload.notes.find((n) => n.title === "Target")!;
    expect(restored.folder).toEqual(["Папка"]);
    const first = payload.notes.find((n) => n.title === "First")!;
    expect(first.wikiBindings[0].targetId).toBe(restored.id);
    expect(first.markdown).toContain("/notes/" + restored.id);
    expect(first.markdown).toContain("[unknown](2.md)");
  });
  it("checks the projected UTF-8 day and both dividers before writing", async () => {
    const day = "2026-03-01";
    const source = preview([
      { path: "a/" + day + ".md", text: "б" },
      { path: "b/" + day + ".md", text: "c" },
    ]);
    const old = { spaces: [{ id: workspace, name: "Home", folders: [], notes: [note("", "а", { day })] }], assets: [] };
    const run = (limit: number) =>
      planImport(source, mapping, old, undefined, local.transferBodies(uuid(), undefined, false, limit));
    await expect(run(18)).rejects.toBe("too_large");
    expect((await run(19)).payload.notes[0].markdown).toBe("а\n\n---\n\nб\n\n---\n\nc");
  });
  it("keeps Journal reference labels private to the incoming fragment", async () => {
    const existing = note("", "![prior][img]\n\n[img]: https://example.org/a.png", { day: "2026-03-01" });
    const image = asset("image", "photo.png");
    const src = preview([
      { path: "2026-03-01.md", text: "![second][img]\n\n[img]: photo.png" },
      { path: "photo.png", asset: image },
    ]);
    const { payload } = await planImport(src, mapping, {
      assets: [],
      spaces: [{ id: workspace, name: "Home", folders: [], notes: [existing] }],
    });
    const text = payload.notes[0].markdown;
    expect(text.startsWith(existing.markdown + "\n\n---\n\n")).toBe(true);
    expect(text).not.toContain("![second][img]");
    expect(text).toContain("/api/images/" + image.id);
  });
  it("sorts dates, appends without replacing, rejects impossible dates and separates names", async () => {
    const existing = note("", "before", { day: "2024-02-29", revision: 9 });
    const lib = { ...empty, spaces: [{ id: workspace, name: "Personal", notes: [existing], folders: [] }] };
    const source = preview([
      { path: "z/2024-02-29.txt", text: "last" },
      { path: "a/2024-02-29.md", text: "first" },
      { path: "2023-02-29.markdown", text: "bad" },
      { path: "X/Doc.txt", text: "1" },
      { path: "Doc.md", text: "2" },
    ]);
    expect(conflicts(source, mapping, lib)).toBe(1);
    const { payload, report } = await planImport(source, mapping, lib);
    expect(report).toMatchObject({ found: 5, appended: 1, skipped: 1, regular: 2 });
    expect(payload.notes.find((n) => n.day)).toMatchObject({
      id: existing.id,
      revision: 9,
      markdown: "before\n\n---\n\nfirst\n\n---\n\nlast",
    });
    expect(payload.notes.filter((n) => !n.day).map((n) => n.folder)).toEqual([[], ["X"]]);
  });
  it("resolves reference images, Obsidian, M4A and title-less KakDela file links without changing code", async () => {
    const image = asset("image", "a b.png"),
      audio = asset("audio", "a.m4a"),
      file = asset("file", "memo.txt");
    const literal = "~~~\n![image](../../images/a%20b.png)\n~~~";
    const source = preview([
      {
        path: "notes/x/Test.md",
        text: [
          "![caption][a]",
          '[a]: ../../images/a%20b.png "title"',
          "![[a b.png|150]]",
          "[recording](../../audio/a.m4a)",
          "[memo](../../files/1/memo.txt)",
          literal,
          "![bad](missing.png)",
          "![net](https://example.org/image.png)",
        ].join("\n\n"),
      },
      { path: "images/a b.png", asset: image },
      { path: "audio/a.m4a", asset: audio },
      { path: "files/1/memo.txt", asset: file },
    ]);
    const { payload, report } = await planImport(source, mapping, empty);
    const text = payload.notes[0].markdown;
    expect(payload.assets).toHaveLength(3);
    expect(text).toContain("/api/images/" + image.id + ' "title"');
    expect(text).toContain("![a b|150](/api/images/" + image.id + ")");
    expect(text).toContain("/api/audio/" + audio.id);
    expect(collectNoteFileReferences(text)[0].id).toBe(file.id);
    expect(text).toContain(literal);
    expect(text).toContain("https://example.org/image.png");
    expect(report.issues).toHaveLength(1);
    expect(resolvePath("notes/test.md", "%2E%2E/../secret")).toBeNull();
  });
  it("round trips duplicate titles, Archive, Templates, explicit and bound links, shared media and dates", async () => {
    const other = uuid(),
      folder = uuid(),
      image = asset("image", "photo.webp");
    const target = note("CON", "target", { folderId: folder, area: "archive" });
    const sibling = note("CON", "other", { folderId: folder, area: "archive" });
    const remote = note("2026-03-01", "remote");
    const original =
      "[[CON|alias]] [remote](/spaces/" + other + "/notes/" + remote.id + ")\n\n![img](/api/images/" + image.id + ")";
    const source = note("Source", original, { wikiBindings: [{ kind: "WIKI", ordinal: 0, targetId: target.id }] });
    const lib: Library = {
      assets: [image],
      spaces: [
        {
          id: workspace,
          name: "Home",
          folders: [{ id: folder, name: "Дела", parentId: null, filter: null, area: "archive" }],
          notes: [
            target,
            sibling,
            source,
            note("Template", "![img](/api/images/" + image.id + ")", { area: "templates" }),
            note("Trash", "", { deletedAt: "now" }),
          ],
        },
        { id: other, name: "Study", folders: [], notes: [remote, note("", "day", { day: "2026-03-01" })] },
      ],
    };
    const zip = await exportPackage(lib);
    expect(zip.assets).toHaveLength(1);
    expect(zip.documents).toHaveLength(7);
    expect(zip.documents.find(([path]) => path.endsWith("Source.md"))?.[1]).toContain("_CON.md|alias");
    expect(source.markdown).toBe(original);
    const next = exported([
      ...zip.documents.map(([path, text]) => ({ path, text })),
      { path: zip.assets[0][0], asset: { ...image, id: uuid() } },
    ]);
    const dst = uuid();
    const result = await planImport(
      next,
      new Map([
        ["Home", { id: workspace }],
        ["Study", { id: dst }],
      ]),
      empty,
    );
    const notes = result.payload.notes;
    expect(result.report.issues).toEqual([]);
    const back = notes.find((n) => n.title === "Source")!;
    const link = notes.find((n) => n.markdown === "target")!;
    expect(link.folder).toEqual(["Дела"]);
    expect(link.area).toBe("archive");
    expect(back.wikiBindings[0].targetId).toBe(link.id);
    expect(back.markdown).toContain(
      "[[CON|alias]] [remote](/spaces/" + dst + "/notes/" + notes.find((n) => n.title === "2026-03-01")!.id + ")",
    );
    expect(notes.find((n) => n.day)?.markdown).toBe("day");
    expect(notes.find((n) => n.title === "Template")?.area).toBe("templates");
  });
  it("does not bind an ambiguous wiki link or a code sample", async () => {
    const source = preview([
      { path: "one/A.md", text: "a" },
      { path: "two/A.md", text: "b" },
      { path: "s.md", text: "[[A]] [[two/A|target]] " + String.fromCharCode(96) + "[[A]]" + String.fromCharCode(96) },
    ]);
    const { payload, report } = await planImport(source, mapping, empty);
    const bindings = payload.notes.find((n) => n.title === "s")!.wikiBindings;
    expect(bindings).toHaveLength(2);
    expect(payload.notes.some((n) => n.id === bindings[0].targetId)).toBe(false);
    expect(bindings[1].targetId).toBe(payload.notes.find((n) => n.markdown === "b")!.id);
    expect(report.issues[0].reason).toBe("ambiguous");
  });
  it("resolves encoded paths before discarding only real fragments and warns on escaped prose", async () => {
    const escaped = "\\[\\[Plan|Example]]";
    const text = [
      "| Link |",
      "| --- |",
      "| [A](Plan%20%23%25.md#results) |",
      "",
      "[local](#results) [web](https://example.org/a#b)",
      "",
      escaped,
      "",
      "~~~",
      escaped,
      "~~~",
      "",
      "[missing](Gone.md#b)",
    ].join("\n");
    const { payload, report } = await planImport(
      preview([
        { path: "x.md", text },
        { path: "Plan #%.md", text: "target" },
      ]),
      mapping,
      empty,
    );
    const x = payload.notes.find((n) => n.title === "x")!;
    expect(x.markdown).toContain("[A](/notes/" + payload.notes.find((n) => n.title === "Plan #%")!.id + ")");
    expect(x.markdown).toContain("[local](#results) [web](https://example.org/a#b)");
    expect(x.markdown).toContain(escaped);
    expect(x.wikiBindings).toEqual([]);
    expect(report.issues.map((i) => i.reason)).toEqual(["anchor", "escaped", "link"]);
    for (const url of ["%2fPlan.md#id", "%2e%2e/Plan.md#a", "bad%#a", "https://example.org/#a", "#a"])
      expect(resolvePath("x.md", url)).toBeNull();
  });
  it("preserves Markdown bytes, strips only TXT BOM and skips blank imports", async () => {
    const raw = "\ufeffA\r\nB\rC";
    const src = preview([
      { path: "doc.TXT", text: raw },
      { path: "doc.md", text: raw },
      { path: "2026-03-01.txt", text: " " },
      { path: "blank.md", text: "" },
      { path: "wrong.txt", issue: "encoding", note: true },
      { path: "lost.png", issue: "damaged" },
      { path: "photo.png", asset: asset("image", "photo.png") },
      { path: "other.xyz", asset: asset("file", "other.xyz") },
    ]);
    const { payload, report } = await planImport(src, mapping, empty);
    expect(payload.notes.map((n) => n.markdown)).toEqual(["A\nB\nC", raw]);
    expect(report).toMatchObject({
      found: 5,
      skipped: 3,
      unused: 1,
      unsupported: 1,
      unavailable: 1,
      created: 0,
      regular: 2,
    });
    for (const prior of ["", " \r\n", "original"]) {
      for (const next of ["", "\r\n", "\t "]) expect(appendImportedMarkdown(prior, next)).toBe(prior);
      expect(appendImportedMarkdown(prior, "next")).toBe(prior + (prior.trim() ? "\n\n---\n\n" : "") + "next");
    }
  });
  it("preserves a bound table alias across a second archive and reports excluded destinations", async () => {
    const id = uuid(),
      remote = note("Other", "remote");
    const target = note("Plan", "target", { area: "archive" });
    const source = note(
      "Source",
      "| Link |\n| --- |\n| [[Plan\\|Alias]] |\n\n[Other](/spaces/" + id + "/notes/" + remote.id + ")",
      { wikiBindings: [{ kind: "WIKI", ordinal: 0, targetId: target.id }] },
    );
    const zip = await exportPackage({
      assets: [],
      spaces: [
        { id: workspace, name: "Home", folders: [], notes: [source, target, note("Plan", "other")] },
        { id, name: "Away", folders: [], notes: [remote] },
      ],
    });
    const restore = (pkg: typeof zip) => exported(pkg.documents.map(([path, text]) => ({ path, text })));
    const once = await planImport(restore(zip), new Map([["Home", { id: workspace }]]), empty);
    expect(once.report.issues.map((i) => i.reason)).toEqual(["excluded", "link"]);
    const twice = await exportPackage({
      assets: [],
      spaces: [
        {
          id: workspace,
          name: "Home",
          folders: [],
          notes: once.payload.notes.map((n) =>
            note(n.title, n.markdown, { id: n.id, area: n.area, wikiBindings: n.wikiBindings }),
          ),
        },
      ],
    });
    const { payload } = await planImport(restore(twice), mapping, empty);
    const saved = payload.notes.find((n) => n.title === "Source")!;
    expect(saved.markdown).toContain("[[Plan\\|Alias]]");
    expect(saved.wikiBindings[0].targetId).toBe(payload.notes.find((n) => n.markdown === "target")!.id);
  });
  it("reports an empty portable day without changing an existing revision", async () => {
    const day = "2026-03-01";
    const lib = { assets: [], spaces: [{ id: workspace, name: "Home", folders: [], notes: [note("", "", { day })] }] };
    const pkg = await exportPackage(lib);
    const input = exported(pkg.documents.map(([path, text]) => ({ path, text })));
    const { report, payload } = await planImport(input, mapping, lib);
    expect(report).toMatchObject({ skipped: 1, found: 1, appended: 0 });
    expect(payload.notes).toEqual([]);
    expect((await planImport(input, mapping, empty)).report.created).toBe(1);
  });
  it("checks image dimensions by range before any decoder or whole-file read", async () => {
    for (const width of [4096, 32769, 0]) {
      const head = new DataView(new ArrayBuffer(32));
      head.setUint32(0, 0x89504e47);
      head.setUint32(16, width);
      head.setUint32(20, 3072);
      let limited = false;
      expect(
        await safeImageDimensions(
          80 * 1024 * 1024,
          async (offset, length) => {
            expect([offset, length]).toEqual([0, 32]);
            return head.buffer;
          },
          () => {
            limited = true;
          },
        ),
      ).toBe(width === 4096);
      expect(limited).toBe(width === 32769);
    }
  });
  it("resolves links and shared originals across index pages and short physical paths", async () => {
    const photo = asset("image", "original.bmp");
    photo.size = 36 * 1024 * 1024;
    const folders: Library["spaces"][number]["folders"] = [];
    for (let i = 0; i < 70; i++)
      folders.push({
        id: uuid(),
        name: "Ф".repeat(52),
        parentId: folders.at(-1)?.id ?? null,
        filter: null,
        area: "notes",
      });
    const dst = note("Target", "![P](/api/images/" + photo.id + ")", { folderId: folders.at(-1)!.id });
    const src = note("First", "[[Target]] [link](/notes/" + dst.id + ") ![P](/api/images/" + photo.id + ")", {
      wikiBindings: [{ kind: "WIKI", ordinal: 0, targetId: dst.id }],
    });
    const notes = [src, ...Array.from({ length: 520 }, () => note("Duplicate")), dst];
    const pkg = await exportPackage({ spaces: [{ id: workspace, name: "Home", folders, notes }], assets: [photo] });
    const entries: Selection["entries"] = pkg.documents.map(([path, text]) => ({ path, text }));
    expect(pkg.assets).toHaveLength(1);
    expect(entries.filter((e) => e.path.endsWith(".json"))).toHaveLength(3);
    expect(entries.every((e) => new TextEncoder().encode(e.path).length <= 1024)).toBe(true);
    entries.push({ path: pkg.assets[0][0], asset: photo });
    const { payload } = await planImport(exported(entries), mapping, empty);
    expect(payload.notes).toHaveLength(notes.length);
    const target = payload.notes.find((n) => n.title === "Target")!;
    expect(target.folder).toEqual(folders.map((f) => f.name));
    const first = payload.notes.find((n) => n.title === "First")!;
    expect(first.wikiBindings[0].targetId).toBe(target.id);
    expect(first.markdown).toContain("/notes/" + target.id);
    expect(payload.assets).toEqual([photo.id]);
    expect(() => exported(entries.filter((e) => e.path !== "plumb/1.json"))).toThrow();
    expect(() => preview(entries)).toThrow();
  });
  it("preserves an unresolved wiki target beyond the legacy metadata limit", async () => {
    const body = "[[" + "a".repeat(2049) + "]]";
    const pkg = await exportPackage({
      spaces: [{ id: workspace, name: "Home", folders: [], notes: [note("Long", body)] }],
      assets: [],
    });
    const result = await planImport(exported(pkg.documents.map(([path, text]) => ({ path, text }))), mapping, empty);
    expect(result.payload.notes[0].markdown).toBe(body);
    expect(result.report.links).toBe(1);
  });
  it("defers a large image after a bounded header read and preserves sealed originals on decoder failure", async () => {
    const photo = asset("image", "original.png");
    photo.size = 33 * 1024 * 1024;
    const header = new DataView(new ArrayBuffer(32));
    header.setUint32(0, 0x89504e47);
    header.setUint32(16, 4096);
    header.setUint32(20, 3072);
    vi.mocked(invoke).mockResolvedValueOnce(header.buffer);
    try {
      expect(await local.validTransferImage(uuid(), photo.id, photo.size, () => false)).toBe("onDemand");
      expect(invoke).toHaveBeenCalledTimes(1);
    } finally {
      vi.mocked(invoke).mockReset();
    }
    const pkg = await exportPackage({
      spaces: [
        { id: workspace, name: "Home", folders: [], notes: [note("Photo", "![x](/api/images/" + photo.id + ")")] },
      ],
      assets: [photo],
    });
    const source = exported([
      ...pkg.documents.map(([path, text]) => ({ path, text })),
      { path: pkg.assets[0][0], asset: photo },
    ]);
    for (const result of [false, "limited", "onDemand"] as const) {
      const plan = await verifiedImport(
        source,
        mapping,
        empty,
        async () => {},
        async () => result,
      );
      expect(plan.payload.assets).toEqual([photo.id]);
      expect(plan.payload.notes[0].markdown).toContain("/api/images/" + photo.id);
      expect(plan.report.issues.at(-1)?.reason).toBe(
        result === false ? "previewFailed" : result === "limited" ? "previewSize" : "onDemand",
      );
    }
  });
  it("keeps a legacy original with restricted preview when another image fails", async () => {
    const large = asset("image", "wide.png"),
      bad = asset("image", "bad.png");
    const input = preview([
      { path: "notes/x.md", text: "![wide](../wide.png) ![bad](../bad.png)" },
      { path: "wide.png", asset: large },
      { path: "bad.png", asset: bad },
      {
        path: "plumb.json",
        text: JSON.stringify({
          version: 1,
          spaces: { "": "Legacy" },
          notes: { "notes/x.md": { title: "Photo", area: "notes", folder: [], day: null, wiki: [] } },
        }),
      },
    ]);
    const result = await verifiedImport(
      input,
      mapping,
      empty,
      async () => {},
      async (item) => (item === large ? "limited" : false),
    );
    expect(result.payload.assets).toEqual([large.id]);
    expect(result.payload.notes[0].markdown).toContain("/api/images/" + large.id);
    expect(result.report.issues.map((i) => i.reason)).toEqual(["damaged", "previewSize"]);
  });
  it("uses safe physical names for device prefixes with spaces before the extension", async () => {
    const pkg = await exportPackage({
      spaces: [{ id: workspace, name: "Home", folders: [], notes: [note("CON .report", "x"), note("AUX .data", "y")] }],
      assets: [],
    });
    expect(pkg.documents.slice(0, 2).map(([path]) => path)).toEqual(["notes/_CON .report.md", "notes/_AUX .data.md"]);
    expect(exported(pkg.documents.map(([path, text]) => ({ path, text }))).notes.map((n) => n.title)).toEqual([
      "AUX .data",
      "CON .report",
    ]);
  });
  it("still imports the legacy Plumb v1 manifest", async () => {
    const input = preview([
      { path: "notes/x.md", text: "body" },
      {
        path: "plumb.json",
        text: JSON.stringify({
          version: 1,
          spaces: { "": "Legacy" },
          notes: { "notes/x.md": { title: "Original", area: "archive", folder: ["F"], day: null, wiki: [] } },
        }),
      },
    ]);
    expect((await planImport(input, mapping, empty)).payload.notes[0]).toMatchObject({
      title: "Original",
      markdown: "body",
      area: "archive",
      folder: ["F"],
    });
  });
  it("writes only safe web, mail and phone PDF actions, preserving Unicode and escapes", () => {
    const doc = pdfDocument();
    const urls = [
      "http://example.org/a%23b?x=%25#тест",
      "https://пример.рф/путь?q=✓&ok=true#一",
      "mailto:qa@example.org?subject=Привет%20Plumb&body=%23tag",
      "tel:+12025550123;ext=456",
    ];
    doc.page(0, "1 1 1", (p) => {
      for (const uri of [
        ...urls,
        "javascript:alert(1)",
        "data:text/html,hi",
        "file:///C:/test",
        "https://user:pass@example.org",
        "tel:",
        "mailto://user@example.com",
        "mailto:a@b?subject=%0D%0ABcc:x@y",
        "tel:\n+123",
        "/notes/test",
      ])
        p.text("Link", 1, 2, 43, 17, 14, "0 0 0", false, false, false, uri);
    });
    const data = atob(doc.encode());
    expect(data.match(/\/Subtype \/Link/g)).toHaveLength(4);
    expect(
      [...data.matchAll(/\/URI <([a-f0-9]+)>/g)].map((m) =>
        new TextDecoder().decode(Uint8Array.from(m[1].match(/../g)!, (byte) => parseInt(byte, 16))),
      ),
    ).toEqual(urls.map((uri) => new URL(uri).href));
  });
  it("shares URI actions across long labels and pages", () => {
    const doc = pdfDocument();
    const url = "https://example.org/" + "x".repeat(20000);
    for (let i = 0; i < 3; i++)
      doc.page(0, "1 1 1", (p) => {
        for (let j = 0; j < 20; j++) p.text("Label", 2, 4 + j * 20, 42, 16, 14, "0 0 0", false, false, false, url);
      });
    const data = atob(doc.encode());
    expect(data.match(/\/S \/URI/g)).toHaveLength(1);
    expect(data.match(/\/Subtype \/Link/g)).toHaveLength(60);
  });
  it("retains fallback symbol text and its link action", () => {
    const doc = pdfDocument();
    doc.page(0, "1 1 1", (p) => p.image(1, 2, 12, 12, "\xff\x00", 8, 8, "→", "https://example.org"));
    const data = atob(doc.encode());
    expect(data).toContain("/ActualText <FEFF2192>");
    expect(data).toContain("/Subtype /Link");
  });
  it("positions invisible fallback text with UTF-16 mappings for PDFium", () => {
    const doc = pdfDocument("漢😀");
    expect(doc.supports("漢")).toBe(false);
    doc.page(0, "1 1 1", (p) => p.image(1, 2, 24, 12, "x", 8, 8, "漢😀"));
    const data = atob(doc.encode());
    expect(data).toMatch(/<....> <6f22>/);
    expect(data).toMatch(/<....> <d83dde00>/);
    expect(data).toMatch(/3 Tr .* Tm <[0-9a-f]{8}> Tj/);
  });
  it("checks PDF offsets including binary streams", () => {
    const doc = pdfDocument();
    doc.page(0, "1 1 1", (p) =>
      p.text("Поиск", 1, 2, 43, 17, 14, "0 0 0", false, false, false, "https://example.org/a(b)"),
    );
    doc.page(0, "1 1 1", (p) => p.text("Copy", 1, 2, 43, 17, 14, "0 0 0", true, false, false, "javascript:alert(1)"));
    const pdf = atob(doc.encode());
    expect(pdf).toContain("/ToUnicode");
    expect(pdf).toContain("/FontFile2");
    expect(pdf.match(/\/Subtype \/Link/g)).toHaveLength(1);
    expect(pdf).not.toContain("javascript:");
    expect(pdf).not.toContain("/Subtype /Image");
    const start = Number(pdf.split("startxref\n")[1].split("\n")[0]);
    expect(pdf.slice(start, start + 4)).toBe("xref");
    for (const [i, row] of pdf
      .slice(start)
      .split("\n")
      .slice(3, pdf.slice(start).split("\n").indexOf("trailer"))
      .entries()) {
      expect(pdf.slice(Number(row.slice(0, 10)))).toMatch(new RegExp("^" + (i + 1) + " 0 obj"));
    }
  });
});
