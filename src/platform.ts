import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { formatNoteFileMarkdown } from "./lib/note-files/markdown";
import type { Attachment, Bootstrap, Language, Mutation, Snapshot, Version } from "./model";

export const systemLanguage = (): Language => (navigator.language.toLowerCase().split("-")[0] === "ru" ? "ru" : "en");
export const uuid = () => crypto.randomUUID();

export const local = {
  bootstrap: () => invoke<Bootstrap>("bootstrap", { language: systemLanguage() }),
  snapshot: (workspace: string) => invoke<Snapshot>("snapshot", { workspace }),
  mutate: <T = void>(workspace: string, mutation: Mutation) => invoke<T>("mutate", { workspace, mutation }),
  search: (workspace: string, query: string) => invoke<string[]>("search", { workspace, query }),
  history: (workspace: string, id: string) => invoke<Version[]>("history", { workspace, id }),
  pickAttachments: (kind?: Attachment["kind"]) => invoke<Attachment[]>("pick_attachments", { kind }),
  importDrop: (ticket: string) => invoke<Attachment[]>("import_drop", { ticket }),
  readCalendar: () => invoke<string | null>("read_calendar"),
  attachment: (id: string) => invoke<Attachment>("attachment_src", { id }),
  exportAttachment: (id: string) => invoke<boolean>("save_attachment", { id }),
  backup: () => invoke<string | null>("create_backup"),
  restore: () => invoke<boolean>("restore_backup"),
  close: (armed: boolean) => invoke<void>("arm_close", { armed }),
  onClose: (callback: () => void) => listen("plumb-close-request", callback),
  onDrop: (callback: (ticket: string) => void) => listen<string>("plumb-file-drop", ({ payload }) => callback(payload)),
  openExternal: (url: string) => invoke<void>("open_external", { url }),
  async putFile(file: File) {
    const name = new TextEncoder().encode(file.name);
    const bytes = new Uint8Array(4 + name.length + file.size);
    new DataView(bytes.buffer).setUint32(0, name.length, true);
    bytes.set(name, 4);
    bytes.set(new Uint8Array(await file.arrayBuffer()), 4 + name.length);
    return invoke<Attachment>("paste_attachment", bytes);
  },
};

const attachmentPattern = /^\/api\/(images|audio|note-files)\/([a-f0-9-]{36})(?:\/download)?$/i;
export const attachmentId = (href: string) => attachmentPattern.exec(href)?.[2];
export const attachmentHref = (attachment: Attachment) =>
  `/api/${{ image: "images", audio: "audio", file: "note-files" }[attachment.kind]}/${attachment.id}`;

export function attachmentMarkdown(attachment: Attachment): string {
  if (attachment.kind === "file") return formatNoteFileMarkdown(attachment.id, attachment.name);
  const label = attachment.name.replace(/[\\[\]]/g, "\\$&");
  return `${attachment.kind === "image" ? "!" : ""}[${label}](${attachmentHref(attachment)})`;
}

let mediaRoot: Promise<string> | undefined;
export async function attachmentUrl(href: string, kind: Attachment["kind"]): Promise<string> {
  const id = attachmentId(href);
  if (!id) return "";
  const [attachment, root] = await Promise.all([local.attachment(id), (mediaRoot ??= invoke<string>("media_root"))]);
  if (attachment.kind !== kind) return "";
  return convertFileSrc(`${root}/${attachment.filename}`);
}
