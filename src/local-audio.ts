import { localizedError, type Message, tFor } from "./i18n";
import { confirmAction } from "./confirm-action";
import { parseManagedAudioHref } from "./lib/audio/markdown";
import {
  MAX_RECORDING_SECONDS,
  type AudioBlockSession,
  type AudioBlockSnapshot,
} from "./lib/editor/kakdela-editor/feature/audio/types";
import { attachmentHref, local } from "./platform";
import type { Attachment, Language } from "./model";

const importErrors: Readonly<Record<string, Message>> = {
  audio_invalid: "Could not process this file. Try another file.",
  audio_unsupported: "This audio codec is not supported",
  audio_no_track: "This video has no audio track",
  audio_timeout: "Audio import timed out. Try again.",
  too_large: "The file exceeds the audio import limits",
};

export function createLocalAudio(
  src: string,
  persist: (href: string, label?: string) => boolean,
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
  let importing: { id: string; previous: AudioBlockSnapshot } | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let started: number | undefined;
  let recorded = 0;
  const update = (patch: Partial<AudioBlockSnapshot>) => {
    state = { ...state, ...patch };
    setBusy(["requesting", "recording", "paused", "uploading", "importing", "upload-error"].includes(state.phase));
    listeners.forEach((listener) => listener());
  };
  function apply(file: Attachment, label?: string) {
    if (file.kind !== "audio") throw new Error(t("Could not load audio"));
    const href = attachmentHref(file);
    if (!parseManagedAudioHref(href)) throw new Error(t("Could not load audio"));
    const previous = state.src;
    update({ src: href, phase: "ready", error: undefined });
    if (!(label === undefined ? persist(href) : persist(href, label))) {
      update({ src: previous, phase: previous ? "ready" : "empty" });
      return false;
    }
    draft = undefined;
    return true;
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
  async function importAudio(load: (operation: string) => Promise<Attachment[]>, useFileName = false) {
    if (destroyed || !["empty", "ready", "upload-error"].includes(state.phase)) return;
    if (draft && !(await confirmReplacement())) return;
    const operation = { id: crypto.randomUUID(), previous: state };
    importing = operation;
    update({ phase: "importing", error: undefined });
    try {
      const files = await load(operation.id);
      if (importing !== operation) return;
      if (files.length > 1) throw new Error(t("Could not load audio"));
      const [file] = files;
      if (file && !apply(file, useFileName ? file.name : undefined)) {
        update({ ...operation.previous, error: t("Could not save your changes") });
      } else if (!file) update(operation.previous);
      if (importing === operation) importing = undefined;
    } catch (error) {
      // Apply may fail after the native operation succeeds. Always respect a
      // newer operation or a destroyed session, including late rejections.
      if (destroyed || importing !== operation) return;
      importing = undefined;
      if (error === "audio_cancelled") {
        update(operation.previous);
        return;
      }
      let message = t("Could not load audio");
      if (typeof error === "string") {
        message = Object.hasOwn(importErrors, error) ? t(importErrors[error]) : localizedError(error, t);
      }
      update({ ...operation.previous, error: message });
    }
  }
  function cancelImport() {
    const operation = importing;
    if (!operation) return;
    importing = undefined;
    if (!destroyed) update(operation.previous);
    // Retire locally even if native cancellation races completion or fails.
    void local.cancelAudioImport(operation.id).catch(() => undefined);
  }
  async function upload() {
    if (!draft || destroyed || state.phase === "uploading" || state.phase === "importing") return;
    update({ phase: "uploading", error: undefined });
    try {
      const attachment = await local.putFile(draft);
      if (!destroyed && !apply(attachment)) update({ phase: "upload-error", error: t("Could not save your changes") });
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
    drop: (ticket) => importAudio((operation) => local.importDrop(ticket, true, operation), true),
    pick: () => importAudio((operation) => local.pickAttachments("audio", operation)),
    cancelImport,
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
      const operation = importing;
      void confirmAction(
        t(operation ? "Cancel audio import?" : "Discard this recording?"),
        t(operation ? "Cancel import" : "Delete"),
        t(operation ? "You can choose or drop the file again." : "You cannot undo this action."),
      ).then((accepted) => {
        if (!accepted || destroyed || phase !== state.phase || source !== draft || importing !== operation) return;
        if (operation) cancelImport();
        // The editor filters transactions synchronously. Authorize only this retry.
        discarding = true;
        try {
          retry();
        } finally {
          discarding = false;
        }
      });
      return false;
    },
    destroy() {
      destroyed = true;
      cancelImport();
      stopClock();
      closeStream();
      if (recorder && recorder.state !== "inactive") recorder.stop();
      setBusy(false);
      listeners.clear();
    },
  };
}
