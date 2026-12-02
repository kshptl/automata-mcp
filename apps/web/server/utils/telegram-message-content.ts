import type { TelegramAttachment, TelegramAttachmentChunk, TelegramMessageContent } from './telegram'

const DOWNLOAD_CONCURRENCY = 4
const DOWNLOAD_WINDOW_MS = 10_000
const MAX_RESPONSE_BYTES = 16 * 1024 * 1024
const INLINE_IMAGE = /^image\/(jpeg|png|gif|webp)$/

type MessageRef = { chatId: string, messageId: number }

type MessageWithMedia = {
  chatId: string
  id: number
  media?: string
  service?: Record<string, unknown>
  deleted?: true
}

type AttachmentBlock =
  | { type: 'image', data: string, mimeType: string }
  | { type: 'resource', resource: { uri: string, mimeType: string, blob: string } }

function attachmentBlock(ref: MessageRef, file: TelegramAttachment, chunk: TelegramAttachmentChunk): AttachmentBlock {
  if (INLINE_IMAGE.test(file.mimeType) && chunk.offset === 0 && chunk.nextOffset === undefined) {
    return { type: 'image', data: chunk.data, mimeType: file.mimeType }
  }
  return {
    type: 'resource',
    resource: {
      uri: `telegram://message/${ref.chatId}/${ref.messageId}/attachment/${file.index}?offset=${chunk.offset}`,
      mimeType: file.mimeType,
      blob: chunk.data,
    },
  }
}

function placeMessageContent(ref: MessageRef, value: TelegramMessageContent, blocks: AttachmentBlock[], imagesOnly: boolean) {
  const { attachments, chunks, attachmentErrors, ...details } = value
  const files = attachments.filter(file => !imagesOnly || file.mimeType.startsWith('image/'))
  return {
    ...ref,
    ...details,
    attachments: files.map(file => {
      const chunk = chunks.find(item => item.index === file.index)
      if (!chunk) {
        return { ...file, status: attachmentErrors?.includes(file.index) ? 'unavailable' : 'available' } as const
      }
      blocks.push(attachmentBlock(ref, file, chunk))
      return {
        ...file,
        contentIndex: blocks.length,
        offset: chunk.offset,
        chunkSize: chunk.size,
        ...(chunk.nextOffset !== undefined && { nextOffset: chunk.nextOffset }),
      }
    }),
  }
}

function mediaResult(structuredContent: Record<string, unknown>, blocks: AttachmentBlock[]) {
  return {
    structuredContent,
    content: [{ type: 'text' as const, text: JSON.stringify(structuredContent) }, ...blocks],
  }
}

export function telegramMessageContentResult(ref: MessageRef, value: TelegramMessageContent) {
  const blocks: AttachmentBlock[] = []
  return mediaResult(placeMessageContent(ref, value, blocks, false), blocks)
}

export async function withTelegramMedia(
  result: Record<string, unknown>,
  messages: MessageWithMedia[],
  imageOffset: number,
  imagesOnly: boolean,
) {
  const candidates = messages.filter(message => !message.deleted && (message.media || message.service))
  const bridge = useTelegramBridge()
  const blocks: AttachmentBlock[] = []
  const messageContent: Array<ReturnType<typeof placeMessageContent> | (MessageRef & { status: 'unavailable' })> = []
  const images: Array<MessageRef & { contentIndex: number, mimeType: string, size: number }> = []
  const stopStartingBatchesAt = performance.now() + DOWNLOAD_WINDOW_MS
  let bytes = 0
  let nextOffset = imageOffset

  batches: while (nextOffset < candidates.length && performance.now() < stopStartingBatchesAt) {
    const batch = candidates.slice(nextOffset, nextOffset + DOWNLOAD_CONCURRENCY)
    const downloads = await Promise.allSettled(batch.map(message =>
      bridge.messageContent(message.chatId, message.id, { inline: true, imagesOnly })))
    for (const [index, download] of downloads.entries()) {
      const message = batch[index]!
      const ref = { chatId: message.chatId, messageId: message.id }
      if (download.status === 'rejected') {
        messageContent.push({ ...ref, status: 'unavailable' })
      }
      else {
        const size = download.value.chunks.reduce((sum, chunk) => sum + chunk.size, 0)
        if (bytes + size > MAX_RESPONSE_BYTES) break batches
        const entry = placeMessageContent(ref, download.value, blocks, imagesOnly)
        messageContent.push(entry)
        for (const file of entry.attachments) {
          if ('contentIndex' in file && file.contentIndex && blocks[file.contentIndex - 1]?.type === 'image') {
            images.push({ ...ref, contentIndex: file.contentIndex, mimeType: file.mimeType, size: file.size })
          }
        }
        bytes += size
      }
      nextOffset++
    }
  }
  return mediaResult({
    ...result,
    messageContent,
    images,
    ...(nextOffset < candidates.length && { nextImageOffset: nextOffset }),
  }, blocks)
}
