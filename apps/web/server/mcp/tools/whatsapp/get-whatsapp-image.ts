import { z } from 'zod'

export default defineKindTool({
  name: 'get-whatsapp-image',
  kind: 'whatsapp',
  expensive: true,
  title: 'Get WhatsApp image',
  description: 'Fetch the image from a synced WhatsApp message and return it as viewable image content. '
    + 'Use the messageJid (or chat jid) and id from read-messages or search-messages. Works for photos, stickers '
    + 'and image files up to 4 MiB. For videos, documents, link previews and larger images it returns the '
    + 'preview thumbnail WhatsApp stored with the message, marked thumbnail: true.',
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  inputSchema: {
    jid: z.string().min(1).max(200).describe('The messageJid from read-messages or search-messages'),
    messageId: z.string().min(1).max(200).describe('The message id'),
  },
  handler: ({ jid, messageId }) => whatsappImage({ jid, id: messageId }),
})
