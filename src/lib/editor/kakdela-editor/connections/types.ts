export type EditorConnectionKind = "wiki" | "tag" | "mention";
export type EditorConnectionBinding = { kind: "WIKI" | "MEMBER"; ordinal: number; targetId: string };
export type EditorConnectionSuggestion = { value: string; label: string; context?: string; id?: string };
export interface EditorConnectionsOptions {
  search(kind: EditorConnectionKind, query: string, signal: AbortSignal): Promise<EditorConnectionSuggestion[]>;
  onActivate(value: { kind: EditorConnectionKind; target: string; ordinal: number; targetId?: string }): void;
  onSelect?(value: { kind: EditorConnectionKind; ordinal: number; id?: string; value: string }): void;
  getBindings?(): readonly EditorConnectionBinding[];
  isWikiTargetAvailable?(targetId: string): boolean;
  onBindingsChange?(bindings: EditorConnectionBinding[]): void;
}
