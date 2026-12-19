/** A detached, synchronous snapshot: never reads storage or changes editor state. */
export type EditorPresentationControl = { capture(): HTMLElement };

export function captureEditorPresentation(source: HTMLElement): HTMLElement {
  if (source.querySelector(".image-upload-placeholder")) throw new Error("IMAGE_PENDING");
  const copy = source.cloneNode(true) as HTMLElement;
  copy.querySelectorAll<HTMLElement>(".editor-note-file-host").forEach((element) => {
    const label = element.dataset.noteFilePrintLabel;
    if (!label) {
      element.remove();
      return;
    }
    element.removeAttribute("data-note-file-print-label");
    const content = element.ownerDocument.createElement("p");
    content.textContent = label;
    element.replaceWith(content);
  });
  const sourceInputs = source.querySelectorAll<HTMLInputElement>("input.caption-input");
  copy.querySelectorAll<HTMLInputElement>("input.caption-input").forEach((input, index) => {
    const caption = document.createElement("div");
    caption.className = input.className;
    caption.textContent = sourceInputs[index].value;
    if (caption.textContent) input.replaceWith(caption);
    else input.remove();
  });
  copy
    .querySelectorAll(
      [
        "button",
        "input",
        "textarea",
        "[data-pdf-exclude]",
        ".milkdown-table-block .handle",
        ".drag-preview",
        ".column-resize-handle",
        ".milkdown-image-block .operation",
        ".image-resize-handle",
        ".image-edit",
        ".empty-image-inline",
        ".ProseMirror-gapcursor",
        ".prosemirror-virtual-cursor",
        ".ProseMirror-separator",
        ".kakdela-editor-drop-cursor",
        ".milkdown-diff-controls",
        ".milkdown-diff-controls-block",
      ].join(","),
    )
    .forEach((element) => element.remove());
  for (const element of [copy, ...copy.querySelectorAll<HTMLElement>("*")]) {
    for (const name of [...element.classList]) {
      if (
        /^(?:ProseMirror-(?:focused|selectednode)|selectedCell|selected|kakdela-ai-scope-.+|kakdela-block-transform-preview|kakdela-slash-placeholder)$/.test(
          name,
        )
      )
        element.classList.remove(name);
    }
    for (const name of ["contenteditable", "tabindex", "data-placeholder", "spellcheck"]) element.removeAttribute(name);
  }
  const wrapper = document.createElement("div");
  wrapper.className = "markdown-editor kakdela-editor kakdela-pdf is-desktop-experience";
  const milkdown = document.createElement("div");
  milkdown.className = "milkdown";
  milkdown.append(copy);
  wrapper.append(milkdown);
  return wrapper;
}
