import { editorText } from "@/i18n";
/** Text AI feature selectively adapted from Milkdown Crepe 7.22.1 (MIT). */
import { diffComponent, diffComponentConfig } from "@milkdown/kit/component/diff";
import { diff, diffConfig } from "@milkdown/kit/plugin/diff";
import { preview } from "./preview";
import { startStreamingCmd, pushChunkCmd } from "@milkdown/kit/plugin/streaming";
import type { DefineFeature } from "../shared";
import { kakDelaFeatureConfig } from "../../core/slice";
import { KakDelaFeature } from "../index";
import { acceptAIResultCmd, aiConfigCtx, aiSessionCtx, abortAICmd, configureAI, runAICmd } from "./commands";
import { aiComposer, aiComposerAPI } from "./composer";
import type { AIFeatureConfig } from "./types";

const CUSTOM_BLOCK_TYPES = ["table", "image-block", "code_block"];
const IGNORE_ATTRS: Record<string, string[]> = { heading: ["id"] };

export type {
  AIFeatureConfig,
  AIOperationKind,
  AIOperationRange,
  AIOperationScope,
  AIPromptContext,
  EditorAIProvider,
} from "./types";
export { acceptAIResultCmd, abortAICmd, runAICmd } from "./commands";
export { resolveAIOperation, resolveAIOperationRange, resolveAIOperationScope } from "./context";
export { getAIComposerAPI } from "./composer";

export const ai: DefineFeature<AIFeatureConfig> = (editor, config) => {
  if (!config) return;
  editor
    .config(kakDelaFeatureConfig(KakDelaFeature.AI))
    .config((ctx) => {
      ctx.update(diffConfig.key, (current) => ({ ...current, ignoreAttrs: IGNORE_ATTRS }));
      ctx.update(diffComponentConfig.key, (current) => ({
        ...current,
        customBlockTypes: CUSTOM_BLOCK_TYPES,
        acceptLabel: editorText("Принять"),
        rejectLabel: editorText("Отклонить"),
      }));
    })
    .use(diff)
    .use(diffComponent)
    .use(preview)
    .use(startStreamingCmd)
    .use(pushChunkCmd)
    .config(configureAI(config))
    .use(aiConfigCtx)
    .use(aiSessionCtx)
    .use(runAICmd)
    .use(acceptAIResultCmd)
    .use(abortAICmd)
    .use(aiComposerAPI)
    .use(aiComposer);
};
