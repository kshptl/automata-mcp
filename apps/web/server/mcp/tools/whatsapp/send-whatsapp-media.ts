import { z } from 'zod'

export default defineKindTool({
  name: 'send-whatsapp-media',
  kind: 'whatsapp',
  title: 'Send WhatsApp photo or file',
  description: 'Send an image, video, audio file or document, with an optional caption, from the connected account. '
    + 'Give the file as a public https URL (preferred) or as base64 data under about 1.4 MB. '
    + 'fileName is required with base64 and sets the file type. Recipients follow the same rules as send-text-message. '
    + 'The account must be in the open state. Messages cannot be unsent once delivered.',
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  inputSchema: {
    number: z.string().min(1).describe('A chat jid exactly as list-chats returns it, or for someone with no chat yet a phone number with country code, digits only. Never the digits of an @lid jid.'),
    mediaType: z.enum(['image', 'video', 'audio', 'document']),
    url: z.string().url().optional().describe('Public http(s) URL of the file'),
    base64: z.string().min(1).optional().describe('File contents in base64, when there is no URL'),
    fileName: z.string().min(1).max(200).optional().describe('File name with extension, e.g. invite.pdf'),
    caption: z.string().max(4000).optional(),
  },
  handler: async ({ number, mediaType, url, base64, fileName, caption }) => {
    if (Boolean(url) === Boolean(base64)) throw createError({ statusCode: 400, message: 'Pass exactly one of url or base64.' })
    if (base64 && !fileName) throw createError({ statusCode: 400, message: 'fileName is required with base64.' })
    // Evolution downloads the URL itself, so keep it off private networks.
    if (url) await assertPublicUrl(url, 'Media URL')
    const { sendDisclaimer } = useMcpAuth()
    const text = caption || sendDisclaimer ? withSendDisclaimer(caption ?? '', sendDisclaimer).trim() : undefined
    const result = await sendWhatsApp('/message/sendMedia', number, {
      number, mediatype: mediaType, media: url ?? base64, ...(fileName && { fileName }), ...(text && { caption: text }),
    })
    return { ...result, ...(sendDisclaimer && { disclaimerAppended: sendDisclaimer }) }
  },
})
