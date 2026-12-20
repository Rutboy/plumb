import { useState, type ComponentProps } from "react";
import { tFor } from "@/i18n";
import type { KakDelaEditorImageOptions } from "@/lib/editor/kakdela-editor";
import type { Language } from "@/model";
import { MarkdownEditor } from "./markdown-editor";

type EditorProps = ComponentProps<typeof MarkdownEditor>;
type EditorImageIntegration = {
  images: KakDelaEditorImageOptions;
  onImagePasteFallback(count: number): void;
};
type NoteContentEditorProps = Omit<EditorProps, "create"> & {
  language: Language;
  create(...args: [...Parameters<EditorProps["create"]>, EditorImageIntegration]): ReturnType<EditorProps["create"]>;
  uploadImage(file: File, signal?: AbortSignal): Promise<string>;
};

// Image feedback is shared by the regular note and the journal, as in KakDela's NoteContentEditor.
export function NoteContentEditor({ language, create, uploadImage, ...props }: NoteContentEditorProps) {
  const t = tFor(language);
  const [imageUploadsInFlight, setImageUploadsInFlight] = useState(0);
  const [imageUploadError, setImageUploadError] = useState<"import" | "paste">();
  const beginImageUpload = () => setImageUploadError(undefined);
  const uploadEditorImage: KakDelaEditorImageOptions["upload"] = async (file, signal) => {
    if (props.readOnly) return null;
    signal?.throwIfAborted();
    setImageUploadsInFlight((count) => count + 1);
    try {
      return await uploadImage(file, signal);
    } catch (error) {
      if (!signal?.aborted && !(error instanceof DOMException && error.name === "AbortError")) {
        setImageUploadError("import");
      }
      throw error;
    } finally {
      setImageUploadsInFlight((count) => Math.max(0, count - 1));
    }
  };
  const uploadStatus =
    imageUploadsInFlight > 1
      ? t("Importing images: {count}").replace("{count}", String(imageUploadsInFlight))
      : t("Importing image…");

  return (
    <>
      {imageUploadsInFlight > 0 && (
        <p className="image-upload-feedback" role="status" aria-label={uploadStatus}>
          {uploadStatus}
        </p>
      )}
      {imageUploadError && (
        <p className="image-upload-feedback image-upload-feedback-error" role="alert">
          {imageUploadError === "paste"
            ? t(
                "Images from pasted HTML were replaced with descriptions. Save an image to your device and add it through the Image menu, or paste the image file.",
              )
            : t("Could not add the image. Try again.")}
        </p>
      )}
      <MarkdownEditor
        {...props}
        create={(root, persistence, experience) =>
          create(root, persistence, experience, {
            images: {
              enabled: true,
              canCreate: () => !props.readOnly,
              onUploadStart: beginImageUpload,
              upload: uploadEditorImage,
            },
            onImagePasteFallback: () => setImageUploadError("paste"),
          })
        }
      />
    </>
  );
}
