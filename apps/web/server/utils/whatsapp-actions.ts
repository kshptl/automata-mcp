import type { StoredWhatsAppMessage } from './evolution-db'

/**
 * Shared by the WhatsApp write tools other than send-text-message: the same
 * LID guard and scope check, the same error relay, the same socket evidence.
 */
export async function sendWhatsApp<T = Record<string, unknown>>(route: string, number: string, body: Record<string, unknown>): Promise<T> {
  const { instance, scope } = useMcpAuth()
  await assertNotBareLid(instance, number)
  await assertNumberAllowed(instance, scope, number)
  let result: T
  try {
    result = await useEvolutionClient()<T>(`${route}/${encodeURIComponent(instance.name)}`, { method: 'POST', body })
  }
  catch (error) {
    relayEvolutionSendError(error, number, instance.id)
  }
  noteSocketAlive(instance)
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
