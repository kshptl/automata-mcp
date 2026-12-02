import type { StoredWhatsAppMessage } from './evolution-db'

const MAX_DOWNLOAD = 24 * 1024 * 1024
const INLINE_BYTES = 4 * 1024 * 1024
const RESPONSE_BYTES = 16 * 1024 * 1024
const MAX_API_BODY = Math.ceil(MAX_DOWNLOAD / 3) * 4 + 64 * 1024
const FILE_TYPES = new Set(['imageMessage', 'videoMessage', 'ptvMessage', 'documentMessage', 'audioMessage', 'stickerMessage'])
const INLINE_IMAGES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp'])
const DETAIL_FIELDS: Record<string, string[]> = {
  locationMessage: ['degreesLatitude', 'degreesLongitude', 'name', 'address', 'url', 'comment'],
  liveLocationMessage: ['degreesLatitude', 'degreesLongitude', 'caption', 'speedInMps', 'degreesClockwiseFromMagneticNorth'],
  contactMessage: ['displayName', 'vcard'],
  contactsArrayMessage: ['displayName', 'contacts'],
  reactionMessage: ['text', 'senderTimestampMs'],
  extendedTextMessage: ['title', 'description', 'canonicalUrl', 'matchedText'],
  albumMessage: ['expectedImageCount', 'expectedVideoCount'],
  eventMessage: ['name', 'description', 'startTime', 'endTime', 'location', 'isCanceled'],
  pollResultSnapshotMessage: ['name', 'pollVotes', 'contextInfo'],
}

type Reference = { jid: string, id: string }
type File = { name?: string, mimeType: string, size?: number }
type Content = { type?: string, details?: Record<string, unknown>, replyToMessageId?: string, file?: File, status?: string }
type Block = { type: 'image', mimeType: string, data: string }
  | { type: 'audio', mimeType: string, data: string }
  | { type: 'resource', resource: { uri: string, mimeType: string, blob: string } }

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function fields(source: Record<string, unknown>, names: string[]) {
  return Object.fromEntries(names.filter(name => source[name] !== undefined && name !== 'contextInfo')
    .map(name => [name, source[name]]))
}

function canonicalMime(value: unknown): string {
  const mime = typeof value === 'string' ? value.toLowerCase().split(';')[0]?.trim() : undefined
  return mime && /^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/.test(mime) ? mime : 'application/octet-stream'
}

function bytesOf(value: unknown): number | undefined {
  const number = typeof value === 'string' || typeof value === 'number'
    ? Number(value)
    : typeof object(value).low === 'number' && typeof object(value).high === 'number'
      ? (Number(object(value).low) >>> 0) + Number(object(value).high) * 2 ** 32
      : NaN
  return Number.isSafeInteger(number) && number >= 0 ? number : undefined
}

function describe(row: StoredWhatsAppMessage) {
  const normalized = classifyContent(row.message, row.messageType ?? undefined)
  const payload = object(normalized.payload)
  const type = normalized.type
  if (!type) return { payload, content: {} as Content }
  const body = object(payload[type])
  const replyToMessageId = stanzaIdOf(row.stanzaId, payload)
  const content: Content = { type, ...(replyToMessageId && { replyToMessageId }) }
  if (type.startsWith('viewOnceMessage') || body.viewOnce === true) {
    content.status = 'view_once'
  }
  else if (normalized.unreadable) {
    content.status = normalized.unreadable
  }
  else if (FILE_TYPES.has(type) && Object.keys(body).length) {
    content.file = {
      ...(typeof body.fileName === 'string' && { name: body.fileName }),
      mimeType: canonicalMime(body.mimetype),
      size: bytesOf(body.fileLength),
    }
    content.details = fields(body, ['caption', 'width', 'height', 'seconds', 'ptt', 'gifPlayback', 'isAnimated'])
  }
  else if (type.startsWith('pollCreationMessage')) {
    content.details = { ...fields(body, ['name', 'selectableOptionsCount']),
      ...(Array.isArray(body.options) && { options: body.options.map(option => fields(object(option), ['optionName'])) }) }
  }
  else if (type === 'pollUpdateMessage') {
    content.details = { pollMessageId: object(body.pollCreationMessageKey).id, vote: 'encrypted' }
  }
  else if (DETAIL_FIELDS[type]) {
    content.details = fields(body, DETAIL_FIELDS[type])
  }
  else if (typeof payload.conversation === 'string') {
    content.details = { text: payload.conversation }
  }
  return { payload, content }
}

