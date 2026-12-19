import { attachmentId, local } from "@/platform";
import { editorText } from "@/i18n";

export async function downloadImage(src: string, signal: AbortSignal): Promise<void> {
  const id = attachmentId(src);
  if (!id) throw new Error(editorText("Сначала добавьте изображение с устройства."));
  signal.throwIfAborted();
  await local.exportAttachment(id);
}
