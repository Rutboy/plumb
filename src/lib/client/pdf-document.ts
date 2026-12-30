// Static instances of public/fonts/inter-public.836a45fb12dd.woff2 (OFL 1.1).
// The metrics and glyph indices come from the same TTF bytes as FontFile2.
import fonts from "./inter-pdf.json";

const hex = (value: number) => value.toString(16).padStart(4, "0");
const utf16 = (text: string) =>
  text
    .split("")
    .map((c) => hex(c.charCodeAt(0)))
    .join("");
const number = (value: number) => {
  if (!Number.isFinite(value)) throw new Error("PDF layout");
  return String(Math.round(value * 1000) / 1000);
};
const stream = (data: string, properties = "") =>
  "<< " + properties + " /Length " + data.length + " >>\nstream\n" + data + "\nendstream";
type Font = {
  name: string;
  box: number[];
  ascent: number;
  descent: number;
  capHeight: number;
  chars: Record<string, number[]>;
  font: string;
};
type Insert = (body: string) => string;

function embed(face: Font, insert: Insert, extra = "") {
  const bytes = atob(face.font);
  const file = insert(stream(bytes, "/Length1 " + bytes.length));
  const descriptor = insert(
    "<< /Type /FontDescriptor /FontName /" +
      face.name +
      " /Flags 32 /FontBBox [" +
      face.box.join(" ") +
      "] /ItalicAngle 0 /Ascent " +
      face.ascent +
      " /Descent " +
      face.descent +
      " /CapHeight " +
      face.capHeight +
      " /StemV 90 /FontFile2 " +
      file +
      " >>",
  );
  const entries = Object.entries(face.chars).slice(1);
  // Reserve CIDs for invisible search text under system-rendered glyphs.
  // Their visible form stays in the image. No system font is redistributed.
  const native = entries.length;
  for (const c of new Set(extra)) {
    const code = String(c.codePointAt(0));
    if (!face.chars[code] && entries.length < 65535) entries.push([code, face.chars["63"]]);
  }
  const widths: number[] = [];
  let map = "\0\0",
    cmap =
      "/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n/CMapName /Plumb def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n";
  const glyphs = new Map<string, { cid: string; width: number }>();
  for (let i = 0; i < entries.length; i++) {
    const [code, [gid, width]] = entries[i];
    const cid = hex(i + 1);
    glyphs.set(String.fromCodePoint(Number(code)), { cid, width });
    widths.push(width);
    map += String.fromCharCode(gid >> 8, gid & 255);
    if (i % 100 === 0) cmap += Math.min(100, entries.length - i) + " beginbfchar\n";
    cmap += "<" + cid + "> <" + utf16(String.fromCodePoint(Number(code))) + ">\n";
    if (i % 100 === 99 || i === entries.length - 1) cmap += "endbfchar\n";
  }
  const unicode = insert(stream(cmap + "endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend"));
  const cidFont = insert(
    "<< /Type /Font /Subtype /CIDFontType2 /BaseFont /" +
      face.name +
      " /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor " +
      descriptor +
      " /CIDToGIDMap " +
      insert(stream(map)) +
      " /W [1 [" +
      widths.join(" ") +
      "]] >>",
  );
  const ref = insert(
    "<< /Type /Font /Subtype /Type0 /BaseFont /" +
      face.name +
      " /Encoding /Identity-H /DescendantFonts [" +
      cidFont +
      "] /ToUnicode " +
      unicode +
      " >>",
  );
  return { ref, glyphs, native };
}

