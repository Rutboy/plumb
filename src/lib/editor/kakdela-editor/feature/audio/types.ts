export const MAX_RECORDING_SECONDS = 3 * 60 * 60;

export type AudioBlockSnapshot = {
  src: string;
  phase: "empty" | "requesting" | "recording" | "paused" | "uploading" | "importing" | "ready" | "upload-error";
  elapsed: number;
  error?: string;
  canDownloadDraft?: boolean;
  downloadingDraft?: boolean;
};

export interface AudioBlockSession {
  getSnapshot(): AudioBlockSnapshot;
  subscribe(listener: () => void): () => void;
  record(): Promise<void>;
  pause(): void;
  resume(): void;
  finish(): void;
  drop(ticket: string): Promise<void>;
  cancelImport(): void;
  pick(): Promise<void>;
  retryUpload(): Promise<void>;
  downloadDraft?(): void | Promise<void>;
  confirmDiscard?(retry: () => void): boolean;
  destroy(): void;
}

export type AudioJob = {
  id: string;
  run: string;
  provider?: import("@/lib/ai/types").SpeechProvider;
  status: "queued" | "sending" | "paused" | "uncertain" | "failed" | "done" | "ready" | "applied";
  error?: string | null;
  total: number;
  completed: number;
  result?: string | null;
};
export type AudioJobs = { previous?: string[]; transcript: AudioJob | null; summary: AudioJob | null };
export type AudioTarget = { asset: string; occurrence: string | null; note: string };
export type AudioCommand = {
  target: AudioTarget;
  action: "read" | "start" | "resume" | "cancel" | "claim" | "reset";
  summary: boolean;
  run?: string;
  acceptRepeatSpend?: boolean;
  expectedProvider?: import("@/lib/ai/types").SpeechProvider;
  proposed?: string;
};
export interface AudioHost {
  noteId(): string;
  checkConnection(): Promise<void>;
  speechSettings?(): Promise<import("@/lib/ai/types").SpeechSettings>;
  openSpeechSettings?(): void;
  run(command: AudioCommand): Promise<AudioJobs>;
  apply(target: AudioTarget, job: AudioJob, manual: boolean): Promise<"busy" | "saved" | "recover">;
  settings(): void;
}
export interface AudioFeatureConfig {
  jobs?: AudioHost;
  canCreate(): boolean;
  onEntitlementRequired(): void;
  createSession(src: string, onPersisted: (src: string, label?: string) => boolean): AudioBlockSession;
}
