import { z } from 'zod'

export default defineKindTool({
  name: 'send-whatsapp-location',
  kind: 'whatsapp',
  title: 'Send WhatsApp location',
  description: 'Send a map pin to a WhatsApp chat from the connected account. Recipients follow the same rules as '
    + 'send-text-message. The account must be in the open state.',
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  inputSchema: {
    number: z.string().min(1).describe('A chat jid exactly as list-chats returns it, or for someone with no chat yet a phone number with country code, digits only. Never the digits of an @lid jid.'),
    latitude: z.number().min(-90).max(90),
    longitude: z.number().min(-180).max(180),
    name: z.string().min(1).max(200).describe('Place name'),
    address: z.string().min(1).max(500),
  },
  handler: ({ number, latitude, longitude, name, address }) =>
    sendWhatsApp('/message/sendLocation', number, { number, latitude, longitude, name, address }),
})
