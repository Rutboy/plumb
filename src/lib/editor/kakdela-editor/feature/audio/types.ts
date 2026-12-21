export const MAX_RECORDING_SECONDS = 3 * 60 * 60;

export type AudioBlockSnapshot = {
  src: string;
  phase: "empty" | "requesting" | "recording" | "paused" | "uploading" | "ready" | "upload-error";
  elapsed: number;
  error?: string;
};

export interface AudioBlockSession {
  getSnapshot(): AudioBlockSnapshot;
  subscribe(listener: () => void): () => void;
  record(): Promise<void>;
  pause(): void;
  resume(): void;
  finish(): void;
  upload(file: File): Promise<void>;
  pick(): Promise<void>;
  retryUpload(): Promise<void>;
  downloadDraft?(): void;
  confirmDiscard?(retry: () => void): boolean;
  destroy(): void;
}

export interface AudioFeatureConfig {
  canCreate(): boolean;
  onEntitlementRequired(): void;
  createSession(src: string, onPersisted: (src: string) => boolean): AudioBlockSession;
}
