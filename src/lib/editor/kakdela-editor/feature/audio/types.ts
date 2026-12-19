export type AudioBlockSnapshot = {
  src: string;
  phase: "empty" | "requesting" | "recording" | "uploading" | "ready" | "upload-error";
  error?: string;
};

export interface AudioBlockSession {
  getSnapshot(): AudioBlockSnapshot;
  subscribe(listener: () => void): () => void;
  record(): Promise<void>;
  finish(): void;
  pick(): Promise<void>;
  retryUpload(): Promise<void>;
  confirmDiscard?(): boolean;
  destroy(): void;
}

export interface AudioFeatureConfig {
  canCreate(): boolean;
  onEntitlementRequired(): void;
  createSession(src: string, onPersisted: (src: string) => boolean): AudioBlockSession;
}
