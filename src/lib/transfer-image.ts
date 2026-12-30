// Original bytes travel separately. Bound the decoded surface before
// handing a staged image to the same WebView decoder used by the editor.
export function validDimensions(width: number, height: number) {
  return width > 0 && height > 0 && width <= 32768 && height <= 32768 && width * height <= 64 * 1024 * 1024;
}

export async function safeImageDimensions(
  size: number,
  read: (offset: number, length: number) => Promise<ArrayBuffer>,
  limited?: () => void,
) {
  function check(width: number, height: number) {
    const ok = validDimensions(width, height);
    if (!ok && width > 0 && height > 0) limited?.();
    return ok;
  }
  const view = async (offset: number, length: number) =>
    new DataView(await read(offset, Math.min(length, size - offset)));
  const header = await view(0, 32);
  if (header.byteLength < 20) return false;
  const tag = header.getUint32(0);
  if (tag === 0x89504e47 && header.byteLength >= 24) return check(header.getUint32(16), header.getUint32(20));
  if (tag === 0x47494638) return check(header.getUint16(6, true), header.getUint16(8, true));
  if (header.getUint16(0) === 0x424d) {
    if (header.getUint32(14, true) === 12 && header.byteLength >= 22)
      return check(header.getUint16(18, true), header.getUint16(20, true));
    return header.byteLength >= 26 && check(header.getInt32(18, true), Math.abs(header.getInt32(22, true)));
  }
  if (tag === 0x52494646 && header.byteLength >= 30) {
    const format = header.getUint32(12);
    if (format === 0x56503858)
      return check((header.getUint32(24, true) & 0xffffff) + 1, (header.getUint32(26, true) >>> 8) + 1);
    if (format === 0x5650384c) {
      const size = header.getUint32(21, true);
      return check((size & 0x3fff) + 1, ((size >>> 14) & 0x3fff) + 1);
    }
    return format === 0x56503820 && check(header.getUint16(26, true) & 0x3fff, header.getUint16(28, true) & 0x3fff);
  }
  if (header.getUint16(0) === 0xffd8) {
    // Skip JPEG metadata segments without decoding or concatenating them.
    let at = 2;
    for (let i = 0; i < 4096 && at + 9 <= size; i++) {
      const segment = await view(at, 9);
      if (segment.getUint8(0) !== 255) return false;
      const marker = segment.getUint8(1);
      if (marker === 255) {
        at++;
        continue;
      }
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
        return check(segment.getUint16(7), segment.getUint16(5));
      const segmentSize = segment.getUint16(2);
      if (segmentSize < 2 || marker === 0xda) return false;
      at += segmentSize + 2;
    }
  }
  if (header.getUint32(4) === 0x66747970 && header.getUint32(8) === 0x61766966) {
    // AVIF spatial extents live in meta/iprp/ipco, including auxiliary images.
    const containers = [0x6d657461, 0x69707270, 0x6970636f];
    let remaining = 4096,
      found = false;
    async function boxes(start: number, end: number, depth: number): Promise<boolean> {
      for (let pos = start; pos < end; ) {
        if (--remaining < 0 || pos + 8 > end) return false;
        const box = await view(pos, 32);
        const type = box.getUint32(4);
        const extended = box.getUint32(0) === 1;
        if (extended && pos + 16 > end) return false;
        const length = extended ? Number(box.getBigUint64(8)) : box.getUint32(0) || end - pos;
        const body = extended ? 16 : 8;
        if (length < body || length > end - pos) return false;
        if (type === containers[depth] && !(await boxes(pos + body + (depth === 0 ? 4 : 0), pos + length, depth + 1)))
          return false;
        if (depth === 3 && type === 0x69737065) {
          if (length < body + 12 || !check(box.getUint32(body + 4), box.getUint32(body + 8))) return false;
          found = true;
        }
        pos += length;
      }
      return true;
    }
    return (await boxes(0, size, 0)) && found;
  }
  return false;
}
