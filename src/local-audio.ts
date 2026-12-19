import { tFor } from "./i18n";
import type { AudioBlockSession, AudioBlockSnapshot } from "./lib/editor/kakdela-editor/feature/audio/types";
import { attachmentHref, local } from "./platform";
import type { Attachment, Language } from "./model";

export function createLocalAudio(
  src: string,
  persist: (href: string) => boolean,
  language: Language,
  setBusy: (busy: boolean) => void,
): AudioBlockSession {
  const t = tFor(language);
  let state: AudioBlockSnapshot = { src, phase: src ? "ready" : "empty" };
  const listeners = new Set<() => void>();
  let recorder: MediaRecorder | undefined;
  let draft: File | undefined;
  let stream: MediaStream | undefined;
  let destroyed = false;
  const update = (patch: Partial<AudioBlockSnapshot>) => {
    state = { ...state, ...patch };
    setBusy(["requesting", "recording", "uploading", "upload-error"].includes(state.phase));
    listeners.forEach((listener) => listener());
  };
  function apply(file: Attachment) {
    if (file.kind !== "audio") throw new Error(t("Could not load audio"));
    const href = attachmentHref(file);
    const previous = state.src;
    update({ src: href, phase: "ready", error: undefined });
    if (!persist(href)) {
      update({ src: previous, phase: previous ? "ready" : "empty" });
      throw new Error(t("Could not save your changes"));
    }
    draft = undefined;
  }
  async function upload() {
    if (!draft || destroyed) return;
    update({ phase: "uploading", error: undefined });
    try {
      apply(await local.putFile(draft));
    } catch {
      update({ phase: "upload-error", error: t("Could not save your changes") });
    }
  }
  function closeStream() {
    stream?.getTracks().forEach((track) => track.stop());
    stream = undefined;
  }
  return {
    getSnapshot: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async record() {
      update({ phase: "requesting", error: undefined });
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        if (destroyed) {
          closeStream();
          return;
        }
        recorder = new MediaRecorder(stream);
        const chunks: Blob[] = [];
        recorder.ondataavailable = ({ data }) => {
          if (data.size) chunks.push(data);
        };
        recorder.onstop = () => {
          closeStream();
          if (destroyed) return;
          const type = recorder?.mimeType ?? "audio/webm";
          const extension = type.includes("mp4") ? "m4a" : type.includes("ogg") ? "ogg" : "webm";
          draft = new File(chunks, "Plumb-" + Date.now() + "." + extension, { type });
          void upload();
        };
        recorder.onerror = () => {
          closeStream();
          update({ error: t("Could not record audio"), phase: state.src ? "ready" : "empty" });
        };
        recorder.start(1000);
        update({ phase: "recording" });
      } catch {
        closeStream();
        update({ error: t("Could not record audio"), phase: state.src ? "ready" : "empty" });
      }
    },
    finish() {
      if (recorder?.state === "recording") recorder.stop();
    },
    async pick() {
      update({ phase: "uploading", error: undefined });
      try {
        const [file] = await local.pickAttachments("audio");
        if (file && !destroyed) apply(file);
        else update({ phase: state.src ? "ready" : "empty" });
      } catch {
        update({ phase: state.src ? "ready" : "empty", error: t("Could not load audio") });
      }
    },
    retryUpload: upload,
    confirmDiscard: () => ["empty", "ready"].includes(state.phase) || window.confirm(t("Discard this recording?")),
    destroy() {
      destroyed = true;
      closeStream();
      if (recorder && recorder.state !== "inactive") recorder.stop();
      setBusy(false);
      listeners.clear();
    },
  };
}
