import type { StoredWhatsAppMessage } from './evolution-db'

/**
 * Shared by the WhatsApp write tools other than send-text-message: the same
 * LID guard and scope check, the same error relay, the same receipt read-back.
 */
export async function sendWhatsApp(route: string, number: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const { instance, scope } = useMcpAuth()
  await assertNotBareLid(instance, number)
  await assertNumberAllowed(instance, scope, number)
  let result: Record<string, unknown>
  try {
    result = await useEvolutionClient()<Record<string, unknown>>(`${route}/${encodeURIComponent(instance.name)}`, { method: 'POST', body, timeout: 90_000 })
  }
  catch (error) {
    relayEvolutionSendError(error, number, instance.id)
  }
  // A 200 means queued, not delivered; the ack read back later decides (#239).
  watchSendAck(instance, result)
  return result
}

/** Stored messages by id in one chat (both halves of a linked person), scope-checked. */
export async function storedWhatsAppMessages(jid: string, ids: string[]): Promise<StoredWhatsAppMessage[]> {
  const { instance, scope } = useMcpAuth()
  const { jids } = expandChat(scope, await lidLinks(instance), jid)
  const rows = await whatsappMessageRecords(instance, jids.flatMap(chat => ids.map(id => ({ jid: chat, id }))))
  if (!rows.length) throw createError({ statusCode: 404, message: 'No synced WhatsApp message has that id in this chat.' })
  return rows
}
