export type { AIFeatureConfig, EditorAIProvider, AIPromptContext } from "./feature/ai";
export { KakDelaEditor } from "./editor";
export type { EditorPresentationControl } from "./presentation";
export type { MarkdownCommandControl } from "./commands/markdown";
export { audioEntryMeta } from "./commands/markdown";
export type {
  KakDelaEditorConfig,
  KakDelaEditorExperience,
  KakDelaEditorPreset,
  KakDelaEditorImageOptions,
} from "./editor";
export { KakDelaEditorBuilder } from "./core";
export type { EditorMediaHost, MediaTransferSnapshot, MediaPlacement } from "./media-transfer";
export { KakDelaFeature } from "./feature";
export type {
  AudioJob,
  AudioCommand,
  AudioJobs,
  AudioTarget,
  AudioHost,
  AudioBlockSession,
  AudioBlockSnapshot,
  AudioFeatureConfig,
} from "./feature/audio/types";
export { remarkCallout } from "./callout";
export { remarkMarker } from "./marker";
export { remarkTableBreaks } from "./feature/table/remark-table-breaks";
export { remarkCanceledTasks } from "./feature/list-item/remark-canceled";
export type {
  EditorTaskOptions,
  EditorTaskBinding,
  EditorTaskAction,
  EditorTaskTarget,
} from "./feature/list-item/tasks";
export { taskIdentityMeta } from "./feature/list-item/tasks";
export { editorTaskBindings } from "./feature/list-item/tasks";
export { remarkWikiLinks } from "./connections/remark-wiki-links";
export { remarkSymbols } from "./connections/remark-symbols";
export type {
  EditorConnectionKind,
  EditorConnectionBinding,
  EditorConnectionSuggestion,
  EditorConnectionsOptions,
} from "./connections/types";
export { editorConnectionBindings, connectionIdentityKey } from "./connections/plugin";

export { dropIntoAudioBlock } from "./feature/audio";
