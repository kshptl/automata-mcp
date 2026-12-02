import { z } from 'zod'

export default defineKindTool({
  name: 'mark-whatsapp-read',
  kind: 'whatsapp',
  title: 'Mark WhatsApp messages read',
  description: 'Mark received WhatsApp messages as read, which sends blue ticks to the sender if the account has read '
    + 'receipts on. Use the messageJid (or chat jid) and ids from read-messages. Only call this when the user asks. '
    + 'The account must be in the open state.',
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  inputSchema: {
    jid: z.string().regex(/^[^@\s]+@(lid|s\.whatsapp\.net|g\.us)$/).describe('The messageJid from read-messages'),
    messageIds: z.array(z.string().min(1).max(200)).min(1).max(100),
  },
  handler: async ({ jid, messageIds }) => {
    const rows = await storedWhatsAppMessages(jid, messageIds)
    const readMessages = rows.filter(row => !row.key.fromMe)
      .map(({ key }) => ({ id: key.id, remoteJid: key.remoteJid, fromMe: false, ...(key.participant && { participant: key.participant }) }))
    if (!readMessages.length) return { marked: 0, note: 'None of these are received messages.' }
    const result = await sendWhatsApp('/chat/markMessageAsRead', readMessages[0]!.remoteJid!, { readMessages })
    return { marked: readMessages.length, notFound: messageIds.length - rows.length, ...result }
  },
})
