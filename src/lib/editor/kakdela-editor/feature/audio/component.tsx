import { useEffect, useState, useSyncExternalStore } from "react";
import { Download, Mic, Paperclip, Square, Trash2 } from "lucide-react";
import { attachmentId, attachmentUrl, local } from "@/platform";
import { tFor } from "@/i18n";
import type { AudioBlockSession } from "./types";

export function AudioBlock({
  session,
  label,
  editable,
  remove,
}: {
  session: AudioBlockSession;
  label: string;
  editable: boolean;
  canEdit(): boolean;
  remove(): void;
  clear(): void;
}) {
  const t = tFor(document.documentElement.lang === "ru" ? "ru" : "en");
  const { src, phase, error } = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const [url, setUrl] = useState("");
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    setUrl("");
    setFailed(false);
    if (src)
      void attachmentUrl(src, "audio").then(
        (value) => {
          if (active) {
            setUrl(value);
            setFailed(!value);
          }
        },
        () => {
          if (active) setFailed(true);
        },
      );
    return () => {
      active = false;
    };
  }, [src]);
  const id = attachmentId(src);
  const busy = phase === "recording" || phase === "requesting" || phase === "uploading";
  return (
    <div className="local-audio" contentEditable={false}>
      {url && <audio controls src={url} aria-label={label || t("Audio recording")} onError={() => setFailed(true)} />}
      {phase === "recording" && (
        <>
          <span>{t("Recording…")}</span>
          <button className="control outline" onClick={session.finish}>
            <Square size={14} />
            {t("Stop recording")}
          </button>
        </>
      )}
      {editable && !busy && (
        <>
          {!src && (
            <button className="control outline" onClick={() => void session.record()}>
              <Mic size={14} />
              {t("Record")}
            </button>
          )}
          <button className="control outline" onClick={() => void session.pick()}>
            <Paperclip size={14} />
            {t(src ? "Replace audio" : "Choose audio")}
          </button>
          <button
            className="control icon"
            title={t("Remove audio block")}
            aria-label={t("Remove audio block")}
            onClick={remove}
          >
            <Trash2 size={15} />
          </button>
        </>
      )}
      {id && (
        <button
          className="control icon"
          title={t("Save file")}
          aria-label={t("Save file")}
          onClick={() => void local.exportAttachment(id).catch(() => setFailed(true))}
        >
          <Download size={15} />
        </button>
      )}
      {error && <span role="alert">{error}</span>}
      {phase === "upload-error" && (
        <button className="control" onClick={() => void session.retryUpload()}>
          {t("Retry")}
        </button>
      )}
      {failed && <span role="alert">{t("Could not load audio")}</span>}
    </div>
  );
}