export function externalUri(value: string) {
  if (/[\p{Cc}\\]|%(?:0[0-9a-f]|1[0-9a-f]|7f)/iu.test(value) || value.trim() !== value) return;
  try {
    const url = new URL(value);
    if (url.username || url.password) return;
    if (url.protocol === "mailto:" || url.protocol === "tel:") {
      if (!url.pathname || url.pathname.startsWith("/") || url.host || /^(?:mailto|tel):\/\//i.test(value)) return;
    } else if (!/^https?:\/\/[^/]/i.test(value) || !["http:", "https:"].includes(url.protocol)) return;
    return Array.from(new TextEncoder().encode(url.href), (b) => b.toString(16).padStart(2, "0")).join("");
  } catch {
    return;
  }
}

export type PdfPage = ReturnType<typeof newPage>;
function newPage(
  insert: Insert,
  action: (url: string) => string | undefined,
  faces: ReturnType<typeof embed>[],
  start: number,
  background: string,
) {
  const images: string[] = [],
    links: string[] = [];
  let ops = background + " rg 0 0 595 842 re f\n";
  const left = (x: number) => 45 + x * 0.75,
    y = (v: number) => 796 - (v - start) * 0.75;
  function box(x: number, top: number, w: number, h: number) {
    return [left(x), y(top + h), w * 0.75, h * 0.75].map(number).join(" ");
  }
  function annotate(href: string | undefined, x: number, top: number, w: number, h: number) {
    const uri = href && action(href);
    if (uri) {
      const rect = [left(x), y(top + h), left(x + w), y(top)].map(number).join(" ");
      links.push(insert("<< /Type /Annot /Subtype /Link /Rect [" + rect + "] /Border [0 0 0] /A " + uri + " >>"));
    }
    return uri;
  }
  return {
    border(x: number, top: number, w: number, h: number, color: string) {
      ops += color + " RG 0.45 w " + box(x, top, w, h) + " re S\n";
    },
    image(
      x: number,
      top: number,
      w: number,
      h: number,
      bytes: string,
      width: number,
      height: number,
      actual?: string,
      href?: string,
    ) {
      annotate(href, x, top, w, h);
      const key = "/Im" + images.length;
      images.push(
        key +
          " " +
          insert(
            stream(
              bytes,
              "/Type /XObject /Subtype /Image /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Width " +
                width +
                " /Height " +
                height,
            ),
          ),
      );
      if (actual) {
        ops += "/Span << /ActualText <FEFF" + utf16(actual) + "> >> BDC\n";
        // PDFium skips image-only ActualText. Give each scalar a text position
        // and a ToUnicode mapping, including UTF-16 surrogate pairs.
        const chars = Array.from(actual, (c) => faces[0].glyphs.get(c));
        const advance = chars.reduce((sum, c) => sum + (c?.width ?? 0), 0);
        if (advance && chars.every(Boolean)) {
          ops +=
            "q BT /F0 1 Tf 3 Tr " +
            [(w * 750) / advance, 0, 0, h * 0.6, left(x), y(top + h * 0.78)].map(number).join(" ") +
            " Tm <" +
            chars.map((c) => c!.cid).join("") +
            "> Tj ET Q\n";
        }
      }
      ops += "q " + [w * 0.75, 0, 0, h * 0.75, left(x), y(top + h)].map(number).join(" ") + " cm " + key + " Do Q\n";
      if (actual) ops += "EMC\n";
    },
    text(
      word: string,
      x: number,
      top: number,
      w: number,
      h: number,
      size: number,
      color: string,
      bold: boolean,
      italic: boolean,
      strike: boolean,
      href?: string,
    ) {
      const index = bold ? 1 : 0;
      const face = faces[index];
      const chars = Array.from(word, (c) => face.glyphs.get(c) ?? face.glyphs.get("?")!);
      const advance = (chars.reduce((sum, c) => sum + c.width, 0) * size) / 1000;
      if (!advance) return;
      const baseline = y(top + h / 2 + size * 0.36);
      ops +=
        color +
        " rg BT /F" +
        index +
        " " +
        number(size * 0.75) +
        " Tf " +
        [w / advance, 0, italic ? 0.2 : 0, 1, left(x), baseline].map(number).join(" ") +
        " Tm <" +
        chars.map((c) => c.cid).join("") +
        "> Tj ET\n";
      const uri = annotate(href, x, top, w, h);
      if (uri || strike) ops += box(x, top + (strike ? h / 2 : h - 1), w, 1) + " re f\n";
    },
    finish() {
      return insert(
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F0 " +
          faces[0].ref +
          " /F1 " +
          faces[1].ref +
          " >> /XObject << " +
          images.join(" ") +
          " >> >> /Annots [" +
          links.join(" ") +
          "] /Contents " +
          insert(stream(ops)) +
          " >>",
      );
    },
  };
}

export function pdfDocument(text = "") {
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", ""];
  let bytes = 0;
  const insert: Insert = (body) => {
    bytes += body.length + 64;
    if (bytes > 71 * 1024 * 1024) throw new Error("PDF size");
    return objects.push(body) + " 0 R";
  };
  const actions = new Map<string, string | undefined>();
  function action(href: string) {
    if (!actions.has(href)) {
      const uri = externalUri(href);
      actions.set(href, uri ? insert("<< /S /URI /URI <" + uri + "> >>") : undefined);
    }
    return actions.get(href);
  }
  const faces = fonts.map((f, i) => embed(f, insert, i === 0 ? text : ""));
  const pages: string[] = [];
  return {
    supports: (c: string) => Number.parseInt(faces[0].glyphs.get(c)?.cid ?? "", 16) <= faces[0].native,
    page(start: number, background: string, draw: (page: PdfPage) => void) {
      const page = newPage(insert, action, faces, start, background);
      draw(page);
      pages.push(page.finish());
    },
    encode() {
      objects[1] = "<< /Type /Pages /Count " + pages.length + " /Kids [" + pages.join(" ") + "] >>";
      let output = "%PDF-1.4\n%\xff\xff\xff\xff\n";
      let offsets = "0000000000 65535 f \n";
      for (const [i, body] of objects.entries()) {
        offsets += String(output.length).padStart(10, "0") + " 00000 n \n";
        output += i + 1 + " 0 obj\n" + body + "\nendobj\n";
      }
      const count = objects.length + 1;
      return btoa(
        output +
          "xref\n0 " +
          count +
          "\n" +
          offsets +
          "trailer\n<< /Size " +
          count +
          " /Root 1 0 R >>\nstartxref\n" +
          output.length +
          "\n%%EOF",
      );
    },
  };
}
