import { z } from 'zod'

export default defineKindTool({
  name: 'get-telegram-image',
  kind: 'telegram',
  expensive: true,
  title: 'Get Telegram image',
  description: 'Fetch an image from a synced Telegram message and return it as viewable image content. '
    + 'Use the chatId and message id from read-telegram-messages or search-telegram-messages. '
    + 'Supports photos and JPEG, PNG, GIF and WebP sent as files, up to 5 MiB. '
    + 'For photos, returns the largest available size within the limit. Each photo in an album has its own message id.',
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  inputSchema: {
    chatId: z.string().regex(/^-?[1-9]\d{0,18}$/).describe('The Telegram chat ID as a string'),
    messageId: z.number().int().positive().max(2_147_483_647).describe('The message’s numeric id'),
  },
  handler: async ({ chatId, messageId }) => {
    const { scope } = useMcpAuth()
    assertChatAllowed(scope, chatId)

    try {
      const { data, mimeType, size } = await useTelegramBridge().image(chatId, messageId)
      return {
        content: [
          { type: 'image' as const, data, mimeType },
          { type: 'text' as const, text: JSON.stringify({ chatId, messageId, mimeType, size }) },
        ],
      }
    }
    catch (error) {
      relayBridgeError(error, 'fetch Telegram image')
    }
  },
})
