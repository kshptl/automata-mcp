import { z } from 'zod'

const MAX_PICTURE = 2 * 1024 * 1024

export default defineKindTool({
  name: 'get-whatsapp-profile-picture',
  kind: 'whatsapp',
  title: 'Get WhatsApp profile picture',
  description: 'Return the current profile picture of a person or group as viewable image content. '
    + 'Takes a chat jid from list-chats. A person\'s privacy settings can hide it, which is reported as found: false. '
    + 'The account must be in the open state.',
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  inputSchema: {
    jid: z.string().regex(/^[^@\s]+@(lid|s\.whatsapp\.net|g\.us)$/).describe('Chat jid exactly as list-chats returns it'),
  },
  handler: async ({ jid }) => {
    const { instance, scope } = useMcpAuth()
    assertChatAllowed(scope, jid)
    const { profilePictureUrl } = await useEvolutionClient()<{ profilePictureUrl?: string | null }>(
      `/chat/fetchProfilePictureUrl/${encodeURIComponent(instance.name)}`, { method: 'POST', body: { number: jid } })
    if (!profilePictureUrl) return { jid, found: false }
    // Only WhatsApp's own CDN: the URL comes from the network, not from us.
    const url = new URL(profilePictureUrl)
    if (url.protocol !== 'https:' || !url.hostname.endsWith('.whatsapp.net')) {
      throw createError({ statusCode: 502, message: 'WhatsApp returned an unexpected picture address.' })
    }
    const response = await $fetch.raw<ArrayBuffer>(url.href, { responseType: 'arrayBuffer', timeout: 15_000, redirect: 'error' })
    const data = Buffer.from(response._data ?? new ArrayBuffer(0))
    if (!data.length || data.length > MAX_PICTURE) throw createError({ statusCode: 502, message: 'The profile picture could not be downloaded.' })
    const mimeType = response.headers.get('content-type')?.split(';')[0] || 'image/jpeg'
    return { content: [
      { type: 'image' as const, data: data.toString('base64'), mimeType },
      { type: 'text' as const, text: JSON.stringify({ jid, found: true, mimeType, size: data.length }) },
    ] }
  },
})
