import { editorText } from "@/i18n";
import { attachmentUrl } from "@/platform";

export class PhotoEditorError extends Error {}

const MAX_SOURCE_BYTES = 20 * 1024 * 1024;
const ascii = (bytes: Uint8Array, start: number, length: number) =>
  String.fromCharCode(...bytes.subarray(start, start + length));

/** Conservative allowlist: never silently flatten an animated or unknown format. */
export function editablePhotoType(bytes: Uint8Array): "image/jpeg" | "image/png" | "image/webp" {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length >= 8 && ascii(bytes, 0, 8) === "\x89PNG\r\n\x1a\n") {
    let end = false;
    for (let offset = 8; offset + 12 <= bytes.length; ) {
      const length = view.getUint32(offset);
      if (offset + length + 12 > bytes.length) break;
      const type = ascii(bytes, offset + 4, 4);
      if (type === "acTL")
        throw new PhotoEditorError(
          editorText(
            "Анимированные изображения нельзя редактировать. Можно изменить размер в заметке или заменить файл.",
          ),
        );
      if (type === "IEND") {
        end = true;
        break;
      }
      offset += length + 12;
    }
    if (end) return "image/png";
  }
  if (bytes.length >= 20 && ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 4) === "WEBP") {
    let valid = false;
    for (let offset = 12; offset + 8 <= bytes.length; ) {
      const length = view.getUint32(offset + 4, true);
      if (offset + length + 8 > bytes.length) break;
      const type = ascii(bytes, offset, 4);
      if (type === "ANIM" || type === "ANMF" || (type === "VP8X" && length > 0 && bytes[offset + 8]! & 2)) {
        throw new PhotoEditorError(
          editorText(
            "Анимированные изображения нельзя редактировать. Можно изменить размер в заметке или заменить файл.",
          ),
        );
      }
      if (type === "VP8 " || type === "VP8L") valid = true;
      offset += 8 + length + (length % 2);
    }
    if (valid) return "image/webp";
  }
  throw new PhotoEditorError(
    editorText(
      "Для редактирования подходят статические JPEG, PNG и WebP. Этот файл можно заменить или изменить его размер в заметке.",
    ),
  );
}

export async function loadPhotoSource(src: string, signal: AbortSignal): Promise<Blob> {
  const url = await attachmentUrl(src, "image");
  if (!url) throw new PhotoEditorError(editorText("Сначала добавьте изображение с устройства."));
  let response: Response;
  try {
    response = await fetch(url, { mode: "cors", signal });
  } catch {
    signal.throwIfAborted();
    throw new PhotoEditorError(
      editorText("Не удалось открыть изображение. Проверьте подключение и попробуйте ещё раз."),
    );
  }
  if (!response.ok || !response.body)
    throw new PhotoEditorError(editorText("Не удалось прочитать изображение. Проверьте доступ и попробуйте ещё раз."));
  if (Number(response.headers.get("content-length")) > MAX_SOURCE_BYTES) {
    await response.body.cancel();
    throw new PhotoEditorError(
      editorText(
        "Для редактирования нужен файл не больше 20 МБ. Можно заменить изображение или изменить его размер в заметке.",
      ),
    );
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_SOURCE_BYTES)
        throw new PhotoEditorError(editorText("Для редактирования нужен файл не больше 20 МБ."));
      chunks.push(new Uint8Array(value));
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  const bytes = new Uint8Array(await new Blob(chunks).arrayBuffer());
  return new Blob([bytes], { type: editablePhotoType(bytes) });
}
