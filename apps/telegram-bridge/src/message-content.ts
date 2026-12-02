import { Api, type TelegramClient } from 'teleproto'
import { HttpError } from './http-error.ts'
import { long } from './sync/convert.ts'

const CHUNK_BYTES = 4 * 1024 * 1024
const RANGE_REQUEST_BYTES = 512 * 1024
const INLINE_TIMEOUT_MS = 9_000
const OMITTED_FIELDS = new Set(['flags', 'flags2', 'fileReference', 'accessHash', 'dcId', 'cachedPage', 'credentials'])

type Attachment = {
  index: number
  fileId: string
  mimeType: string
  name?: string
  size: number
}

type FileSource = Attachment & (
  | { data: Buffer }
  | { location: Api.TypeInputFileLocation, dcId: number }
)

type FileChunk = {
  index: number
  offset: number
  size: number
  nextOffset?: number
  data: string
}

export type MessageContentOptions = {
  attachmentIndex?: number
  offset?: number
  fileId?: string
  inline?: boolean
  imagesOnly?: boolean
}

export async function readMessageContent(client: TelegramClient, message: Api.Message | Api.MessageService, options: MessageContentOptions) {
  const sources: FileSource[] = []
  const media = await describeMessageMedia(client, message.media, sources)
  const service = describeTl(message.action, sources)
  const attachments = sources.map(({ index, fileId, mimeType, name, size }) => ({ index, fileId, mimeType, name, size }))
  const chunks: FileChunk[] = []
  const attachmentErrors: number[] = []
  if (options.attachmentIndex !== undefined) {
    const source = sources[options.attachmentIndex]
    if (!source) throw new HttpError(404, 'This Telegram message has no attachment with that index.')
    if (options.fileId && source.fileId !== options.fileId) {
      throw new HttpError(409, 'The message attachment changed. Start the download again with the current file ID.')
    }
    chunks.push(await downloadChunk(client, source, options.offset ?? 0, AbortSignal.timeout(INLINE_TIMEOUT_MS)))
  }
  else if (options.inline) {
    const signal = AbortSignal.timeout(INLINE_TIMEOUT_MS)
    let remaining = CHUNK_BYTES
    for (const source of sources) {
      if (source.size > remaining || (options.imagesOnly && !source.mimeType.startsWith('image/'))) continue
      if (signal.aborted) break
      try {
        const chunk = await downloadChunk(client, source, 0, signal)
        chunks.push(chunk)
        remaining -= chunk.size
      }
      catch {
        attachmentErrors.push(source.index)
      }
    }
  }

  return {
    messageType: message.className,
    text: message.message,
    media,
    service,
    entities: describeTl(message.entities, []),
    attachments,
    chunks,
    ...(attachmentErrors.length > 0 && { attachmentErrors }),
  }
}

async function describeMessageMedia(client: TelegramClient, media: Api.TypeMessageMedia | undefined, sources: FileSource[]) {
  if (!(media instanceof Api.MessageMediaStory) || media.story instanceof Api.StoryItem) {
    return describeTl(media, sources)
  }
  const signal = AbortSignal.timeout(1_500)
  const story = media.story instanceof Api.StoryItemDeleted ? media.story : await withAbort(signal, async () => {
    const peer = await client.getInputEntity(media.peer)
    signal.throwIfAborted()
    const result = await client.invoke(new Api.stories.GetStoriesByID({ peer, id: [media.id] }))
    return result.stories.find(item => item.id === media.id)
  }).catch(() => undefined)
  return {
    type: media.className,
    id: media.id,
    peer: describeTl(media.peer, sources),
    ...(media.viaMention && { viaMention: true }),
    ...(story instanceof Api.StoryItem
      ? { story: describeTl(story, sources) }
      : { availability: story instanceof Api.StoryItemDeleted ? 'deleted' : 'unavailable' }),
  }
}

function describeTl(value: unknown, sources: FileSource[]): unknown {
  if (value === null || typeof value !== 'object') return typeof value === 'bigint' ? String(value) : value
  if (Buffer.isBuffer(value)) return value.toString('base64')
  if (Array.isArray(value)) return value.map(item => describeTl(item, sources))
  if ('toJSNumber' in value && typeof value.toJSNumber === 'function') return String(value)

  if (value instanceof Api.Photo) return describePhoto(value, sources)
  if (value instanceof Api.Document) return describeDocument(value, sources)
  if ((value instanceof Api.MessageMediaPhoto || value instanceof Api.MessageMediaDocument) && value.ttlSeconds) {
    return { type: value.className, ttlSeconds: value.ttlSeconds, availability: 'self_destructing' }
  }

  const fields = 'originalArgs' in value && value.originalArgs && typeof value.originalArgs === 'object'
    ? value.originalArgs
    : value
  return {
    ...('className' in value && { type: value.className }),
    ...Object.fromEntries(Object.entries(fields)
      .filter(([key, field]) => field !== undefined && !OMITTED_FIELDS.has(key))
      .map(([key, field]) => [key, describeTl(field, sources)])),
  }
}

