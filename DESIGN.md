# Plumb design system

Plumb uses the application design system from КакДела. Local Inter, quiet neutral
surfaces and restrained blue actions give the workspace a consistent hierarchy
while keeping notes and calendar content in focus. Use space and subtle borders
to group related controls. Keep the Plumb marks and the desktop shell’s established
navigation and workspace layout.

## Source and ownership

[Design tokens](src/tokens.css) own palette, spacing, shape, control heights and
type sizes. [Shared styles](src/styles.css) map those tokens to Tailwind utilities,
load Inter from [local files](public/fonts/) and define focus treatment.
[Shell styles](src/shell.css) supply product composition and type roles.
[UI primitives](src/components/ui/) own interactive states and sizing.
[Migration](docs/migration.md#design-system-parity) records the source revision
and desktop adaptations.
[Component inventory](docs/ui-component-inventory.md) covers the shared library
and its product boundaries.

## Colors and themes

| Role | Tokens and usage |
| --- | --- |
| Canvas and depth | `background` is the canvas. `surface` is a quiet sidebar or secondary surface. `card` and `popover` serve raised surfaces. |
| Neutral states | `surface-hover`, `surface-active`, `muted` and `accent` express neutral interaction and grouping. Use the paired foreground for text on accent. |
| Text | `foreground` aliases `text`, and `muted-foreground` aliases `text-secondary`. Use secondary for readable supporting copy. Reserve `text-tertiary` for subdued or decorative elements. |
| Action | `primary` aliases `brand`. Hover and press use `brand-hover`. Pair a filled action with `primary-foreground`. Use `brand-soft` for selected product navigation where the composition uses it. |
| Boundaries and focus | `border`, `border-strong` and `input` provide surface and field boundaries. `focus-outline`, `focus-border` and `ring` use the readable neutral secondary tone. |
| Feedback | `destructive` aliases `danger` for errors. `destructive-action-foreground` mixes danger and body text for contrast on tinted actions. `success` signals successful status. |

Light uses a white canvas and graphite text. Dark uses a graphite canvas, raised
neutral surfaces and a lighter brand blue with a dark foreground. The settings
preference resolves system, light or dark on the document root through
[the theme helper](src/lib/client/journal-theme.ts). Portaled menus, tooltips and
dialogs inherit the same tokens. Contrast, meaning and visible selection must
hold in both themes. Support forced colors and reduced motion.

## Typography and icons

Inter is packaged with the app and supports Cyrillic and Latin. Use its local
system fallbacks when required by the platform. Choose type by role.

| Role | Size and line height | Weight and treatment |
| --- | --- | --- |
| Page heading | 26 px / 1.25, 24 px through 520 px | 650, `ui-page-title` |
| Section heading | 16 / 24 px | 600, `ui-section-title` |
| Dialog title | 16 / 22 px | 500, shared Dialog title |
| Body text | 14 / 21 px | 400, `ui-body` |
| Button, label and menu item | 14 / 20–21 px | 500 for buttons and labels, 400 for ordinary menu items |
| Metadata and group labels | 12 / 18 px | 400, `ui-meta`. Use 500–600 for group labels. |
| Editable field on narrow/coarse input | 16 px | Input and Textarea own the responsive type. |

Use Lucide with its standard 2 px stroke. Use 12 px for small indicators, 16 px
for actions and menu items, 20 px for calendar navigation and 24 px for page or
empty-state identity. Use an 8 px gap between icon and label. Decorative icons
use `aria-hidden`. Icon-only controls need a localized accessible name, including
when a Tooltip is available.

## Geometry and composition

Use a 4 px grid for layout. CSS uses `--space-*` and Tailwind uses integer
spacing steps. Keep a single owner of sibling spacing, usually the parent’s
`gap`. Use 4 px between closely related details, 8 px between labels and fields
or related actions, 12 px between small groups, 16 px between form blocks and
24 px between independent settings groups. Larger sections generally use 32 or
48 px. Shared radii are 6, 8, 10 and 14 px for small details, nested surfaces,
controls and menus, and dialogs respectively.

| Control density | Standard window and fine input | Narrow window or any coarse pointer |
| --- | --- | --- |
| Standard buttons, icon buttons, fields and menu rows | 40 px | 44 px |
| Compact embedded tools using a declared variant | 32 px | 44 px |

The narrow breakpoint is 767 px. Use `h-control` or `min-h-control` for standard
targets and a primitive’s `compact` or `icon-compact` variant for approved
embedded tools. Multiline rows can grow while retaining their minimum target.
Checkboxes, radio marks and switch tracks can be smaller than the labeled hit
area. Preserve the label or row’s target.

Settings use a 24 px grid between independent groups and an 8 px gap within a
labeled field. Put standalone row labels and actions in `ItemContent` and
`ItemActions`. Align the header and content to 24 px gutters on desktop and
16 px in narrow windows. The settings shell retains its 18 px header title.
Switch to the existing settings section navigation at
narrow widths. Let groups wrap and dialog content scroll when height is limited.
Keep portaled overlays collision-aware and within the available viewport.

Standard dialogs use a 14 px radius, 16 px padding and grouping, and at least
16 px viewport clearance. Use the shared header, title, description and footer.
Use positions and widths exposed by Select, Combobox, DropdownMenu and Popover.
Reuse Tooltip for supplementary labels and use a visible or accessible name for
essential actions.

## States and accessibility

- Default and hover use the owning primitive’s variant. Press feedback is distinct
  from selection. Keep the current selection visible during hover and focus.
- Preserve a visible neutral `focus-visible` indicator. Fields use a neutral
  border treatment. Keep tab order, escape handling, typeahead and focus return
  with the underlying primitive. Check every overlay opened inside a dialog.
- Expose selected, checked and disabled states through the control’s semantics.
  Use the existing disabled styles and prevent repeated actions while pending.
- Use Spinner or Skeleton for loading and announce status when it matters.
  Use `aria-invalid` and a described error for invalid fields. Keep entered
  values available when a save fails.
- Localize visible and accessible names in English and Russian. Language names in
  the settings Select are endonyms, with their own language attributes.

## Specialized layouts

Preserve the editor's Markdown typography and measured sticky header, calendar
event geometry and calendar identity colors, drag handles and previews, and
navigation hit areas. Existing calendar, editor and navigation surfaces have
purpose-specific contracts. Native file inputs, the editor’s anchored widgets
and the linked-note chooser’s native top layer serve specific platform needs.
Primitive internals may use optical adjustments for indicators and inset tracks.
Specify exceptions at the control, selector or declaration with a concrete reason.

## AI settings and Chat

Follow the KakDela Memory V1 R16 groups. Connection feedback belongs with the
provider. The separate Chat behavior group uses a top rule and 24 px spacing.
Web search and memory share the label-aligned switch target. A stored key
does not establish successful inference.

Use the original composer order of attachment, context, approval policy and
primary action. The search introduction belongs above the conversation
composer after a blocked plan. On short windows its action and close button
remain visible. Return focus to the composer region without opening an input.
Keep the selection dock outside the scrolling composer. The shared message
scroller preserves reading position on prepend and suppresses the jump button
during selection or when it cannot fit. Source return waits for the target
and cancels on user input. See [the port map](docs/migration.md#chat-parity-in-090).

## Extending and verifying the system

Follow **Existing UI First**. Find the existing primitive and product composition,
choose its defined variant, and extend its API only when the intended behavior
cannot be composed from what exists. Keep semantics in the shared primitive and
product state at its caller. Add new tokens only for a reusable semantic role.
New density and styling choices need coverage in the shared catalogue and the
affected flow.

Run `npm run dev:web` and open `http://127.0.0.1:1420/dev/ui-kit` to inspect the
actual primitives in light and dark with synthetic data. This Vite development
entry is excluded from production. Check keyboard, pointer, narrow windows and
coarse input. Use [design contract tests](tests/ui-contract.test.ts) to guard
native control duplication, fixed sizes, spacing, colors and icon dimensions.
Use the [Windows workspace smoke](scripts/workspace-smoke.mjs) for the real
settings dialog and persistence through process restart.
