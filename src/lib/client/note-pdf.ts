import type { PdfPage } from "./pdf-document";
import type { EditorPresentationControl } from "@/lib/editor/kakdela-editor";

// Freeze the live editor before autosave or navigation can replace its DOM.
// As in KakDela's note-pdf, use the presentation view, never parse note HTML.
export function captureNote(control: EditorPresentationControl, title: string, audioLabel: string) {
  const root = document.createElement("article");
  const heading = document.createElement("h1");
  heading.textContent = title;
  heading.style.cssText = "font-size:26px;font-weight:650;line-height:1.25;margin:0 0 24px";
  const content = control.capture();
  for (const node of content.querySelectorAll(".kakdela-audio")) {
    const label = document.createElement("p");
    label.textContent = audioLabel;
    node.replaceWith(label);
  }
  for (const node of content.querySelectorAll(".label")) {
    if (node.classList.contains("ordered")) continue;
    node.textContent = node.classList.contains("checked")
      ? "[x]"
      : node.classList.contains("unchecked")
        ? "[ ]"
        : node.classList.contains("canceled")
          ? "[-]"
          : "•";
  }
  for (const node of content.querySelectorAll("script,style,iframe,object,embed,video,audio,source,svg,link,meta"))
    node.remove();
  for (const block of content.querySelectorAll(".milkdown-image-block"))
    if (!block.querySelector("img[src]")) block.remove();
  for (const element of content.querySelectorAll("*")) {
    for (const attr of element.getAttributeNames()) if (/^on/i.test(attr)) element.removeAttribute(attr);
  }
  for (const image of content.querySelectorAll("img")) {
    image.removeAttribute("srcset");
    if (
      !/^(?:asset:\/\/localhost\/|https?:\/\/asset\.localhost\/|blob:|data:image\/(?:jpeg|png|gif|webp|avif);)/i.test(
        image.src,
      )
    ) {
      image.replaceWith(document.createTextNode(image.alt));
      continue;
    }
    // The asset protocol has a different origin from the WebView. Request a
    // fresh CORS-enabled image before painting, even when the editor cached it.
    const src = image.src;
    image.removeAttribute("src");
    image.crossOrigin = "anonymous";
    image.loading = "eager";
    image.src = src;
  }
  const style = getComputedStyle(document.body);
  root.style.cssText =
    "position:fixed;left:-10000px;top:0;width:672px;pointer-events:none;overflow-wrap:anywhere;z-index:-1";
  root.style.color = style.color;
  root.style.backgroundColor =
    getComputedStyle(document.documentElement).getPropertyValue("--background") || style.backgroundColor;
  root.style.fontFamily = style.fontFamily;
  root.inert = true;
  root.append(heading, content);
  return root;
}

