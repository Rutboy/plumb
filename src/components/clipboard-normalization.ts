import { parseManagedImageHref } from "@/lib/images/markdown";
import { getLanguage, tFor } from "../i18n";

const INTERNAL_SLICE_ATTRIBUTE = "data-pm-slice";

function unwrap(element: Element) {
  element.replaceWith(...Array.from(element.childNodes));
}

function wrapContents(element: Element, tagName: "strong" | "em" | "del") {
  if (element.matches(tagName)) return;

  const wrapper = element.ownerDocument.createElement(tagName);
  wrapper.append(...Array.from(element.childNodes));
  element.append(wrapper);
}

function hasBoldStyle(style: CSSStyleDeclaration) {
  return /^(bold(er)?|[5-9]\d{2,})$/i.test(style.fontWeight.trim());
}

function hasItalicStyle(style: CSSStyleDeclaration) {
  return /^(italic|oblique)/i.test(style.fontStyle.trim());
}

function hasStrikethroughStyle(style: CSSStyleDeclaration) {
  return (
    style.textDecorationLine.split(/\s+/).includes("line-through") ||
    /(^|\s)line-through(\s|$)/.test(style.textDecoration)
  );
}

function normalizeGoogleDocsWrappers(fragment: DocumentFragment) {
  fragment.querySelectorAll<HTMLElement>("[id^='docs-internal-guid']").forEach((element) => {
    if (element.matches("b, strong")) unwrap(element);
  });

  fragment.querySelectorAll("div").forEach((element) => {
    const meaningfulChildren = Array.from(element.childNodes).filter(
      (node) => node.nodeType !== Node.TEXT_NODE || node.textContent?.trim(),
    );
    if (meaningfulChildren.length === 1 && meaningfulChildren[0] instanceof HTMLTableElement) {
      unwrap(element);
    }
  });
}

function normalizeTaskListItem(element: Element) {
  if (!(element instanceof HTMLLIElement)) return;

  const checkbox = Array.from(element.children).find(
    (child) => child instanceof HTMLInputElement && child.type === "checkbox",
  );
  if (!(checkbox instanceof HTMLInputElement)) return;

  element.dataset.itemType = "task";
  element.dataset.checked = String(checkbox.checked || checkbox.hasAttribute("checked"));
  checkbox.remove();
}

function replaceConflictingSemanticTag(element: HTMLElement) {
  const tagName = element.tagName.toLowerCase();
  const hasNormalWeight = /^(normal|[1-4]00)$/.test(element.style.fontWeight.trim());
  const hasNormalStyle = element.style.fontStyle.trim() === "normal";
  const disablesStrike = element.style.textDecoration.includes("none");

  if (
    ((tagName === "b" || tagName === "strong") && hasNormalWeight) ||
    ((tagName === "i" || tagName === "em") && hasNormalStyle) ||
    ((tagName === "del" || tagName === "s" || tagName === "strike") && disablesStrike)
  ) {
    const span = element.ownerDocument.createElement("span");
    span.append(...Array.from(element.childNodes));
    element.replaceWith(span);
    return span;
  }

  return element;
}

function allowedAttribute(element: Element, name: string) {
  const tagName = element.tagName.toLowerCase();
  if (
    (tagName === "sup" && element.getAttribute("data-type") === "footnote_reference") ||
    (tagName === "dl" && element.getAttribute("data-type") === "footnote_definition")
  ) {
    return name === "data-type" || name === "data-label";
  }

  if (tagName === "a") return name === "href" || name === "title";
  if (tagName === "img") return name === "src" || name === "alt" || name === "title";
  if (tagName === "ol") return name === "start";
  if (tagName === "li") {
    return name === "value" || name === "data-item-type" || name === "data-checked";
  }
  if (tagName === "td" || tagName === "th") {
    return name === "colspan" || name === "rowspan" || name === "style";
  }

  return false;
}

/**
 * Removes source-app presentation from external HTML while retaining the
 * structure and marks that Milkdown can round-trip through Markdown.
 */
export function normalizePastedHtml(html: string, onImageFallback?: (count: number) => void) {
  const template = document.createElement("template");
  template.innerHTML = html;

  // ProseMirror's own clipboard HTML carries structural metadata that is
  // required for lossless in-editor copy/paste, including task list attrs.
  if (template.content.querySelector(`[${INTERNAL_SLICE_ATTRIBUTE}]`)) {
    template.remove();
    return html;
  }

  normalizeGoogleDocsWrappers(template.content);
  template.content.querySelectorAll("script, style, link, meta, iframe, object, embed").forEach((element) => {
    element.remove();
  });

  let imageFallbacks = 0;
  const t = tFor(getLanguage());
  template.content.querySelectorAll("img").forEach((image) => {
    const src = image.getAttribute("src") ?? "";
    // Reuse already canonical product media; the authenticated image route
    // still owns authorization. A URL alone is no transferable clipboard File.
    // Never fetch arbitrary external URLs (or persist temporary data/blob URLs).
    if (parseManagedImageHref(src)) return;
    imageFallbacks += 1;
    const alt = image.getAttribute("alt");
    const meaning = alt?.trim() ? `[${t("Image description")}: ${alt}]` : `[${t("Unavailable image")}]`;
    image.replaceWith(template.ownerDocument.createTextNode(meaning));
  });

  Array.from(template.content.querySelectorAll<HTMLElement>("*")).forEach((originalElement) => {
    const element = replaceConflictingSemanticTag(originalElement);
    normalizeTaskListItem(element);

    const { style } = element;
    if (hasBoldStyle(style)) wrapContents(element, "strong");
    if (hasItalicStyle(style)) wrapContents(element, "em");
    if (hasStrikethroughStyle(style)) wrapContents(element, "del");

    const tableAlignment =
      element.matches("th, td") && /^(left|center|right)$/.test(style.textAlign) ? style.textAlign : "";

    Array.from(element.attributes).forEach((attribute) => {
      if (!allowedAttribute(element, attribute.name)) element.removeAttribute(attribute.name);
    });

    if (tableAlignment) element.setAttribute("style", `text-align: ${tableAlignment}`);
    else element.removeAttribute("style");
  });

  template.content.querySelectorAll("span, font").forEach((element) => {
    if (element.attributes.length === 0) unwrap(element);
  });

  const normalized = template.innerHTML;
  template.remove();
  if (imageFallbacks) onImageFallback?.(imageFallbacks);
  return normalized;
}
