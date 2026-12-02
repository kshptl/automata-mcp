import { Api, type TelegramClient } from 'teleproto'
import { HttpError } from './http-error.ts'
import { long } from './sync/convert.ts'

const MAX_IMAGE_BYTES = 5 * 1024 * 1024
const INLINE_IMAGES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp'])
type DownloadablePhotoSize = Api.PhotoSize | Api.PhotoSizeProgressive | Api.PhotoCachedSize

export async function downloadMessageImage(client: TelegramClient, message: Api.Message) {
  const media = message.media
  const photo = media instanceof Api.MessageMediaPhoto && !media.ttlSeconds && media.photo instanceof Api.Photo
    ? media.photo
    : undefined
  const document = media instanceof Api.MessageMediaDocument && !media.ttlSeconds && media.document instanceof Api.Document
    ? media.document
    : undefined
  const mimeType = photo ? 'image/jpeg' : document?.mimeType.toLowerCase()
  if (!mimeType || !INLINE_IMAGES.has(mimeType)) {
    throw new HttpError(422, 'This message has no downloadable JPEG, PNG, GIF or WebP image.')
  }

  const sizes = photo?.sizes.flatMap<{ size: DownloadablePhotoSize, bytes: number }>(size => {
    if (size instanceof Api.PhotoSize) return [{ size, bytes: size.size }]
    if (size instanceof Api.PhotoSizeProgressive) return [{ size, bytes: Math.max(...size.sizes) }]
    if (size instanceof Api.PhotoCachedSize) return [{ size, bytes: size.bytes.length }]
    return []
  }).sort((a, b) => b.size.w * b.size.h - a.size.w * a.size.h)
  const selected = sizes?.find(({ bytes }) => bytes > 0 && bytes <= MAX_IMAGE_BYTES)
  if (photo && !sizes?.length) throw new HttpError(404, 'Telegram has no downloadable size for this photo.')
  if ((photo && !selected) || document?.size.greater(MAX_IMAGE_BYTES)) throw imageTooLarge()

  const signal = AbortSignal.timeout(10_000)
  const options = {
    signal,
    progressCallback: (bytes: ReturnType<typeof long>) => {
      if (bytes.greater(MAX_IMAGE_BYTES)) throw imageTooLarge()
    },
  }
  let data: Buffer | string | undefined
  try {
    if (photo && selected) {
      // Fetch the selected size by its Telegram type. Teleproto's downloadMedia
      // does not accept a progressive PhotoSize object as the thumbnail argument.
      data = selected.size instanceof Api.PhotoCachedSize
        ? selected.size.bytes
        : await client.downloadFile(new Api.InputPhotoFileLocation({
          id: photo.id,
          accessHash: photo.accessHash,
          fileReference: photo.fileReference,
          thumbSize: selected.size.type,
        }), { ...options, dcId: photo.dcId, fileSize: long(selected.bytes) })
    }
    else {
      data = await client.downloadMedia(message, options)
    }
  }
  catch (error) {
    if (!signal.aborted) throw error
  }
  if (signal.aborted) throw new HttpError(504, 'Telegram did not finish downloading this image in time.')
  if (!Buffer.isBuffer(data) || !data.length) throw new HttpError(404, 'Telegram could not retrieve this image.')
  if (data.length > MAX_IMAGE_BYTES) throw imageTooLarge()

  return { mimeType, size: data.length, data: data.toString('base64') }
}

function imageTooLarge(): HttpError {
  return new HttpError(413, 'This image exceeds the 5 MiB download limit.')
}
