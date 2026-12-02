import { z } from 'zod'

export default defineKindTool({
  name: 'get-whatsapp-message-content',
  kind: 'whatsapp',
  expensive: true,
  title: 'Get WhatsApp message content',
  description: 'Get media and details for a synced WhatsApp message. Use its messageJid (or chat jid) and string id. '
    + 'Files up to 24 MiB can be retrieved in chunks. If the file has nextOffset, pass it as offset to get the next chunk.',
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  inputSchema: {
    jid: z.string().min(1).max(200).describe('The original messageJid from read or search'),
    messageId: z.string().min(1).max(200).describe('String id from read or search'),
    offset: z.number().int().nonnegative().default(0).describe('Byte offset from the last response’s nextOffset'),
  },
  handler: ({ jid, messageId, offset }) => whatsappMessageContent({ jid, id: messageId }, offset),
})
