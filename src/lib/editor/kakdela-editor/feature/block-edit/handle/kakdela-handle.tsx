"use client";

import { editorText } from "@/i18n";
import { autoUpdate, computePosition, flip, offset, shift } from "@floating-ui/dom";
import type { Ctx } from "@milkdown/kit/ctx";
import type { ActiveNode } from "@milkdown/kit/plugin/block";
import { NodeSelection, type EditorState, type PluginView } from "@milkdown/kit/prose/state";
import type { EditorView } from "@milkdown/kit/prose/view";
import {
  CheckSquare2,
  GripVertical,
  Heading1,
  Heading2,
  Heading3,
  Heading4,
  Heading5,
  Heading6,
  List,
  ListOrdered,
  PanelTop,
  Pilcrow,
  Plus,
  Quote,
  Replace,
  type LucideIcon,
} from "lucide-react";
import { createRoot, type Root } from "react-dom/client";
import { flushSync } from "react-dom";
import { useId, useRef } from "react";
import type React from "react";
import { menuAPI } from "../menu";
import { prepareBlockMenuTarget } from "../menu/prepare";
import { blockTransformPreviewKey } from "../transform-preview";
import { firstLineAnchorRect } from "./first-line-anchor";
import { isCaretNavigationKey } from "../../../utils/native-selection";
import { getBlockHandlePosition } from "../../../commands/block-position";
import { getBlockTarget, getTableBlockPosition, type BlockTarget } from "../../../commands/block-target";
import { getBlockMove } from "../../../commands/move-block";
import { subscribeLinkEdit, subscribeLinkPreview, subscribeSelectionToolbar } from "../../../utils/selection-toolbar";
import {
  blockTransformLabels,
  blockTransformTypes,
  canRunBlockTransform,
  canTransformBlockNode,
  getBlockTransformContextAtPosition,
  getBlockTransformTargets,
  getBlockTransformPreviewRanges,
  getCurrentBlockTransformType,
  runBlockTransform,
  type BlockTransformType,
} from "../../../commands/block";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import {
  blockTargetLabel,
  closeBlockActions,
  commitBlockMove,
  getBlockActions,
  getBlockActionsPopupRole,
  getMoveBoundaryAtCoords,
  openBlockActions,
} from "../block-actions";
import { BlockActionsMenu, blockActionsLabel } from "../block-actions-menu";
import { BLOCK_MOVE_DRAG_TYPE, isBlockMoveDrag } from "../drag-data";

const transformIcons: Record<BlockTransformType, LucideIcon> = {
  paragraph: Pilcrow,
  "heading-1": Heading1,
  "heading-2": Heading2,
  "heading-3": Heading3,
  "heading-4": Heading4,
  "heading-5": Heading5,
  "heading-6": Heading6,
  blockquote: Quote,
  callout: PanelTop,
  "bullet-list": List,
  "ordered-list": ListOrdered,
  "task-list": CheckSquare2,
};

const textTransformTypes: BlockTransformType[] = [
  "paragraph",
  "heading-1",
  "heading-2",
  "heading-3",
  "blockquote",
  "callout",
];
const listTransformTypes: BlockTransformType[] = ["bullet-list", "ordered-list", "task-list"];

function stopActionMouseDown(event: React.MouseEvent<HTMLButtonElement>) {
  event.preventDefault();
  event.stopPropagation();
  event.nativeEvent.stopImmediatePropagation();
}

function ActionTooltip({ label, children }: { label: string; children: React.ReactElement }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent className="pointer-events-none" side="top" sideOffset={8}>
        {label}
      </TooltipContent>
    </Tooltip>
  );
}

function TransformMenuContent({
  sourceType,
  allowedTransforms,
  onTransform,
  focusEditor,
}: {
  sourceType: BlockTransformType | null;
  allowedTransforms: Set<BlockTransformType>;
  onTransform(type: BlockTransformType): void;
  focusEditor(): void;
}) {
  const renderTransformItem = (type: BlockTransformType) => {
    const Icon = transformIcons[type];
    return (
      <DropdownMenuRadioItem
        key={type}
        value={type}
        disabled={!allowedTransforms.has(type)}
        onSelect={() => onTransform(type)}
        className="editor-block-type-menu-item"
      >
        <Icon aria-hidden="true" />
        {blockTransformLabels[type]}
      </DropdownMenuRadioItem>
    );
  };

  return (
    <DropdownMenuContent
      className="kakdela-editor editor-block-type-menu"
      align="start"
      side="bottom"
      sideOffset={8}
      collisionPadding={8}
      aria-label={editorText("Преобразовать блок")}
      onCloseAutoFocus={(event) => {
        event.preventDefault();
        focusEditor();
      }}
    >
      <DropdownMenuLabel>{editorText("Преобразовать в")}</DropdownMenuLabel>
      <DropdownMenuRadioGroup value={sourceType ?? ""}>
        <DropdownMenuGroup>{textTransformTypes.map(renderTransformItem)}</DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>{listTransformTypes.map(renderTransformItem)}</DropdownMenuGroup>
      </DropdownMenuRadioGroup>
    </DropdownMenuContent>
  );
}

