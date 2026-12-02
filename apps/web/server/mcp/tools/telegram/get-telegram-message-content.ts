import { z } from 'zod'

export default defineKindTool({
  name: 'get-telegram-message-content',
  kind: 'telegram',
  expensive: true,
  title: 'Get Telegram message content',
  description: 'Read the full content of one synced Telegram message. Returns structured media such as '
    + 'poll questions, options and visible results, locations and contacts. Photos and files appear as '
    + 'MCP images or embedded resources. Call with an attachmentIndex to download a particular file. '
    + 'For a large file, repeat with the attachment’s nextOffset as offset and its fileId until complete.',
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  inputSchema: {
    chatId: z.string().regex(/^-?[1-9]\d{0,18}$/).describe('The Telegram chat ID as a string'),
    messageId: z.number().int().positive().max(2_147_483_647).describe('The message’s numeric ID'),
    attachmentIndex: z.number().int().nonnegative().optional().describe('The attachment index returned by this tool or history'),
    offset: z.number().int().nonnegative().optional().describe('Byte offset from the previous nextOffset'),
    fileId: z.string().min(1).max(100).optional().describe('File ID from the previous response, used to detect attachment changes'),
  },
  handler: async ({ chatId, messageId, attachmentIndex, offset, fileId }) => {
    const { scope } = useMcpAuth()
    assertChatAllowed(scope, chatId)
    if (attachmentIndex === undefined && (offset !== undefined || fileId !== undefined)) {
      throw createError({ statusCode: 400, message: 'Pass attachmentIndex when specifying an offset or file ID.' })
    }
    try {
      const value = await useTelegramBridge().messageContent(chatId, messageId, { attachmentIndex, offset, fileId, inline: true })
      return telegramMessageContentResult({ chatId, messageId }, value)
    }
    catch (error) {
      relayBridgeError(error, 'read Telegram message content')
    }
  },
})
