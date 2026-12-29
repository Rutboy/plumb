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
      ? "☑"
      : node.classList.contains("unchecked")
        ? "☐"
        : node.classList.contains("canceled")
          ? "☒"
          : "•";
  }
  for (const node of content.querySelectorAll("script,style,iframe,object,embed,video,audio,source,svg,link,meta"))
    node.remove();
  for (const block of content.querySelectorAll(".milkdown-image-block"))
    if (!block.querySelector("img[src]")) block.remove();
  for (const link of content.querySelectorAll<HTMLAnchorElement>("a[href]")) {
    const href = link.getAttribute("href") ?? "";
    if (/^(?:https?:\/\/|mailto:|tel:)/i.test(href) && href !== link.textContent)
      link.append(document.createTextNode(" (" + href + ")"));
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

// A4 at 96 CSS dpi, 16 mm margins. Paint measured text runs and local images
// at twice the layout resolution. Both desktop WebViews use this same path.
const width = 672,
  height = 1000,
  scale = 2;
type Run = { top: number; bottom: number; paint(ctx: CanvasRenderingContext2D): void };
function layout(root: HTMLElement) {
  const bounds = root.getBoundingClientRect();
  const runs: Run[] = [];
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
        runs.push({ top, bottom, paint: (ctx) => ctx.drawImage(element, x, top, box.width, box.height) });
      } else if (element.matches("td,th,blockquote,pre,hr")) {
        const color = getComputedStyle(element).color;
        const quote = element.matches("blockquote");
        runs.push({
          top,
          bottom,
          paint(ctx) {
            ctx.save();
            ctx.globalAlpha = 0.32;
            ctx.strokeStyle = color;
            ctx.strokeRect(x, top, quote ? 2 : box.width, box.height);
            ctx.restore();
          },
        });
      }
      continue;
    }
    if (!(node instanceof Text) || !node.length) continue;
    const style = getComputedStyle(node.parentElement!);
    const font = [style.fontStyle, style.fontWeight, style.fontSize, style.fontFamily].join(" ");
    const color = style.color;
    const link = !!node.parentElement?.closest("a");
    const strike = !!node.parentElement?.closest("del,s,.list-item:has(> .label-wrapper > .checked)");
    // Split at visual line boundaries. A long word or code line may wrap mid-token.
    for (const part of node.data.matchAll(/\S+/gu)) {
      let start = part.index;
      const end = start + part[0].length;
      while (start < end) {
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
          range.setEnd(node, next);
        }
        const rect = range.getBoundingClientRect();
        const x = rect.left - bounds.left,
          top = rect.top - bounds.top,
          bottom = top + rect.height;
        const word = node.data.slice(start, next);
        if (rect.width > 0)
          runs.push({
            top,
            bottom,
            paint(ctx) {
              ctx.font = font;
              ctx.fillStyle = color;
              ctx.textBaseline = "middle";
              ctx.fillText(word, x, (top + bottom) / 2, rect.width + 1);
              if (link || strike) ctx.fillRect(x, strike ? (top + bottom) / 2 : bottom - 1, rect.width, 1);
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
    const runs = layout(root);
    const canvas = document.createElement("canvas");
    canvas.width = width * scale;
    canvas.height = height * scale;
    const ctx = canvas.getContext("2d")!;
    ctx.scale(scale, scale);
    const pages: string[] = [];
    let start = 0;
    const total = runs.reduce((v, r) => Math.max(v, r.bottom), 1);
    const byTop = [...runs].sort((a, b) => b.top - a.top);
    while (start < total) {
      let end = start + height;
      // Keep lines and images whole. Large table and code outlines can continue.
      for (const run of byTop) {
        if (run.top > start && run.top < end && run.bottom > end && run.bottom - run.top < height) end = run.top;
      }
      ctx.clearRect(0, 0, width, height);
      ctx.fillStyle = getComputedStyle(root).backgroundColor;
      ctx.fillRect(0, 0, width, height);
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, width, end - start);
      ctx.clip();
      ctx.translate(0, -start);
      for (const run of runs) if (run.bottom > start && run.top < end) run.paint(ctx);
      ctx.restore();
      pages.push(atob(canvas.toDataURL("image/jpeg", 0.94).split(",")[1]));
      start = end;
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    return encodePages(pages);
  } finally {
    root.remove();
  }
}

// PDF 1.4 with one DCT image per page. Only fixed operators and canvas bytes
// enter the PDF. No active content, URLs, external resources or font references.
export function encodePages(pages: string[]) {
  let output = "%PDF-1.4\n";
  const offsets = [0];
  function object(value: string) {
    offsets.push(output.length);
    output += offsets.length - 1 + " 0 obj\n" + value + "\nendobj\n";
  }
  object("<< /Type /Catalog /Pages 2 0 R >>");
  object(
    "<< /Type /Pages /Count " + pages.length + " /Kids [" + pages.map((_, i) => 3 + i * 3 + " 0 R").join(" ") + "] >>",
  );
  for (const data of pages) {
    const id = offsets.length;
    object(
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /Note " +
        (id + 1) +
        " 0 R >> >> /Contents " +
        (id + 2) +
        " 0 R >>",
    );
    object(
      "<< /Type /XObject /Subtype /Image /Width " +
        width * scale +
        " /Height " +
        height * scale +
        " /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length " +
        data.length +
        " >>\nstream\n" +
        data +
        "\nendstream",
    );
    const draw = "q 504 0 0 750 45 46 cm /Note Do Q";
    object("<< /Length " + draw.length + " >>\nstream\n" + draw + "\nendstream");
  }
  const xref = output.length;
  output += "xref\n0 " + offsets.length + "\n0000000000 65535 f \n";
  for (const offset of offsets.slice(1)) output += String(offset).padStart(10, "0") + " 00000 n \n";
  return btoa(output + "trailer\n<< /Size " + offsets.length + " /Root 1 0 R >>\nstartxref\n" + xref + "\n%%EOF");
}