function EditorBlockHandle({
  view,
  active,
  activePosition,
  hasTransformTarget,
  sourceType,
  emptyParagraph,
  allowedTransforms,
  openAddMenu,
  prepareTransform,
  transformCurrent,
  focusEditor,
  menuOpenChanged,
  menuMode,
  dragAvailable,
  table,
  openActions,
}: {
  view: EditorView;
  active: boolean;
  activePosition?: number;
  hasTransformTarget: boolean;
  sourceType: BlockTransformType | null;
  emptyParagraph: boolean;
  allowedTransforms: Set<BlockTransformType>;
  openAddMenu(): void;
  prepareTransform(): void;
  transformCurrent(type: BlockTransformType): void;
  focusEditor(): void;
  menuOpenChanged(open: boolean, mode: "add" | "transform"): void;
  menuMode: "add" | "transform" | null;
  dragAvailable: boolean;
  table: boolean;
  openActions(keyboard: boolean): void;
}) {
  const actionId = useId();
  const actionsTrigger = useRef<HTMLButtonElement>(null);
  const actionsOpen = getBlockActions(view.state)?.menu?.presentation === "desktop";
  const actionPointerDown = (prepare: () => void) => (event: React.PointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0) return;
    event.stopPropagation();
    prepare();
  };
  const actionKeyDown = (prepare: () => void) => (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (event.repeat || (event.key !== "Enter" && event.key !== " ")) return;
    prepare();
  };

  return (
    <TooltipProvider disableHoverableContent>
      {!table && (
        <ActionTooltip label={editorText("Добавить новый блок")}>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="operation-item editor-block-handle-button"
            aria-label={editorText("Добавить блок")}
            aria-haspopup="menu"
            aria-expanded={menuMode === "add"}
            draggable={false}
            onClick={openAddMenu}
            onMouseDown={stopActionMouseDown}
            onDragStart={(event) => event.preventDefault()}
          >
            <Plus aria-hidden="true" />
          </Button>
        </ActionTooltip>
      )}

      {!table && (!active || (!emptyParagraph && hasTransformTarget)) && (
        <DropdownMenu
          modal={false}
          open={menuMode === "transform"}
          onOpenChange={(open) => menuOpenChanged(open, "transform")}
        >
          <ActionTooltip label={editorText("Преобразовать текущий блок")}>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="operation-item editor-block-handle-button"
                aria-label={editorText("Преобразовать блок")}
                draggable={false}
                onPointerDown={actionPointerDown(prepareTransform)}
                onKeyDown={actionKeyDown(prepareTransform)}
                onMouseDown={stopActionMouseDown}
                onDragStart={(event) => event.preventDefault()}
              >
                <Replace aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
          </ActionTooltip>
          <TransformMenuContent
            sourceType={sourceType}
            allowedTransforms={allowedTransforms}
            onTransform={transformCurrent}
            focusEditor={focusEditor}
          />
        </DropdownMenu>
      )}

      <ActionTooltip label={blockActionsLabel()}>
        <Button
          ref={actionsTrigger}
          type="button"
          variant="ghost"
          size="icon"
          className={`operation-item editor-block-handle-button${dragAvailable ? " editor-block-drag-handle" : ""}`}
          aria-label={blockActionsLabel()}
          aria-haspopup={getBlockActionsPopupRole(view.state, "desktop", activePosition)}
          aria-controls={actionsOpen ? actionId : undefined}
          aria-expanded={actionsOpen}
          data-block-actions-control
          draggable={dragAvailable && menuMode === null && !actionsOpen}
          onMouseDown={(event) => {
            // Drag needs the native mousedown. Keep the editor focused
            // when the handle doesn't have a movable target.
            if (!dragAvailable) event.preventDefault();
          }}
          onClick={(event) => openActions(event.detail === 0)}
        >
          <GripVertical aria-hidden="true" />
        </Button>
      </ActionTooltip>
      <BlockActionsMenu view={view} presentation="desktop" trigger={actionsTrigger} id={actionId} />
    </TooltipProvider>
  );
}

function activeNodeAtPosition(view: EditorView, position: number): ActiveNode | null {
  if (position < 0 || position > view.state.doc.content.size) return null;
  const node = view.state.doc.nodeAt(position);
  const element = view.nodeDOM(position);
  if (!node || !(element instanceof HTMLElement)) {
    return null;
  }
  const $pos = view.state.doc.resolve(position);
  if (getTableBlockPosition($pos) !== null) return null;

  return {
    $pos,
    node,
    el: element,
  };
}

function activeNodeFromPosition(view: EditorView, position: number): ActiveNode | null {
  const pos =
    getTableBlockPosition(view.state.doc.resolve(position)) ?? getBlockHandlePosition(view.state.doc, position);
  return pos === null ? null : activeNodeAtPosition(view, pos);
}

