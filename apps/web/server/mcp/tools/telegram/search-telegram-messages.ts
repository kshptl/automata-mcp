import { z } from 'zod'

/**
 * Search tool. A named chat is asserted and refused loudly; an unnamed search is
 * narrowed to the token's chats in the SQL.
 */
export default defineKindTool({
  name: 'search-telegram-messages',
  kind: 'telegram',
  // A read of the account's newest messages, then its search index: the
  // per-connection budget in mcp-rate-limit.ts.
  expensive: true,
  title: 'Search Telegram messages',
  description:
    'Find synced Telegram messages containing given words, newest first, across every '
    + 'chat unless `chatId` narrows it to one. Matching is case-insensitive and every word '
    + 'must appear in the same message. A word matches whole words, or the start of a word '
    + 'when it has 4 or more letters ("invoic" finds "invoices"), never the middle of one '
    + '("voice" does not find "invoice"). Chinese, Japanese, Korean and Thai match anywhere '
    + 'in the text but need at least 2 characters in a row; a single such character on its '
    + 'own is refused. Matches message text and media captions only, '
    + 'against the current wording of edited messages; deleted messages are not '
    + 'searchable. Only synced history is searched, so finding nothing is not proof a '
    + 'message does not exist — list-telegram-chats shows which chats have incomplete '
    + 'history. A match you sent is marked `fromMe` and carries no `author`. When '
    + '`truncated` is true there were more matches than returned: narrow the search '
    + 'rather than reporting these as all of them. Set includeMedia to return images, files and '
    + 'structured Telegram media alongside the matches. While nextImageOffset is present, repeat '
    + 'the same search with window.until and imageOffset set to nextImageOffset to retrieve the remaining media.',
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  inputSchema: {
    query: z.string().min(2).max(MAX_SEARCH_QUERY_LENGTH).describe(
      'Words to look for. All of them must appear in the message; a word of 4+ letters also '
      + `matches longer words it starts. At most ${MAX_SEARCH_TERMS} words `
      + `of at most ${MAX_SEARCH_TERM_LENGTH} characters each.`,
    ),
    chatId: z.string().regex(/^-?\d{1,20}$/, 'a chat id written as a string of digits').optional()
      .describe('Restrict to one chat, using a `chatId` from list-telegram-chats. Omit to search every chat.'),
    since: z.string().optional().describe('Only messages at or after this date, e.g. 2024-03-01 or 2024-03-01T12:00:00Z'),
    until: z.string().optional().describe('Only messages at or before this date'),
    fromMe: z.boolean().optional().describe('true for only messages you sent, false for only messages you received'),
    limit: z.number().int().min(1).max(100).default(20).describe('How many matches to return'),
    includeImages: z.boolean().default(false).describe('Return images alongside the matching messages.'),
    includeMedia: z.boolean().default(false).describe('Return media details and inline attachments alongside the matching messages.'),
    imageOffset: z.number().int().min(0).max(100).default(0).describe('Pass nextImageOffset from a response to fetch the remaining media for that same search.'),
  },
  handler: async ({ query, chatId, since, until, fromMe, limit, includeImages, includeMedia, imageOffset }) => {
    const { instance, scope } = useMcpAuth()
    const fetchMedia = includeImages || includeMedia

    const terms = splitSearchTerms(query, 'query')
    if (!terms.length) {
      throw createError({ statusCode: 400, message: '`query` needs at least one word to search for.' })
    }

    if (chatId) assertChatAllowed(scope, chatId)

    const mediaUntil = fetchMedia ? parseDateBound(until, 'until')?.toISOString() ?? new Date().toISOString() : undefined
    const { hits, truncated } = await searchTelegramMessages(instance, {
      terms,
      chatId,
      allowedChatIds: chatId ? undefined : scopedTelegramChatIds(scope),
      since,
      until: mediaUntil ?? until,
      fromMe,
      limit,
    })

    const result = { query, matches: hits, count: hits.length, truncated }
    return fetchMedia
      ? withTelegramMedia({ ...result, window: { since, until: mediaUntil } }, hits, imageOffset, !includeMedia)
      : result
  },
})