function describePhoto(photo: Api.Photo, sources: FileSource[]) {
  const sizes = photo.sizes.flatMap<{ variant: Api.PhotoSize | Api.PhotoSizeProgressive | Api.PhotoCachedSize, size: number }>(variant => {
    if (variant instanceof Api.PhotoSize) return [{ variant, size: variant.size }]
    if (variant instanceof Api.PhotoSizeProgressive) return [{ variant, size: Math.max(...variant.sizes) }]
    if (variant instanceof Api.PhotoCachedSize) return [{ variant, size: variant.bytes.length }]
    return []
  }).sort((a, b) => b.variant.w * b.variant.h - a.variant.w * a.variant.h)
  const selected = sizes.find(({ size }) => size > 0)
  if (!selected) return { type: 'Photo', id: String(photo.id), availability: 'unavailable' }
  const { variant, size } = selected
  const location = variant instanceof Api.PhotoCachedSize
    ? { data: variant.bytes }
    : {
        dcId: photo.dcId,
        location: new Api.InputPhotoFileLocation({
          id: photo.id, accessHash: photo.accessHash, fileReference: photo.fileReference, thumbSize: variant.type,
        }),
      }
  const attachmentIndex = addSource(sources, {
    ...location, fileId: `photo:${photo.id}:${variant.type}`, mimeType: 'image/jpeg', name: 'photo.jpg', size,
  })
  return { type: 'Photo', id: String(photo.id), width: variant.w, height: variant.h, attachmentIndex }
}

function describeDocument(document: Api.Document, sources: FileSource[]) {
  const attributes = document.attributes.map(attribute => describeTl(attribute, []))
  const size = Number(document.size)
  const name = document.attributes.find(attribute => attribute instanceof Api.DocumentAttributeFilename)?.fileName
  const mimeType = /^[\w!#$&^.+-]+\/[\w!#$&^.+-]+$/.test(document.mimeType)
    ? document.mimeType.toLowerCase()
    : 'application/octet-stream'
  const details = { type: 'Document', id: String(document.id), mimeType, attributes }
  if (!Number.isSafeInteger(size) || size < 0) return { ...details, availability: 'unavailable' }
  const attachmentIndex = addSource(sources, {
    fileId: `document:${document.id}`, mimeType, name, size, dcId: document.dcId,
    location: new Api.InputDocumentFileLocation({
      id: document.id, accessHash: document.accessHash, fileReference: document.fileReference, thumbSize: '',
    }),
  })
  return { ...details, attachmentIndex }
}

function addSource(sources: FileSource[], source: Omit<Attachment, 'index'> & ({ data: Buffer } | { location: Api.TypeInputFileLocation, dcId: number })) {
  const known = sources.find(item => item.fileId === source.fileId)
  if (known) return known.index
  const index = sources.length
  sources.push({ ...source, index })
  return index
}

async function downloadChunk(client: TelegramClient, source: FileSource, offset: number, signal: AbortSignal): Promise<FileChunk> {
  if (!Number.isSafeInteger(offset) || offset < 0 || (offset !== 0 && offset >= source.size)) {
    throw new HttpError(400, 'The byte offset is outside this attachment.')
  }
  const size = Math.min(source.size - offset, CHUNK_BYTES)
  let buffer: Buffer = Buffer.alloc(0)
  if (size > 0) {
    try {
      buffer = await withAbort(signal, async () => {
        if ('data' in source) return source.data.subarray(offset, offset + size)
        if (offset === 0 && size === source.size) {
          const data = await client.downloadFile(source.location, { dcId: source.dcId, fileSize: long(size), signal })
          return Buffer.isBuffer(data) ? data : Buffer.alloc(0)
        }
        // Telegram file requests are aligned, while MCP callers may resume at any byte.
        const start = Math.floor(offset / RANGE_REQUEST_BYTES) * RANGE_REQUEST_BYTES
        const prefix = offset - start
        const chunks: Buffer[] = []
        for await (const chunk of client.iterDownload(source.location, {
          offset: start, limit: prefix + size, requestSize: RANGE_REQUEST_BYTES, dcId: source.dcId, signal,
        })) chunks.push(chunk)
        return Buffer.concat(chunks).subarray(prefix, prefix + size)
      })
    }
    catch (error) {
      if (signal.aborted) throw new HttpError(504, 'Telegram did not finish downloading this attachment in time.')
      throw error
    }
  }
  if (buffer.length !== size) throw new HttpError(404, 'Telegram returned an incomplete attachment.')
  return {
    index: source.index, offset, size, data: buffer.toString('base64'),
    ...(offset + size < source.size && { nextOffset: offset + size }),
  }
}

async function withAbort<T>(signal: AbortSignal, operation: () => Promise<T>): Promise<T> {
  signal.throwIfAborted()
  let abort!: () => void
  const expired = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
  })
  try {
    return await Promise.race([operation(), expired])
  }
  finally {
    signal.removeEventListener('abort', abort)
  }
}