async function download(row: StoredWhatsAppMessage, payload: Record<string, unknown>, file: File) {
  const { instance } = useMcpAuth()
  const evolution = useEvolutionClient()
  const response = await evolution.raw<ReadableStream<Uint8Array>>(
    `/chat/getBase64FromMediaMessage/${encodeURIComponent(instance.name)}`, {
      method: 'POST', responseType: 'stream',
      body: { message: { key: row.key, message: payload }, convertToMp4: false },
    },
  )
  const reader = response._data?.getReader()
  if (!reader) throw createError({ statusCode: 502, message: 'WhatsApp returned no attachment data.' })
  const parts: Uint8Array[] = []
  let size = 0
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.length
      if (size > MAX_API_BODY) {
        await reader.cancel()
        throw createError({ statusCode: 413, message: 'This WhatsApp attachment exceeds the 24 MiB download limit.' })
      }
      parts.push(value)
    }
  }
  finally {
    reader.releaseLock()
  }
  const result = object(JSON.parse(Buffer.concat(parts, size).toString('utf8')))
  if (typeof result.base64 !== 'string' || !result.base64.length) {
    throw createError({ statusCode: 404, message: 'WhatsApp could not retrieve this attachment.' })
  }
  const data = Buffer.from(result.base64, 'base64')
  if (!data.length) throw createError({ statusCode: 404, message: 'WhatsApp returned an empty attachment.' })
  if (data.length > MAX_DOWNLOAD) throw createError({ statusCode: 413, message: 'This WhatsApp attachment exceeds the 24 MiB download limit.' })
  return { data, mimeType: result.mimetype ? canonicalMime(result.mimetype) : file.mimeType,
    name: typeof result.fileName === 'string' ? result.fileName : file.name }
}

async function fetchContent(row: StoredWhatsAppMessage, ref: Reference, inline: boolean, offset: number) {
  const { content, payload } = describe(row)
  const file = content.file
  if (!file) {
    if (offset !== 0) throw createError({ statusCode: 400, message: 'This message has no attachment to resume.' })
    return { metadata: { ...ref, ...content } }
  }
  if (file.size !== undefined && file.size > MAX_DOWNLOAD) {
    return { metadata: { ...ref, ...content, status: 'too_large' } }
  }
  if (inline && (file.size === undefined || file.size > INLINE_BYTES)) {
    return { metadata: { ...ref, ...content, status: 'available' } }
  }
  let downloaded: Awaited<ReturnType<typeof download>>
  try {
    downloaded = await download(row, payload, file)
  }
  catch (error) {
    const status = httpStatusOf(error) === 413 ? 'too_large' : 'unavailable'
    return { metadata: { ...ref, ...content, status } }
  }
  const { data, mimeType, name } = downloaded
  if (offset >= data.length) throw createError({ statusCode: 400, message: 'The byte offset is outside this attachment.' })
  const end = Math.min(offset + INLINE_BYTES, data.length)
  const base64 = data.subarray(offset, end).toString('base64')
  const whole = offset === 0 && end === data.length
  let block: Block
  if (whole && INLINE_IMAGES.has(mimeType)) {
    block = { type: 'image', mimeType, data: base64 }
  }
  else if (whole && (mimeType === 'audio/wav' || mimeType === 'audio/mpeg')) {
    block = { type: 'audio', mimeType, data: base64 }
  }
  else {
    block = { type: 'resource', resource: {
      uri: `whatsapp://message/${encodeURIComponent(ref.jid)}/${encodeURIComponent(ref.id)}?offset=${offset}`,
      mimeType, blob: base64,
    } }
  }
  return {
    metadata: { ...ref, ...content, file: { name, mimeType, size: data.length, offset, chunkSize: end - offset,
      ...(end < data.length && { nextOffset: end }) } },
    block,
    bytes: end - offset,
  }
}

