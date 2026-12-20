import { editorText } from "@/i18n";
import { attachmentId, local } from "@/platform";

export async function downloadImage(src: string, signal: AbortSignal): Promise<void> {
  const id = /^\/api\/images\//i.test(src) ? attachmentId(src) : undefined;
  if (!id) throw new Error(editorText("Сначала добавьте изображение с устройства."));
  signal.throwIfAborted();
  const attachment = await local.attachment(id);
  signal.throwIfAborted();
  if (attachment.kind !== "image") throw new Error(editorText("Сначала добавьте изображение с устройства."));
  await local.exportAttachment(id);
}
