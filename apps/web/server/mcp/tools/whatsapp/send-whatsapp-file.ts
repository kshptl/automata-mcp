import { z } from 'zod'

const MIME_TYPE = /^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/

/**
 * Write tool: one video, audio file or document, with an optional caption.
 * Images go through `send-whatsapp-image`, which checks the bytes are a photo.
 *
 * The file reaches Evolution as base64 this server fetched (`loadSendBytes`,
 * send-image.ts: pinned, guarded against private addresses, 5 MB cap), never
 * as a URL Evolution would download from inside our network.
 */
export default defineKindTool({
  name: 'send-whatsapp-file',
  kind: 'whatsapp',
  title: 'Send WhatsApp file',
  expensive: true,
  description:
    'Send one video, audio file or document (at most 5 MB) from the connected WhatsApp account, with an '
    + 'optional caption. Use send-whatsapp-image for photos. Pass the file as `fileUrl` (a public link this '
    + 'server downloads) or as `fileBase64`, exactly one. `fileName` is shown to the recipient. Recipient rules '
    + 'are those of send-text-message. The account must be in the `open` state. Messages cannot be unsent once '
    + 'delivered. When the account owner set a disclaimer, it is appended to the caption and named in `disclaimerAppended`.',
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  inputSchema: {
    number: z.string().min(1).describe(
      'Recipient: a chat\'s full jid exactly as list-chats or read-messages return it, or, for someone with no '
      + 'existing chat, a phone number in international format, digits only. Never the digits of an @lid jid.',
    ),
    mediaType: z.enum(['video', 'audio', 'document']),
    fileUrl: z.string().url().max(2048).optional().describe('Public http(s) URL of the file, downloaded by this server'),
    fileBase64: z.string().min(1).max(Math.ceil(MAX_SEND_IMAGE_BYTES / 3) * 4 + 1024).optional()
      .describe('Instead of fileUrl: the file base64-encoded. Requests are capped at 2 MB, so this suits files up to about 1.5 MB.'),
    fileName: z.string().min(1).max(200).describe('File name with extension, e.g. invite.pdf'),
    mimeType: z.string().regex(MIME_TYPE).max(100).describe('e.g. application/pdf, video/mp4, audio/mpeg'),
    caption: z.string().max(4096).optional(),
  },
  handler: async ({ number, mediaType, fileUrl, fileBase64, fileName, mimeType, caption }) => {
    const { instance, scope, sendDisclaimer } = useMcpAuth()
    // Recipient checks before the download: a refused recipient costs no fetch.
    await assertNotBareLid(instance, number)
    await assertNumberAllowed(instance, scope, number)
    const bytes = await loadSendBytes({ url: fileUrl, base64: fileBase64 })
    const text = captionWithDisclaimer(caption, sendDisclaimer)
    const result = await sendWhatsApp('/message/sendMedia', number, {
      number, mediatype: mediaType, mimetype: mimeType, fileName, media: bytes.toString('base64'), ...(text && { caption: text }),
    })
    return sendDisclaimer ? { ...result, disclaimerAppended: sendDisclaimer } : result
  },
})