function atomOwnerFromDOM(view: EditorView, target: Element): ActiveNode | null {
  for (let element: Element | null = target; element && element !== view.dom; element = element.parentElement) {
    if (!(element instanceof HTMLElement)) continue;
    try {
      const active = activeNodeAtPosition(view, view.posAtDOM(element, 0));
      if (active?.node.isAtom && active.el === element) return active;
    } catch {
      // Nested native controls may not have a ProseMirror position; try their owner.
    }
  }
  return null;
}

const handleGap = 12;
const compactHandleGap = 4;
const rightGutter = 32;

class EditorBlockHandleView implements PluginView {
  readonly #ctx: Ctx;
  #view: EditorView;
  readonly #content: HTMLElement;
  readonly #root: Root;
  #cleanupPosition: (() => void) | null = null;
  #cleanupToolbar: () => void;
  #toolbar: HTMLElement | null = null;
  #cleanupLinkEdit: () => void;
  #linkEdit: HTMLElement | null = null;
  #cleanupLinkPreview: () => void;
  #linkPreview: HTMLElement | null = null;
  #destroyed = false;
  #positionRevision = 0;
  #motionFrame: number | null = null;
  #active: ActiveNode | null = null;
  #keyboardTarget = false;
  #pendingPointer: PointerEvent | null = null;
  #wasEditable: boolean;
  // Lock the clicked handle before opening a popup can restore editor focus.
  #menuOpen = false;
  #menuMode: "add" | "transform" | null = null;
  #transformTargetPosition: number | null = null;
  #dragTarget: BlockTarget | null = null;
  #dragListeners: AbortController | null = null;
  #awaitingNativePointerCancel = false;
  #dragPreviewTarget: ReturnType<typeof getMoveBoundaryAtCoords> = null;
  #checkedDragBoundary: { state: EditorState; position: number; allowed: boolean } | null = null;
  #dragPreview: HTMLElement | null = null;
  #dragLine: HTMLElement | null = null;
  #renderSignature = "";

