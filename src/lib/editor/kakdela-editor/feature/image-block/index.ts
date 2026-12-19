import type { DefineFeature } from '../shared'

import { kakDelaFeatureConfig } from '../../core/slice'
import { captionIcon, imageIcon, confirmIcon } from '../../icons'
import { KakDelaFeature } from '../index'
import { imageDisplaySizePlugin } from './display-size'
import { imageOperationsPlugin } from './operations'
import { imageBlockConfig, inlineImageConfig } from './config'
import { imageBlockView, inlineImageView } from './view'
import { imageBlockSchema, remarkImageBlockPlugin } from './schema'

interface ImageBlockConfig {
  captureUpload: () => ((file: File, signal?: AbortSignal) => Promise<string | null>) | undefined
  mobile: boolean
  onUpload: (file: File) => Promise<string>
  proxyDomURL: (url: string) => Promise<string> | string

  inlineImageIcon: string
  inlineConfirmButton: string
  inlineUploadButton: string
  inlineUploadPlaceholderText: string
  inlineOnUpload: (file: File) => Promise<string>

  blockImageIcon: string
  blockConfirmButton: string
  blockCaptionIcon: string
  blockUploadButton: string
  blockCaptionPlaceholderText: string
  blockUploadPlaceholderText: string
  blockOnUpload: (file: File) => Promise<string>
  onImageLoadError: (event: Event) => void | Promise<void>
  maxWidth: number
  maxHeight: number
}

export type ImageBlockFeatureConfig = Partial<ImageBlockConfig>

export const imageBlock: DefineFeature<ImageBlockFeatureConfig> = (
  editor,
  config
) => {
  editor
    .config(kakDelaFeatureConfig(KakDelaFeature.ImageBlock))
    .config((ctx) => {
      ctx.update(inlineImageConfig.key, (value) => ({
        captureUpload: config?.captureUpload,
        uploadButton: config?.inlineUploadButton ?? 'Upload',
        imageIcon: config?.inlineImageIcon ?? imageIcon,
        confirmButton: config?.inlineConfirmButton ?? confirmIcon,
        uploadPlaceholderText:
          config?.inlineUploadPlaceholderText ?? 'or paste link',
        onUpload: config?.inlineOnUpload ?? config?.onUpload ?? value.onUpload,
        proxyDomURL: config?.proxyDomURL,
      }))
      ctx.update(imageBlockConfig.key, (value) => ({
        captureUpload: config?.captureUpload,
        uploadButton: config?.blockUploadButton ?? 'Upload file',
        imageIcon: config?.blockImageIcon ?? imageIcon,
        captionIcon: config?.blockCaptionIcon ?? captionIcon,
        confirmButton: config?.blockConfirmButton ?? 'Confirm',
        captionPlaceholderText:
          config?.blockCaptionPlaceholderText ?? 'Write Image Caption',
        uploadPlaceholderText:
          config?.blockUploadPlaceholderText ?? 'or paste link',
        onUpload: config?.blockOnUpload ?? config?.onUpload ?? value.onUpload,
        proxyDomURL: config?.proxyDomURL,
        onImageLoadError: config?.onImageLoadError ?? value.onImageLoadError,
        maxWidth: config?.maxWidth,
        maxHeight: config?.maxHeight,
        mobile: config?.mobile ?? false,
      }))
    })
    .use(remarkImageBlockPlugin)
    .use(imageBlockSchema)
    .use(imageBlockView)
    .use(imageBlockConfig)
    .use(imageOperationsPlugin)
    .use(imageDisplaySizePlugin)
    .use(inlineImageConfig)
    .use(inlineImageView)
}

export { IMAGE_DATA_TYPE, imageBlockSchema } from './schema'
export { imageBlockConfig } from './config'
