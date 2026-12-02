import { z } from 'zod'

export default defineKindTool({
  name: 'read-imessage-messages',
  kind: 'imessage',
  title: 'Read recent iMessages',
  description: 'Read recent text from one allowed chat. This reads a bounded window on the Mac, newest first. The window may also contain carrier messages, which are excluded from the results.',
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  inputSchema: {
    chatId: z.string().regex(/^[0-9a-f]{64}$/).describe('Chat ID from list-imessage-chats'),
    limit: z.number().int().min(1).max(50).default(20).describe('Maximum recent rows to examine'),
  },
  handler: async ({ chatId, limit }) => {
    const { instance, scope } = useMcpAuth()
    const { chatName, windowSize, messages } = await readIMessageWindow(instance, scope, chatId, limit)
    return { chatId, chatName, windowSize, requestedWindow: limit, messages: messages.map(publicIMessageText) }
  },
})