function render(structuredContent: Record<string, unknown>, blocks: Block[]) {
  return { structuredContent, content: [{ type: 'text' as const, text: JSON.stringify(structuredContent) }, ...blocks] }
}

export async function whatsappMessageContent(ref: Reference, offset: number) {
  const { instance, scope } = useMcpAuth()
  assertChatAllowed(scope, ref.jid)
  const [row] = await whatsappMessageRecords(instance, [ref])
  if (!row) throw createError({ statusCode: 404, message: 'No synced WhatsApp message has that ID in this chat.' })
  const result = await fetchContent(row, ref, false, offset)
  return render({ ...result.metadata, ...(result.block && { contentIndex: 1 }) }, result.block ? [result.block] : [])
}

export async function withWhatsAppContent(result: Record<string, unknown>, refs: Reference[], mediaOffset: number) {
  const { instance, scope } = useMcpAuth()
  for (const ref of refs) assertChatAllowed(scope, ref.jid)
  const rows = await whatsappMessageRecords(instance, refs.slice(mediaOffset))
  const byRef = new Map(rows.map(row => [JSON.stringify([row.key.remoteJid, row.key.id]), row]))
  const blocks: Block[] = []
  const messageContent = []
  const startDeadline = performance.now() + 8_000
  let bytes = 0
  let next = mediaOffset
  batches: while (next < refs.length && performance.now() < startDeadline) {
    const batch = refs.slice(next, next + 4)
    const fetched = await Promise.all(batch.map(async ref => {
      const row = byRef.get(JSON.stringify([ref.jid, ref.id]))
      return row ? fetchContent(row, ref, true, 0) : { metadata: { ...ref, status: 'unavailable' } }
    }))
    for (const entry of fetched) {
      if ('block' in entry && entry.block) {
        if (bytes + entry.bytes > RESPONSE_BYTES) break batches
        bytes += entry.bytes
        blocks.push(entry.block)
        messageContent.push({ ...entry.metadata, contentIndex: blocks.length })
      }
      else messageContent.push(entry.metadata)
      next++
    }
  }
  return render({ ...result, messageContent, ...(next < refs.length && { nextMediaOffset: next }) }, blocks)
}


/**
 * One message's picture as an MCP image block: the full image when it is a
 * viewable image under the inline limit, else the JPEG thumbnail WhatsApp
 * stores in the payload (videos, documents, link previews), which needs no
 * download and works while the account is disconnected.
 */
export async function whatsappImage(ref: Reference) {
  const { instance, scope } = useMcpAuth()
  assertChatAllowed(scope, ref.jid)
  const [row] = await whatsappMessageRecords(instance, [ref])
  if (!row) throw createError({ statusCode: 404, message: 'No synced WhatsApp message has that ID in this chat.' })
  const { content, payload } = describe(row)
  const body = object(payload[content.type ?? ''])
  const thumbnail = typeof body.jpegThumbnail === 'string' && body.jpegThumbnail.length ? body.jpegThumbnail : undefined
  const file = content.file
  if (file && INLINE_IMAGES.has(file.mimeType) && (file.size === undefined || file.size <= INLINE_BYTES)) {
    try {
      const { data, mimeType } = await download(row, payload, file)
      if (INLINE_IMAGES.has(mimeType) && data.length <= INLINE_BYTES) {
        return render({ ...ref, type: content.type, mimeType, size: data.length, ...content.details },
          [{ type: 'image', mimeType, data: data.toString('base64') }])
      }
    }
    catch (error) {
      if (!thumbnail) {
        throw createError({ statusCode: 404, message: 'WhatsApp could not deliver this image. Older media expires on WhatsApp\'s servers, '
          + 'and downloads also fail while the account is disconnected.', cause: error })
      }
    }
  }
  if (thumbnail) {
    return render({ ...ref, type: content.type, thumbnail: true, mimeType: 'image/jpeg', ...(file && { file }), ...content.details },
      [{ type: 'image', mimeType: 'image/jpeg', data: thumbnail }])
  }
  throw createError({ statusCode: 422, message: content.status === 'view_once'
    ? 'This is a view-once message, which cannot be retrieved.'
    : 'This message has no image or preview thumbnail. Use get-whatsapp-message-content for other attachments.' })
}
