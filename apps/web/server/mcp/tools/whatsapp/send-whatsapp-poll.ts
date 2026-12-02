import { z } from 'zod'

export default defineKindTool({
  name: 'send-whatsapp-poll',
  kind: 'whatsapp',
  title: 'Send WhatsApp poll',
  description: 'Send a poll to a WhatsApp chat from the connected account. Recipients follow the same rules as '
    + 'send-text-message. Votes are end-to-end encrypted and cannot be read back here. The account must be in the open state.',
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  inputSchema: {
    number: z.string().min(1).describe('A chat jid exactly as list-chats returns it, or for someone with no chat yet a phone number with country code, digits only. Never the digits of an @lid jid.'),
    question: z.string().min(1).max(255),
    options: z.array(z.string().min(1).max(100)).min(2).max(10),
    selectableCount: z.number().int().min(0).max(10).default(1).describe('How many options a voter may pick; 0 means any number'),
  },
  handler: ({ number, question, options, selectableCount }) =>
    sendWhatsApp('/message/sendPoll', number, { number, name: question, values: options, selectableCount }),
})