// A4 at 96 CSS dpi with 16 mm margins. Convert CSS colors (including
// oklch) to sRGB using the WebView, independent of the current theme.
const height = 1000;
type Run = { top: number; bottom: number; outline?: boolean; paint(page: PdfPage, start: number, end: number): void };
function palette() {
  const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
  const colors = new Map<string, string>();
  return (value: string) => {
    if (!colors.has(value)) {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = value;
      ctx.fillRect(0, 0, 1, 1);
      colors.set(
        value,
        Array.from(ctx.getImageData(0, 0, 1, 1).data.slice(0, 3), (v) => (v / 255).toFixed(3)).join(" "),
      );
    }
    return colors.get(value)!;
  };
}
function layout(root: HTMLElement, rgb: ReturnType<typeof palette>, supports: (c: string) => boolean) {
  const bounds = root.getBoundingClientRect();
  const runs: Run[] = [];
  function add(run: Run) {
    if (runs.length >= 150000) throw new Error("PDF layout size");
    runs.push(run);
  }
  const range = document.createRange();
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node instanceof HTMLElement) {
      const box = node.getBoundingClientRect();
      const x = box.left - bounds.left,
        top = box.top - bounds.top,
        bottom = top + box.height;
      const element = node;
      if (element instanceof HTMLImageElement) {
        if (!box.width || !box.height) continue;
        add({
          top,
          bottom,
          paint(page) {
            const canvas = document.createElement("canvas");
            canvas.width = Math.max(1, Math.min(element.naturalWidth, Math.round(box.width * 2)));
            canvas.height = Math.max(1, Math.min(element.naturalHeight, Math.round(box.height * 2)));
            const ctx = canvas.getContext("2d")!;
            ctx.fillStyle = getComputedStyle(root).backgroundColor;
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            ctx.drawImage(element, 0, 0, canvas.width, canvas.height);
            const data = canvas.toDataURL("image/jpeg", 0.95);
            if (!data.startsWith("data:image/jpeg;base64,")) throw new Error("PDF image");
            page.image(
              x,
              top,
              box.width,
              box.height,
              atob(data.split(",")[1]),
              canvas.width,
              canvas.height,
              undefined,
              element.closest("a")?.getAttribute("href") ?? undefined,
            );
          },
        });
      } else if (element.matches("td,th,blockquote,pre,hr")) {
        const color = getComputedStyle(element).color;
        const quote = element.matches("blockquote");
        add({
          top,
          bottom,
          outline: !element.matches("td,th") || box.height > height,
          paint(page, start, end) {
            const begin = Math.max(start, top);
            page.border(x, begin, quote ? 2 : box.width, Math.min(end, bottom) - begin, rgb(color));
          },
        });
      }
      continue;
    }
    if (!(node instanceof Text) || !node.length) continue;
    const style = getComputedStyle(node.parentElement!);
    const size = parseFloat(style.fontSize);
    const color = style.color;
    const link = node.parentElement?.closest("a")?.getAttribute("href") ?? undefined;
    const strike = !!node.parentElement?.closest("del,s,.list-item:has(> .label-wrapper > .checked)");
    // Split at visual line boundaries. A long word or code line may wrap mid-token.
    for (const part of node.data.matchAll(/\S+/gu)) {
      let start = part.index;
      const limit = start + part[0].length;
      while (start < limit) {
        const supported = supports(String.fromCodePoint(node.data.codePointAt(start)!));
        let end = start;
        while (end < limit && end - start < 512) {
          const c = String.fromCodePoint(node.data.codePointAt(end)!);
          if (supports(c) !== supported) break;
          end += c.length;
        }
        range.setStart(node, start);
        range.setEnd(node, end);
        let next = end;
        if (range.getClientRects().length > 1) {
          let low = start + 1,
            high = end;
          while (low < high) {
            const mid = Math.ceil((low + high) / 2);
            range.setEnd(node, mid);
            if (range.getClientRects().length > 1) high = mid - 1;
            else low = mid;
          }
          next = low;
          if (next < end && /[\udc00-\udfff]/.test(node.data[next])) next += next - start === 1 ? 1 : -1;
          range.setEnd(node, next);
        }
        const rect = range.getBoundingClientRect();
        const x = rect.left - bounds.left,
          top = rect.top - bounds.top,
          bottom = top + rect.height;
        const word = node.data.slice(start, next);
        if (rect.width > 0)
          add({
            top,
            bottom,
            paint(page) {
              if (!supported) {
                // Only glyphs missing from the bundled Inter subset (e.g. emoji)
                // need the OS fallback. Preserve their UTF-16 as PDF ActualText.
                const image = document.createElement("canvas");
                image.width = Math.ceil(rect.width * 3);
                image.height = Math.ceil(rect.height * 3);
                const ctx = image.getContext("2d")!;
                ctx.scale(3, 3);
                ctx.fillStyle = getComputedStyle(root).backgroundColor;
                ctx.fillRect(0, 0, rect.width, rect.height);
                ctx.font = [style.fontStyle, style.fontWeight, style.fontSize, style.fontFamily].join(" ");
                ctx.fillStyle = color;
                ctx.textBaseline = "middle";
                ctx.fillText(word, 0, rect.height / 2, rect.width);
                page.image(
                  x,
                  top,
                  rect.width,
                  rect.height,
                  atob(image.toDataURL("image/jpeg", 0.98).split(",")[1]),
                  image.width,
                  image.height,
                  word,
                  link,
                );
                return;
              }
              page.text(
                word,
                x,
                top,
                rect.width,
                rect.height,
                size,
                rgb(color),
                Number(style.fontWeight) >= 550,
                style.fontStyle === "italic",
                strike,
                link,
              );
            },
          });
        start = next;
      }
    }
  }
  return runs;
}

export async function renderPdf(root: HTMLElement) {
  for (const el of root.querySelectorAll<HTMLElement>("*")) {
    el.style.maxWidth = "100%";
    el.style.minWidth = "0";
    if (el.matches("table")) {
      el.style.tableLayout = "fixed";
      el.style.width = "100%";
    }
    if (el.matches("pre,code,td,th")) {
      el.style.whiteSpace = "pre-wrap";
      el.style.overflowWrap = "anywhere";
    }
    if (el.matches("img")) {
      el.style.maxHeight = "920px";
      el.style.height = "auto";
      el.style.objectFit = "contain";
    }
  }
  document.body.append(root);
  try {
    await document.fonts.ready;
    await Promise.all([...root.querySelectorAll("img")].map((image) => image.decode()));
    const { pdfDocument } = await import("./pdf-document");
    const pdf = pdfDocument(root.textContent);
    const rgb = palette();
    const background = rgb(getComputedStyle(root).backgroundColor);
    const runs = layout(root, rgb, pdf.supports);
    let start = 0;
    const total = runs.reduce((v, r) => Math.max(v, r.bottom), 1);
    const byTop = runs.sort((a, b) => a.top - b.top);
    let first = 0;
    while (start < total) {
      let end = start + height;
      while (first < byTop.length && byTop[first].bottom <= start) first++;
      let last = first;
      while (last < byTop.length && byTop[last].top < end) last++;
      const visible = byTop.slice(first, last);
      for (let i = visible.length - 1; i >= 0; i--) {
        const run = visible[i];
        if (!run.outline && run.top > start && run.top < end && run.bottom > end) end = run.top;
      }
      pdf.page(start, background, (page) => {
        for (const run of visible)
          if (run.bottom > start && run.top < end && (run.outline || run.top >= start)) run.paint(page, start, end);
      });
      start = end;
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    return pdf.encode();
  } finally {
    root.remove();
  }
}
