import { $ctx } from "@milkdown/kit/utils";

export interface ImageBlockViewConfig {
  mobile?: boolean;
  imageIcon?: string;
  captionIcon?: string;
  uploadButton?: string;
  confirmButton?: string;
  uploadPlaceholderText: string;
  captionPlaceholderText: string;
  onUpload: (file: File, signal?: AbortSignal) => Promise<string>;
  captureUpload?: () => ((file: File, signal?: AbortSignal) => Promise<string | null>) | undefined;
  proxyDomURL?: (url: string) => Promise<string> | string;
  onImageLoadError?: (event: Event) => void | Promise<void>;
  maxWidth?: number;
  maxHeight?: number;
}

export const imageBlockConfig = $ctx(
  {
    imageIcon: "",
    captionIcon: "",
    uploadButton: "Upload file",
    confirmButton: "Confirm",
    uploadPlaceholderText: "or paste the image link ...",
    captionPlaceholderText: "Image caption",
    onUpload: (file) => Promise.resolve(URL.createObjectURL(file)),
  } as ImageBlockViewConfig,
  "kakDelaImageBlockConfigCtx",
);

export interface InlineImageViewConfig {
  captureUpload?: () => ((file: File, signal?: AbortSignal) => Promise<string | null>) | undefined;
  imageIcon?: string;
  uploadButton?: string;
  confirmButton?: string;
  uploadPlaceholderText: string;
  onUpload: (file: File, signal?: AbortSignal) => Promise<string>;
  proxyDomURL?: (url: string) => Promise<string> | string;
}

export const inlineImageConfig = $ctx(
  {
    imageIcon: "",
    uploadButton: "Upload",
    confirmButton: "Confirm",
    uploadPlaceholderText: "or paste link",
    onUpload: (file) => Promise.resolve(URL.createObjectURL(file)),
  } as InlineImageViewConfig,
  "kakDelaInlineImageConfigCtx",
);
