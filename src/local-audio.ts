import { tFor } from "./i18n";
import { confirmAction } from "./confirm-action";
import {
  MAX_RECORDING_SECONDS,
  type AudioBlockSession,
  type AudioBlockSnapshot,
} from "./lib/editor/kakdela-editor/feature/audio/types";
import { attachmentHref, local } from "./platform";
import type { Attachment, Language } from "./model";

export function createLocalAudio(
  src: string,
  persist: (href: string) => boolean,
  language: Language,
  setBusy: (busy: boolean) => void,
): AudioBlockSession {
  const t = tFor(language);
  let state: AudioBlockSnapshot = { src, phase: src ? "ready" : "empty", elapsed: 0 };
  const listeners = new Set<() => void>();
  let recorder: MediaRecorder | undefined;
  let draft: File | undefined;
  let stream: MediaStream | undefined;
  let destroyed = false;
  let discarding = false;
  let timer: ReturnType<typeof setInterval> | undefined;
  let started: number | undefined;
  let recorded = 0;
  const update = (patch: Partial<AudioBlockSnapshot>) => {
    state = { ...state, ...patch };
    setBusy(["requesting", "recording", "paused", "uploading", "upload-error"].includes(state.phase));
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
  async function confirmReplacement() {
    const previous = state;
    const accepted = await confirmAction(
      t("Discard this recording?"),
      t("Replace audio"),
      t("You cannot undo this action."),
    );
    return accepted && !destroyed && previous === state;
  }
  async function upload(file = draft) {
    if (!file || destroyed || state.phase === "uploading") return;
    // A dropped replacement may also fail. Keep the original until apply commits it.
    draft ??= file;
    update({ phase: "uploading", error: undefined });
    try {
      const attachment = await local.putFile(file);
      if (!destroyed) apply(attachment);
    } catch {
      if (!destroyed) update({ phase: "upload-error", error: t("Could not save your changes") });
    }
  }
  function closeStream() {
    stream?.getTracks().forEach((track) => track.stop());
    stream = undefined;
  }
  function stopClock() {
    if (started !== undefined) recorded += performance.now() - started;
    started = undefined;
    clearInterval(timer);
    timer = undefined;
  }
  function finish() {
    if (recorder?.state !== "recording" && recorder?.state !== "paused") return;
    stopClock();
    recorder.stop();
  }
  function startClock() {
    started = performance.now();
    timer = setInterval(() => {
      if (started === undefined) return;
      const elapsed = Math.floor((recorded + performance.now() - started) / 1000);
      if (elapsed !== state.elapsed) update({ elapsed: Math.min(elapsed, MAX_RECORDING_SECONDS) });
      if (elapsed >= MAX_RECORDING_SECONDS) finish();
    }, 250);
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
      if (destroyed || state.phase !== "empty") return;
      recorded = 0;
      update({ phase: "requesting", elapsed: 0, error: undefined });
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        if (destroyed) {
          closeStream();
          return;
        }
        const active = new MediaRecorder(stream);
        recorder = active;
        const chunks: Blob[] = [];
        let failed = false;
        active.ondataavailable = ({ data }) => {
          if (data.size) chunks.push(data);
        };
        const collect = () => {
          const type = active.mimeType || "audio/webm";
          const extension = type.includes("mp4") ? "m4a" : type.includes("ogg") ? "ogg" : "webm";
          if (chunks.length) draft = new File(chunks, "Plumb-" + Date.now() + "." + extension, { type });
        };
        active.onstop = () => {
          if (destroyed || recorder !== active) return;
          recorder = undefined;
          stopClock();
          closeStream();
          collect();
          if (draft && !failed) void upload();
          else update({ error: t("Could not record audio"), phase: draft ? "upload-error" : "empty" });
        };
        active.onerror = () => {
          if (destroyed || recorder !== active) return;
          failed = true;
          stopClock();
          closeStream();
          // A recording error can be followed by the last data chunk before stop.
          // The stop handler then keeps the complete partial draft for recovery.
          if (active.state !== "inactive") active.stop();
        };
        active.start(1000);
        update({ phase: "recording" });
        startClock();
      } catch {
        closeStream();
        update({ error: t("Could not record audio"), phase: state.src ? "ready" : "empty" });
      }
    },
    pause() {
      if (recorder?.state !== "recording" || started === undefined) return;
      recorder.pause();
      stopClock();
      update({ phase: "paused", elapsed: Math.min(Math.floor(recorded / 1000), MAX_RECORDING_SECONDS) });
    },
    resume() {
      if (recorder?.state !== "paused") return;
      recorder.resume();
      update({ phase: "recording" });
      startClock();
    },
    finish,
    async upload(file) {
      if (destroyed || !["empty", "ready", "upload-error"].includes(state.phase)) return;
      if (draft && !(await confirmReplacement())) return;
      await upload(file);
    },
    async pick() {
      if (destroyed || !["empty", "ready", "upload-error"].includes(state.phase)) return;
      if (draft && !(await confirmReplacement())) return;
      const previous = state;
      update({ phase: "uploading", error: undefined });
      try {
        const [file] = await local.pickAttachments("audio");
        if (destroyed) return;
        if (file) apply(file);
        else update(previous);
      } catch {
        if (!destroyed) update({ ...previous, error: t("Could not load audio") });
      }
    },
    retryUpload: () => upload(),
    downloadDraft() {
      if (!draft || destroyed) return;
      const url = URL.createObjectURL(draft);
      const link = document.createElement("a");
      link.href = url;
      link.download = draft.name;
      document.body.append(link);
      try {
        link.click();
      } finally {
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 60_000);
      }
    },
    confirmDiscard(retry) {
      if (discarding || ["empty", "ready"].includes(state.phase)) return true;
      const { phase } = state;
      const source = draft;
      void confirmAction(t("Discard this recording?"), t("Delete"), t("You cannot undo this action.")).then(
        (accepted) => {
          if (!accepted || destroyed || phase !== state.phase || source !== draft) return;
          // The editor filters transactions synchronously. Authorize only this retry.
          discarding = true;
          try {
            retry();
          } finally {
            discarding = false;
          }
        },
      );
      return false;
    },
    destroy() {
      destroyed = true;
      stopClock();
      closeStream();
      if (recorder && recorder.state !== "inactive") recorder.stop();
      setBusy(false);
      listeners.clear();
    },
  };
}
