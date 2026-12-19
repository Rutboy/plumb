import { createSlice, type Ctx } from "@milkdown/kit/ctx";

import type { KakDelaFeature } from "../feature";
import type { KakDelaEditorBuilder } from "./builder";

export const kakDelaFeaturesCtx = createSlice(
  [] as KakDelaFeature[],
  "KakDelaFeaturesCtx",
);

export const kakDelaEditorCtx = createSlice(
  {} as KakDelaEditorBuilder,
  "KakDelaEditorCtx",
);

export function getKakDelaEditor(ctx: Ctx) {
  return ctx.get(kakDelaEditorCtx);
}

export function getKakDelaFeatures(ctx: Ctx) {
  return ctx.use(kakDelaFeaturesCtx);
}

export function kakDelaFeatureConfig(feature: KakDelaFeature) {
  return (ctx: Ctx) => {
    getKakDelaFeatures(ctx).update((features) => (
      features.includes(feature) ? features : [...features, feature]
    ));
  };
}
