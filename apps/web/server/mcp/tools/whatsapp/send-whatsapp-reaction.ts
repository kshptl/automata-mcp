import { z } from 'zod'

export default defineKindTool({
  name: 'send-whatsapp-reaction',
  kind: 'whatsapp',
  title: 'React to WhatsApp message',
  description: 'React to a synced WhatsApp message with an emoji, as the connected account. Pass an empty string to remove '
    + 'the account\'s reaction. Use the messageJid (or chat jid) and id from read-messages or search-messages. '
    + 'The account must be in the open state.',
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  inputSchema: {
    jid: z.string().regex(/^[^@\s]+@(lid|s\.whatsapp\.net|g\.us)$/).describe('The messageJid from read or search'),
    messageId: z.string().min(1).max(200),
    emoji: z.string().max(16).describe('One emoji, or an empty string to remove the reaction'),
  },
  handler: async ({ jid, messageId, emoji }) => {
    const [row] = await storedWhatsAppMessages(jid, [messageId])
    const { id, remoteJid, fromMe, participant } = row!.key
    return sendWhatsApp('/message/sendReaction', remoteJid!, {
      key: { id, remoteJid, fromMe: Boolean(fromMe), ...(participant && { participant }) }, reaction: emoji,
    })
  },
})
