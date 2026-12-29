import { describe, expect, it } from "vitest";
import { conflicts, exportPackage, inspect, planImport, type Library, type Selection } from "@/lib/transfer";
import { resolvePath } from "@/lib/transfer-markdown";
import { collectNoteFileReferences } from "@/lib/note-files/markdown";
import type { Attachment, Note } from "@/model";
import { encodePages } from "@/lib/client/note-pdf";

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
describe("portable notes", () => {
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
    const next = preview([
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
  it("checks PDF offsets including binary streams", () => {
    const pdf = atob(encodePages(["\xff\x00", "two"]));
    const start = Number(pdf.split("startxref\n")[1].split("\n")[0]);
    expect(pdf.slice(start, start + 4)).toBe("xref");
    for (const [i, row] of pdf.slice(start).split("\n").slice(3, 11).entries()) {
      expect(pdf.slice(Number(row.slice(0, 10)))).toMatch(new RegExp("^" + (i + 1) + " 0 obj"));
    }
  });
});
