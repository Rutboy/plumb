export const AI_MAX_INSTRUCTION_CHARS = 32_000;
export const aiProviderIds = ["OPENAI", "OPENROUTER"] as const;
export type AIProviderId = (typeof aiProviderIds)[number];
export type AISettingsDTO = { provider: AIProviderId | null; hasKey: boolean };
export type AIChange =
  | { action: "select"; provider: AIProviderId | null }
  | { action: "save"; provider: AIProviderId; key: string }
  | { action: "delete"; provider: AIProviderId };
