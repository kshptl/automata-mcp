import { z } from 'zod'

export default defineKindTool({
  name: 'search-imessage-messages',
  kind: 'imessage',
  title: 'Search recent iMessages',
  description: 'Find literal text in a bounded recent window of one allowed iMessage chat. A miss does not rule out older messages.',
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  expensive: true,
  inputSchema: {
    chatId: z.string().regex(/^[0-9a-f]{64}$/).describe('Chat ID from list-imessage-chats'),
    query: z.string().trim().min(1).max(300),
    limit: z.number().int().min(1).max(100).default(50).describe('Maximum recent rows to search'),
  },
  handler: async ({ chatId, query, limit }) => {
    const { instance, scope } = useMcpAuth()
    const { chatName, windowSize, messages } = await readIMessageWindow(instance, scope, chatId, limit)
    const needle = query.normalize('NFC').toLowerCase()
    return {
      chatId, chatName, windowSize, requestedWindow: limit,
      messages: messages
        .filter(message => message.text.normalize('NFC').toLowerCase().includes(needle))
        .map(publicIMessageText),
    }
  },
})
