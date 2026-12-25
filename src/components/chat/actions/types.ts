// Presentation view models. Server contracts own authorization and mutation state.
export type ProposalState =
  | "preparing"
  | "ready"
  | "applying"
  | "applied"
  | "rejected"
  | "expired"
  | "stale"
  | "permission-denied"
  | "validation-error"
  | "network-error"
  | "unknown"
  | "unchanged"
  | "revised";
export type ActionKind = "create" | "edit" | "task" | "move";
export type UndoState = "pending" | "undone" | "conflict" | "denied" | "failed" | "unknown";
export type TaskPreview = { status: "OPEN" | "DONE" | "CANCELED"; date?: string | null; children?: string };
export type Proposal = {
  id: string;
  kind: ActionKind;
  state: ProposalState;
  title: string;
  space: string;
  location: string;
  intent: string;
  before: string;
  after: string;
  consequence?: string;
  markdown?: string;
  removed?: string;
  contextBefore?: string;
  contextAfter?: string;
  large?: boolean;
  shared?: boolean;
  spaceId?: string;
  folderId?: string;
  detail?: string;
  originalRequest: string;
  approval?: "manual" | "auto";
  undoState?: UndoState;
  currentMarkdown?: string;
  sourceTitle?: string;
  sourcePath?: string;
  section?: string;
  createsEntry?: boolean;
  append?: boolean;
  task?: { before: TaskPreview; after: TaskPreview; next?: TaskPreview; recurrenceLabel?: string };
};
export type Choice = {
  id: string;
  title: string;
  location: string;
  date: string;
  space: string;
  sourceTitle?: string;
  sourcePath?: string;
};