  constructor(ctx: Ctx, view: EditorView) {
    this.#ctx = ctx;
    this.#view = view;
    this.#wasEditable = view.editable;
    this.#content = document.createElement("div");
    this.#content.className = "milkdown-block-handle editor-block-handle";
    this.#content.dataset.show = "false";
    this.#root = createRoot(this.#content);
    view.dom.parentElement?.appendChild(this.#content);
    this.#view.dom.addEventListener("focusin", this.#showSelection);
    this.#view.dom.addEventListener("keydown", this.#keyDown);
    this.#view.dom.addEventListener("keyup", this.#keyUp);
    view.dom.ownerDocument.addEventListener("pointermove", this.#pointerMove);
    this.#content.addEventListener("mousedown", this.#dragMouseDown);
    this.#content.addEventListener("dragstart", this.#dragStart);
    this.#view.dom.addEventListener("dragleave", this.#dragLeave);
    this.#cleanupToolbar = subscribeSelectionToolbar(view, (element) => {
      this.#toolbar = element;
      this.#updateVisibility();
    });
    this.#cleanupLinkEdit = subscribeLinkEdit(view, (element) => {
      this.#linkEdit = element;
      this.#updateVisibility();
    });
    this.#cleanupLinkPreview = subscribeLinkPreview(view, (element) => {
      this.#linkPreview = element;
      this.#updateVisibility();
    });
    this.#render();
  }

  #render = () => {
    const active = this.#active;
    const table = active?.node.type.name === "table";
    const actions = getBlockActions(this.#view.state);
    const actionMenu = actions?.menu;
    const transformBlock = active
      ? getBlockTransformContextAtPosition(this.#ctx, this.#view.state, active.$pos.pos)
      : null;
    const sourceType = active ? getCurrentBlockTransformType(this.#ctx, active.$pos.pos) : null;
    const allowedTransforms = new Set<BlockTransformType>();
    const targets = active ? getBlockTransformTargets(this.#ctx, this.#view.state, active.$pos.pos) : null;
    if (transformBlock && targets) {
      for (const type of blockTransformTypes) {
        const allowed =
          targets.length > 1
            ? canRunBlockTransform(this.#ctx, this.#view.state, type, active?.$pos.pos)
            : canTransformBlockNode(this.#ctx, targets[0]!.node, type);
        if (allowed) allowedTransforms.add(type);
      }
    }
    const emptyParagraph = Boolean(active && active.node.type.name === "paragraph" && active.node.content.size === 0);
    const signature = JSON.stringify({
      active: active?.$pos.pos ?? null,
      activeType: active?.node.type.name ?? null,
      hasTransformTarget: Boolean(transformBlock),
      sourceType,
      emptyParagraph,
      allowedTransforms: [...allowedTransforms],
      menuMode: this.#menuMode,
      actionTarget: actionMenu?.presentation === "desktop" ? [actionMenu.target.from, actionMenu.target.to] : null,
      choosingDestination: actions?.moving?.presentation === "desktop",
      choosingRange: actions?.picker?.presentation === "desktop",
      selected: actions?.selected?.from ?? null,
    });
    if (signature === this.#renderSignature) return;
    this.#renderSignature = signature;

    // Radix focus restoration can update the PM view from a React effect.
    // Commit outside that lifecycle, then measure the actual control layout.
    const menuMode = this.#menuMode;
    queueMicrotask(() => {
      if (this.#destroyed || signature !== this.#renderSignature) return;
      flushSync(() => {
        this.#root.render(
          <EditorBlockHandle
            view={this.#view}
            active={Boolean(active)}
            activePosition={active?.$pos.pos}
            hasTransformTarget={Boolean(transformBlock)}
            sourceType={sourceType}
            emptyParagraph={emptyParagraph}
            allowedTransforms={allowedTransforms}
            openAddMenu={this.#openAddMenu}
            prepareTransform={this.#prepareTransform}
            transformCurrent={this.#transformCurrent}
            focusEditor={() => this.#view.focus()}
            menuOpenChanged={this.#menuOpenChanged}
            menuMode={menuMode}
            // Hidden initial controls still supply the gutter's layout width.
            dragAvailable={!active || Boolean(getBlockTarget(this.#view.state, { handle: active.$pos.pos }))}
            table={Boolean(table)}
            openActions={this.#openActions}
          />,
        );
      });
      this.#position();
    });
  };

  #show = (candidate: ActiveNode) => {
    if (this.#menuOpen || this.#actionsOpen()) return;
    const active = activeNodeAtPosition(this.#view, candidate.$pos.pos);
    if (!active) {
      this.#hide();
      return;
    }
    const changedElement = this.#active?.el !== active.el;
    this.#active = active;
    this.#render();
    if (changedElement) {
      this.#content.dataset.compact = "false";
      this.#cleanupPosition?.();
      this.#cleanupPosition = autoUpdate(active.el, this.#content, this.#position);
    } else this.#position();
  };

  #position = () => {
    const active = this.#active;
    if (!active || this.#destroyed) return;
    const revision = ++this.#positionRevision;
    // autoUpdate still observes the real block for resize, scroll and layout
    // shifts. Re-measure its first line on every update and editor transaction.
    // Snapshot synchronously: Floating UI may read the reference after another
    // transaction or teardown, when this model position/view is no longer valid.
    const handleHeight = this.#content.getBoundingClientRect().height;
    const lineRect = firstLineAnchorRect(active, this.#view, handleHeight);
    const compact = this.#content.dataset.compact === "true";
    const editorRect = compact ? this.#view.dom.getBoundingClientRect() : null;
    // A nested item's gutter can cover an ancestor checkbox. Compact controls
    // share the editor's outer rail while retaining the active first-line Y.
    const anchorRect = editorRect
      ? new DOMRect(editorRect.left, lineRect.top, editorRect.width, lineRect.height)
      : lineRect;
    const reference = {
      contextElement: active.el,
      getBoundingClientRect: () => anchorRect,
    };
    void computePosition(reference, this.#content, {
      placement: "left",
      // With left/right placement, shift's main axis is vertical. Clamping it
      // to the viewport detaches the handle from a first line near the top or
      // bottom after scrolling. Keep the measured line centre; only resolve
      // horizontal overflow (including flipping to the other gutter).
      middleware: [
        offset(compact ? compactHandleGap : handleGap),
        flip({ crossAxis: false }),
        shift({ mainAxis: false, crossAxis: true, padding: 8 }),
        {
          name: "compactGutter",
          fn: ({ x, rects, placement }) => ({
            data: {
              overlaps:
                placement === "left"
                  ? x + rects.floating.width > rects.reference.x
                  : placement === "right" && x < rects.reference.x + rects.reference.width,
            },
          }),
        },
      ],
    }).then(({ x, y, middlewareData }) => {
      if (this.#destroyed || revision !== this.#positionRevision) return;
      // A clipped scroll container can leave less gutter than the three
      // controls need. Horizontal shift must not put the grip over a checkbox
      // or text. Stack the controls in that gutter and measure them again.
      const overlapsBlock = middlewareData?.compactGutter?.overlaps;
      if (overlapsBlock && this.#content.dataset.compact !== "true") {
        this.#content.dataset.compact = "true";
        this.#position();
        return;
      }
      Object.assign(this.#content.style, { left: `${x}px`, top: `${y}px` });
      if (this.#content.dataset.positioned !== "true") {
        // First appearance starts at the block, without flying from the origin.
        this.#content.getBoundingClientRect();
        this.#content.dataset.positioned = "true";
      }
      this.#updateVisibility();
      this.#watchMotion();
    });
  };

  #hide = () => {
    if (this.#menuOpen || this.#actionsOpen()) return;
    this.#active = null;
    this.#cleanupPosition?.();
    this.#cleanupPosition = null;
    this.#positionRevision += 1;
    this.#content.dataset.show = "false";
    this.#content.dataset.positioned = "false";
  };

  #watchMotion = () => {
    if (this.#motionFrame !== null || this.#destroyed) return;
    this.#motionFrame = requestAnimationFrame(() => {
      this.#motionFrame = null;
      if (this.#destroyed) return;
      // Collision follows the rendered rectangle throughout the transition,
      // including its final frame, rather than only the destination position.
      this.#updateVisibility();
      if (this.#content.getAnimations?.().some((animation) => animation.playState === "running")) {
        this.#watchMotion();
      }
    });
  };

  #updateVisibility = () => {
    if (this.#destroyed) return;
    const controls = [
      !this.#view.state.selection.empty ? this.#toolbar : null,
      // Link insertion also works at a collapsed caret and owns focus in its input.
      this.#linkEdit,
      this.#linkPreview,
    ];
    const a = this.#content.getBoundingClientRect();
    const collision =
      Boolean(this.#active) &&
      !this.#menuOpen &&
      !this.#actionsOpen() &&
      controls.some((control) => {
        if (!control || control.getClientRects().length === 0 || getComputedStyle(control).visibility === "hidden")
          return false;
        const b = control.getBoundingClientRect();
        return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
      });
    this.#content.dataset.show = String(this.#view.editable && Boolean(this.#active) && !collision);
  };

  #pointerMove = (event: PointerEvent) => {
    if (event.pointerType === "touch" || event.buttons) {
      this.#pendingPointer = null;
      return;
    }
    this.#pendingPointer = this.#view.editable ? null : event;
    if (
      this.#menuOpen ||
      this.#actionsOpen() ||
      this.#view.dragging ||
      this.#dragListeners ||
      !this.#view.editable ||
      this.#view.composing ||
      !this.#content.getClientRects().length
    )
      return;
    const target = event.target;
    if (!(target instanceof Element) || this.#content.contains(target)) return;
    const editor = this.#view.dom;
    if ([this.#linkEdit, this.#linkPreview, this.#toolbar].some((control) => control?.contains(target))) {
      // Owned floating controls keep the hovered block while their geometry
      // changes; collision visibility still decides whether to show its handle.
      this.#updateVisibility();
      return;
    }
    // Foreign UI does not retarget the editor. Release its previous hover so
    // resize/scroll cannot leave stale controls over another block's checkbox.
    if (!editor.contains(target) && !target.contains(editor)) {
      this.#hide();
      return;
    }
    const rect = editor.getBoundingClientRect();
    const width = this.#content.getBoundingClientRect().width;
    if (
      event.clientX < rect.left - width - handleGap ||
      event.clientX > rect.right + rightGutter ||
      event.clientY < rect.top ||
      event.clientY > rect.bottom
    ) {
      this.#hide();
      return;
    }
    const coordinates = this.#view.posAtCoords({
      left: Math.max(rect.left + 1, Math.min(event.clientX, rect.right - 1)),
      top: event.clientY,
    });
    const active = coordinates && activeNodeFromPosition(this.#view, coordinates.pos);
    const interactiveTarget = target.closest("button, input, textarea, select, [contenteditable='false']");
    if (interactiveTarget) {
      // Node-view chrome has no text position. Resolve its nearest content
      // owner before falling back to coordinate hit testing (which can land
      // in the preceding item or the parent list at a checkbox).
      const owner = target.closest(".milkdown-list-item-block");
      const content = owner?.querySelector(".list-item > .children > .content-dom");
      if (content && editor.contains(owner) && !content.contains(target)) {
        const item = activeNodeFromPosition(this.#view, this.#view.posAtDOM(content, 0));
        if (item) {
          this.#keyboardTarget = false;
          this.#show(item);
        }
        return;
      }
      // Atom node views own non-editable DOM (and often buttons). Treat a
      // pointer inside that DOM as a hover of the atom itself; otherwise the
      // handle stays attached to whichever neighbouring text block was active.
      // Unrelated editor controls remain excluded from block targeting.
      const atom = active?.node.isAtom && active.el.contains(target) ? active : atomOwnerFromDOM(this.#view, target);
      if (atom) {
        this.#keyboardTarget = false;
        this.#show(atom);
      }
      return;
    }
    this.#keyboardTarget = false;
    // A container's gutter is not its own content. Crossing it on the way to
    // the handle must not replace a descendant target with that ancestor.
    // This ownership rule applies to every container, not just nested lists.
    if (
      active &&
      this.#active &&
      active.$pos.pos < this.#active.$pos.pos &&
      active.$pos.pos + active.node.nodeSize > this.#active.$pos.pos
    ) {
      const $hit = this.#view.state.doc.resolve(coordinates.pos);
      const line = $hit.parent.isTextblock
        ? this.#view.coordsAtPos(coordinates.pos)
        : firstLineAnchorRect(active, this.#view, this.#content.getBoundingClientRect().height);
      if (event.clientY < line.top || event.clientY > line.bottom) return;
    }
    if (active) this.#show(active);
    else this.#hide();
  };

  // The owned handle's target also owns drag preparation. Upstream BlockService
  // keeps a separate hover-only target which is stale after keyboard navigation.
  #keyDown = (event: KeyboardEvent) => {
    if (!event.isComposing && isCaretNavigationKey(event.key)) {
      this.#pendingPointer = null;
      this.#keyboardTarget = true;
    }
  };

  #keyUp = (event: KeyboardEvent) => {
    if (!event.isComposing && isCaretNavigationKey(event.key)) this.#refreshKeyboardTarget();
  };

  #refreshKeyboardTarget = () => {
    if (!this.#keyboardTarget || !this.#view.hasFocus() || this.#view.composing) return;
    const selection = this.#view.dom.ownerDocument.getSelection();
    if (
      !selection?.anchorNode ||
      !selection.focusNode ||
      !this.#view.dom.contains(selection.anchorNode) ||
      !this.#view.dom.contains(selection.focusNode)
    )
      return;
    // Native arrow navigation updates the DOM before PM's selectionchange
    // observer runs. A grip mousedown can arrive in between. Resolve that
    // pending selection through the public view API before capturing the drag,
    // or setting NodeSelection would overwrite the user's new caret position.
    // Pointer movement back over a block releases this keyboard preference.
    const from = Math.min(
      this.#view.posAtDOM(selection.anchorNode, selection.anchorOffset),
      this.#view.posAtDOM(selection.focusNode, selection.focusOffset),
    );
    const active = activeNodeFromPosition(this.#view, from);
    if (active) this.#show(active);
    else this.#hide();
  };

  #dragMouseDown = (event: MouseEvent) => {
    if (
      event.button !== 0 ||
      this.#menuOpen ||
      this.#actionsOpen() ||
      !this.#view.editable ||
      this.#view.composing ||
      !(event.target instanceof Element)
    )
      return;
    const grip = event.target.closest<HTMLElement>(".editor-block-drag-handle");
    if (!grip) return;
    this.#refreshKeyboardTarget();
    if (!this.#active) return;
    const handle = this.#active.$pos.pos;
    const selected = getBlockActions(this.#view.state)?.selected;
    this.#dragTarget =
      selected && handle >= selected.from && handle < selected.to
        ? selected
        : getBlockTarget(this.#view.state, { handle });
    // Let the browser start its native drag. Default button focus can scroll
    // the note and move a floating grip away before dragstart fires.
    if (this.#dragTarget && event.isTrusted) grip.focus({ preventScroll: true });
  };

  #dragStart = (event: DragEvent) => {
    const target = this.#dragTarget;
    if (
      this.#dragListeners ||
      this.#menuOpen ||
      this.#actionsOpen() ||
      !this.#view.editable ||
      this.#view.composing ||
      !(event.target instanceof Element) ||
      !event.target.closest(".editor-block-drag-handle") ||
      !target ||
      target.$from.doc !== this.#view.state.doc ||
      !event.dataTransfer ||
      (!getBlockMove(this.#view.state, target, "up", this.#view) &&
        !getBlockMove(this.#view.state, target, "down", this.#view))
    ) {
      event.preventDefault();
      return;
    }
    // An owned grip is a move within one document. Keep data out of the
    // clipboard payload so another editor cannot import the dragged range.
    event.dataTransfer.setData(BLOCK_MOVE_DRAG_TYPE, "move");
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setDragImage(event.target, 0, 0);
    const owner = this.#view.dom.ownerDocument;
    this.#dragListeners = new AbortController();
    const capture = { capture: true, signal: this.#dragListeners.signal };
    owner.addEventListener("dragover", this.#dragOver, capture);
    owner.addEventListener("drop", this.#drop, capture);
    owner.addEventListener("dragend", this.#dragEnd, capture);
    owner.addEventListener("keydown", this.#cancelDrag, capture);
    owner.addEventListener("pointercancel", this.#pointerCancel, capture);
    owner.addEventListener("touchcancel", this.#dragEnd, capture);
    owner.addEventListener("lostpointercapture", this.#dragEnd, capture);
    owner.defaultView?.addEventListener("blur", this.#dragEnd, { signal: this.#dragListeners.signal });
    this.#awaitingNativePointerCancel = true;
    this.#view.dom.dataset.dragging = "true";
  };

  #hideDragPreview = () => {
    this.#dragPreviewTarget = null;
    if (this.#dragPreview) this.#dragPreview.hidden = true;
    if (this.#dragLine) this.#dragLine.hidden = true;
  };

  #createDragPreview = (source: BlockTarget) => {
    const owner = this.#view.dom.ownerDocument;
    const preview = owner.createElement("div");
    preview.className = "kakdela-block-drag-preview";
    preview.setAttribute("aria-hidden", "true");
    const node = source.$from.nodeAfter;
    const label = blockTargetLabel(source);
    const text = node?.isTextblock ? node : node?.type.name === "list_item" ? node.firstChild : null;
    const excerpt = text?.textContent.slice(0, 80);
    preview.textContent = excerpt ? `${label} · ${excerpt}` : label;
    const line = owner.createElement("div");
    line.className = "kakdela-block-drag-line";
    line.setAttribute("aria-hidden", "true");
    this.#view.dom.parentElement?.append(line, preview);
    this.#dragPreview = preview;
    this.#dragLine = line;
    return { preview, line };
  };

  #dragOver = (event: DragEvent) => {
    const source = this.#dragTarget;
    // The capture listeners belong to this native drag. WebKit omits custom
    // types from its trusted dragover and drop events.
    if (!source || (!event.isTrusted && !isBlockMoveDrag(event))) return;
    this.#awaitingNativePointerCancel = false;
    event.stopPropagation();
    if (!(event.target instanceof Node) || !this.#view.dom.contains(event.target)) {
      this.#hideDragPreview();
      return;
    }
    try {
      const state = this.#view.state;
      const hit = getMoveBoundaryAtCoords(this.#view, source, event.clientX, event.clientY);
      if (hit && (this.#checkedDragBoundary?.position !== hit.position || this.#checkedDragBoundary.state !== state)) {
        this.#checkedDragBoundary = {
          state,
          position: hit.position,
          allowed: Boolean(getBlockMove(state, source, hit.position, this.#view)),
        };
      }
      if (!hit || !this.#checkedDragBoundary?.allowed) {
        this.#hideDragPreview();
        if (event.dataTransfer) event.dataTransfer.dropEffect = "none";
        return;
      }
      // The bottom of one sibling and the top of the next are the same
      // destination. Keep the line anchored to one of them across the gap.
      const previous = this.#dragPreviewTarget;
      const anchor = previous?.position === hit.position && previous.element.isConnected ? previous : hit;
      const rect = anchor.element === hit.element ? hit.rect : anchor.element.getBoundingClientRect();
      this.#dragPreviewTarget = anchor;
      const { preview, line } =
        this.#dragPreview && this.#dragLine
          ? { preview: this.#dragPreview, line: this.#dragLine }
          : this.#createDragPreview(source);
      const top = anchor.before ? rect.top : rect.bottom;
      const lineTransform = `translate3d(${rect.left}px, ${top - 1}px, 0px)`;
      if (line.style.transform !== lineTransform) line.style.transform = lineTransform;
      const lineWidth = `${rect.width}px`;
      if (line.style.width !== lineWidth) line.style.width = lineWidth;
      const previewWidth = Math.min(256, rect.width);
      const left = Math.max(rect.left, Math.min(event.clientX + 12, rect.right - previewWidth));
      const viewportHeight = this.#view.dom.ownerDocument.defaultView?.innerHeight ?? Infinity;
      const above = viewportHeight - event.clientY < 48;
      const previewY = event.clientY + (above ? -12 : 12);
      preview.style.maxWidth = `${previewWidth}px`;
      preview.style.transform = `translate3d(${left}px, ${previewY}px, 0px)${above ? " translateY(-100%)" : ""}`;
      preview.hidden = line.hidden = false;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
    } catch (error) {
      this.#dragEnd();
      throw error;
    }
  };

  #dragLeave = (event: DragEvent) => {
    if (event.relatedTarget instanceof Node && this.#view.dom.contains(event.relatedTarget)) return;
    this.#hideDragPreview();
  };

  #dragEnd = () => {
    this.#dragListeners?.abort();
    this.#dragListeners = null;
    this.#awaitingNativePointerCancel = false;
    this.#checkedDragBoundary = null;
    this.#dragPreviewTarget = null;
    this.#dragPreview?.remove();
    this.#dragPreview = null;
    this.#dragLine?.remove();
    this.#dragLine = null;
    this.#dragTarget = null;
    this.#view.dom.dataset.dragging = "false";
  };

  #drop = (event: DragEvent) => {
    const target = this.#dragTarget;
    if (!target || (!event.isTrusted && !isBlockMoveDrag(event))) return;
    event.preventDefault();
    event.stopPropagation();
    let destination: ReturnType<typeof getMoveBoundaryAtCoords> | undefined;
    try {
      if (event.target instanceof Node && this.#view.dom.contains(event.target)) {
        destination = getMoveBoundaryAtCoords(this.#view, target, event.clientX, event.clientY);
      }
    } finally {
      this.#dragEnd();
    }
    if (destination) commitBlockMove(this.#view, target, destination.position);
  };

  #cancelDrag = (event: KeyboardEvent) => {
    if (event.key === "Escape") this.#dragEnd();
  };

  #pointerCancel = (event: PointerEvent) => {
    // Native HTML drag suppresses the mouse pointer before the first dragover.
    // The browser may already target the block under the moving pointer.
    if (this.#awaitingNativePointerCancel && event.isTrusted && event.pointerType === "mouse") {
      this.#awaitingNativePointerCancel = false;
      return;
    }
    this.#dragEnd();
  };

  #showSelection = () => {
    const { selection } = this.#view.state;
    const active =
      selection instanceof NodeSelection
        ? activeNodeAtPosition(this.#view, selection.from)
        : activeNodeFromPosition(this.#view, selection.from);
    if (active) this.#show(active);
    else this.#hide();
  };

  #actionsOpen = () => getBlockActions(this.#view.state)?.menu?.presentation === "desktop";

  #openActions = (keyboard: boolean) => {
    if (this.#menuOpen || this.#view.dragging || this.#dragListeners) return;
    this.#dragTarget = null;
    if (this.#actionsOpen()) {
      closeBlockActions(this.#view);
      if (this.#view.editable && !this.#view.hasFocus()) this.#view.focus();
      return;
    }
    const active = this.#active;
    if (!active || active.$pos.doc !== this.#view.state.doc) return;
    this.#ctx.get(menuAPI.key).hide();
    if (openBlockActions(this.#view, "desktop", active.$pos.pos, keyboard) && !keyboard && !this.#view.hasFocus()) {
      this.#view.focus();
    }
  };

  #prepareTransform = () => {
    if (this.#menuOpen) return;
    const active = this.#active;
    this.#transformTargetPosition = active
      ? (getBlockTransformContextAtPosition(this.#ctx, this.#view.state, active.$pos.pos)?.pos ?? null)
      : null;
  };

  #menuOpenChanged = (open: boolean, mode: "add" | "transform") => {
    if (this.#destroyed) return;
    this.#menuOpen = open;
    this.#menuMode = open ? mode : null;
    const position = mode === "transform" && open ? this.#transformTargetPosition : null;
    const targets = position === null ? null : getBlockTransformTargets(this.#ctx, this.#view.state, position);
    this.#setPreview(targets ? getBlockTransformPreviewRanges(targets) : null);
    if (!open) this.#transformTargetPosition = null;
    this.#render();
    this.#updateVisibility();
  };

  #openAddMenu = () => {
    if (this.#menuOpen) return;
    const position = this.#prepareAdd();
    if (position === null) return;
    this.#ctx.get(menuAPI.key).show(position, (open) => {
      this.#menuOpenChanged(open, "add");
    });
  };

  #setPreview = (range: { from: number; to: number }[] | null) => {
    if (this.#destroyed) return;
    this.#view.dispatch(this.#view.state.tr.setMeta(blockTransformPreviewKey, range).setMeta("addToHistory", false));
  };

  #transformCurrent = (type: BlockTransformType) => {
    const position = this.#transformTargetPosition;
    this.#setPreview(null);
    if (position !== null) runBlockTransform(this.#ctx, type, false, position);
  };

  #prepareAdd = (): number | null => {
    if (this.#menuOpen) return null;
    const active = this.#active;
    if (!active) return null;
    return prepareBlockMenuTarget(this.#ctx, this.#view, active.$pos.pos);
  };

  update = (view: EditorView, previous: EditorState) => {
    this.#view = view;
    if (this.#dragTarget && (!view.editable || this.#dragTarget.$from.doc !== view.state.doc)) {
      this.#dragEnd();
    }
    const becameEditable = view.editable && !this.#wasEditable;
    this.#wasEditable = view.editable;
    if (!view.editable) this.#updateVisibility();
    if (this.#actionsOpen()) {
      this.#render();
      this.#updateVisibility();
      return;
    }
    if (getBlockActions(previous)?.menu?.presentation === "desktop") this.#render();
    if (
      getBlockActions(previous)?.moving !== getBlockActions(view.state)?.moving ||
      getBlockActions(previous)?.picker !== getBlockActions(view.state)?.picker
    )
      this.#render();
    if (this.#menuOpen) {
      if (previous.doc !== view.state.doc) {
        // External edits invalidate the captured target. The preview plugin
        // clears in the same transaction; close Radix outside PM's update.
        this.#transformTargetPosition = null;
        queueMicrotask(() => {
          if (this.#menuMode) this.#menuOpenChanged(false, this.#menuMode);
        });
      }
      return;
    }
    if (view.hasFocus() && (!previous.selection.eq(view.state.selection) || previous.doc !== view.state.doc)) {
      this.#showSelection();
    } else if (previous.doc !== view.state.doc) {
      this.#hide();
    } else if (this.#active) {
      const refreshed = activeNodeAtPosition(view, this.#active.$pos.pos);
      if (refreshed) {
        this.#show(refreshed);
      } else {
        this.#hide();
      }
    }
    // Hover may have arrived during presence/lease preparation. A stationary
    // pointer must regain its controls when permission is confirmed.
    if (becameEditable && this.#pendingPointer?.target instanceof Element && this.#pendingPointer.target.isConnected) {
      this.#pointerMove(this.#pendingPointer);
    }
    this.#updateVisibility();
  };

  destroy = () => {
    this.#destroyed = true;
    this.#pendingPointer = null;
    if (this.#motionFrame !== null) cancelAnimationFrame(this.#motionFrame);
    this.#cleanupPosition?.();
    this.#cleanupToolbar();
    this.#cleanupLinkEdit();
    this.#cleanupLinkPreview();
    this.#view.dom.removeEventListener("focusin", this.#showSelection);
    this.#view.dom.removeEventListener("keydown", this.#keyDown);
    this.#view.dom.removeEventListener("keyup", this.#keyUp);
    this.#view.dom.ownerDocument.removeEventListener("pointermove", this.#pointerMove);
    this.#content.removeEventListener("mousedown", this.#dragMouseDown);
    this.#content.removeEventListener("dragstart", this.#dragStart);
    this.#view.dom.removeEventListener("dragleave", this.#dragLeave);
    this.#dragEnd();
    this.#root.unmount();
    this.#content.remove();
  };
}

export function createEditorBlockHandleView(ctx: Ctx, view: EditorView) {
  return new EditorBlockHandleView(ctx, view);
}
