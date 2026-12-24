# Shared UI component inventory

Reference: KakDela `3352679a0c42151764ebebb6d788dff994d4bc78`. Plumb baseline:
`16de6c7532650a8217aa60838201a1c285c99e52` (0.2.10). Both working trees were
clean at the start of the audit. The current KakDela directory has 62 component
modules, one companion stylesheet and six test files. The Plumb library had
31 component modules and the time-picker stylesheet at baseline. It now has
56 component modules.

Names below map `components/ui/<name>.tsx` to `src/components/ui/<name>.tsx`.
Correspondence is based on the source contracts and documented desktop
adaptations. [DESIGN.md](../DESIGN.md) defines Plumb's tokens and densities.

| Audit disposition | Modules | Port notes |
| --- | --- | --- |
| Present and reviewed | `accordion`, `badge`, `button`, `checkbox`, `collapsible`, `combobox`, `command`, `context-menu`, `dialog`, `dropdown-menu`, `input`, `input-group`, `item`, `label`, `platform-close`, `popover`, `radio-group`, `select`, `separator`, `sheet`, `skeleton`, `slider`, `spinner`, `switch`, `tabs`, `textarea`, `time-picker`, `toggle`, `toggle-group`, `tooltip` | Existing contracts retained. Plumb owns localized labels, input density, the scroll and focus adaptations for the settings dialog and TimePicker, and its desktop overlay-dismissal behavior. Input and Textarea omit web analytics classes. Accordion uses immediate disclosure. |
| Present and updated | `alert-dialog` | Restored the shared Media slot and public Overlay and Portal exports. Retained the existing desktop dismissal and focus behavior. |
| Added | `alert`, `aspect-ratio`, `avatar`, `button-group`, `card`, `direction`, `empty`, `hover-card`, `kbd`, `marker`, `progress`, `scroll-area`, `table` | Reused the source modules and existing styling primitives. |
| Added with spacing or accessibility adjustments | `attachment`, `breadcrumb`, `calendar`, `field`, `menubar`, `navigation-menu`, `pagination` | Standardized outer gaps on the existing grid. Attachment status uses the local reduced-motion-aware animation. Breadcrumb and Pagination default names use Plumb's locale. The standalone Calendar scopes DayPicker's selection, accent and geometry to its own root. Product calendars retain the journal's custom date, event and task semantics. |
| Added with local frontend engines | `carousel`, `chart`, `drawer`, `resizable` | Uses the same pinned Embla, Recharts, Vaul and Resizable Panels versions as the reference. Carousel uses Plumb compact controls, localized action labels and arrows for its orientation. Chart assigns configured colors through custom properties and maps theme selectors to those properties. Resizable is a general split-pane primitive. The board keeps its persisted peek geometry. |
| Added with app integration | `sonner` | The shared Toaster receives Plumb's resolved theme and the app's existing accessible labels and options. Next.js theme context is unnecessary in the desktop frontend. |

## Excluded modules

| Module | Reason |
| --- | --- |
| `bubble` | The source presents assistant and user turns for the chat experience. Plumb has no conversation surface. |
| `message` | The source owns chat-turn roles, message metadata and streaming actions. Plumb renders notes and editor blocks through its existing document components. |
| `message-scroller` | The upstream scroller owns transcript anchoring and streaming auto-follow behavior. Those semantics do not match document or workspace scrolling. |
| `questionnaire` | The source primitive supports multi-step chat prompts and their answer state. Plumb forms use Field and the existing Dialog flow. |
| `input-otp` | Plumb has a local account-free workflow and no verification-code screen. |
| `sidebar` | The registry sidebar would create a second collapse and focus model alongside Plumb's journal and desktop navigation, including its compact sheet and saved panel state. |

`time-picker.module.css` remains alongside the ported component. Source test
files are counted separately from modules. Plumb reuses the control composition
assertions in `src/components/ui/control-contract.test.tsx`. The workspace smoke,
the shared contract tests and the dev catalogue verify corresponding Plumb
interaction and layout behavior.

## Verification coverage

The development catalogue uses shared components and synthetic data.
`tests/ui-kit-production.test.ts` runs the real Vite production build in memory
and checks its entry, module list and route strings for development-only code.

The design guards inspect product CSS and JSX, local class and style bindings,
CSS Modules, and explicit size overrides on shared primitive slots. They cover
native control use, semantic colors, grid spacing and the Lucide size scale.
Positive and negative fixtures use the same source checks as the repository
scan. Exceptions apply to individual editor or navigation elements, the logo's
optical spacing, the calendar identity palette and Recharts' emitted stroke
selectors. The inherited editor toolkit retains its separate contracts.
