export const AI_MAX_INSTRUCTION_CHARS = 32_000;
export const aiProviderIds = ["OPENAI", "OPENROUTER"] as const;
export type AIProviderId = (typeof aiProviderIds)[number];
export type AISettingsDTO = { provider: AIProviderId | null; hasKey: boolean };
export type AIChange =
  | { action: "select"; provider: AIProviderId | null }
  | { action: "save"; provider: AIProviderId; key: string }
  | { action: "delete"; provider: AIProviderId };

export type SpeechProvider = AIProviderId | "TINYASR";
export type SpeechLanguage = "auto" | "ru" | "en" | "uk";
export type SpeechModel = {
  status: "absent" | "downloading" | "preparing" | "installed" | "error";
  downloadedBytes: number;
  totalBytes: number;
  error: string | null;
  inUse?: boolean;
};
export type SpeechSettings = {
  provider: SpeechProvider | null;
  language: SpeechLanguage;
  hasKey: boolean;
  ready: boolean;
  model: SpeechModel;
  vaultError: boolean;
};
export type SpeechChange =
  | { action: "select"; provider: SpeechProvider | null }
  | { action: "language"; language: SpeechLanguage }
  | Extract<AIChange, { action: "save" | "delete" }>;
export type SpeechFileCommand = {
  owner: string | null;
  id: string;
  version: string;
  action: "read" | "start" | "resume" | "cancel" | "reset";
  run?: string;
  acceptRepeatSpend?: boolean;
  expectedProvider?: SpeechProvider;
};
