/**
 * Editor AI contracts adapted from Milkdown Crepe 7.22.1 (MIT).
 * Provider identity, credentials, model and transport deliberately stay outside
 * KakDela Editor. See ../../LICENSE.crepe.
 */
export interface AIPromptContext {
  instruction: string;
  text: string;
}

export type AIOperationKind = "transformation" | "continuation";

export type AIOperationRange =
  | {
      type: "selection";
      from: number;
      to: number;
    }
  | {
      type: "document";
      cursor: number;
    };

export type AIOperationScope =
  | (AIOperationRange & { type: "selection"; markdown: string })
  | (AIOperationRange & { type: "document"; markdown: string });

export type AIOperationTarget =
  | { type: "replace-selection"; from: number; to: number }
  | { type: "replace-document" }
  | { type: "insert-at-cursor"; position: number };

export interface ResolvedAIOperation {
  prompt: AIPromptContext;
  scope: AIOperationScope;
  target: AIOperationTarget;
}

export type EditorAIProvider = (
  context: AIPromptContext,
  signal: AbortSignal,
  operation?: { kind: AIOperationKind; scope: AIOperationRange["type"] },
) => AsyncIterable<string>;

export interface AIFeatureConfig {
  provider: EditorAIProvider;
  transcribe?: import("@/components/ai/speech/use-speech-recorder").SpeechTranscriber;
  openSpeechSettings?: () => void;
  onError?: (error: unknown) => void;
  /** The host owns access offers; the editor only publishes its own UI state. */
  onComposerChange?: (
    composer: HTMLElement | null,
    operation?: { kind: AIOperationKind; scope: AIOperationRange["type"] },
  ) => void;
  /** Internal editor composition option; application code should not set it. */
  showFloatingTrigger?: boolean;
}

export interface RunAIOptions {
  instruction: string;
  label?: string;
  /** Replacement by default; continuation inserts new Markdown at the cursor. */
  kind?: AIOperationKind;
}
