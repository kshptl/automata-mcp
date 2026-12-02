import { z } from 'zod'

interface Participant { id: string, admin?: string | null, phoneNumber?: string }

export default defineKindTool({
  name: 'get-whatsapp-group-info',
  kind: 'whatsapp',
  expensive: true,
  title: 'Get WhatsApp group info',
  description: 'Get a WhatsApp group\'s live details from WhatsApp: subject, description, owner, creation date, '
    + 'whether only admins can send or edit settings, and every participant with their admin role and name where '
    + 'the account knows it. Participant ids ending in @lid are privacy aliases, not phone numbers. '
    + 'Takes a group jid ending in @g.us. The account must be in the open state.',
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  inputSchema: {
    jid: z.string().regex(/^[\d-]+@g\.us$/).describe('Group jid from list-chats, ending in @g.us'),
  },
  handler: async ({ jid }) => {
    const { instance, scope } = useMcpAuth()
    assertChatAllowed(scope, jid)
    const evolution = useEvolutionClient()
    const [group, contacts] = await Promise.all([
      evolution<Record<string, unknown> & { participants?: Participant[] }>(
        `/group/findGroupInfos/${encodeURIComponent(instance.name)}?groupJid=${encodeURIComponent(jid)}`, { timeout: 30_000 }),
      contactDirectory(instance, evolution).catch(() => undefined),
    ])
    const names = contactsToDirectory(contacts)
    const time = (value: unknown) => typeof value === 'number' ? new Date(value * 1000).toISOString() : undefined
    return {
      jid,
      subject: group.subject,
      description: group.desc,
      owner: group.owner,
      createdAt: time(group.creation),
      subjectChangedAt: time(group.subjectTime),
      onlyAdminsCanSend: group.announce,
      onlyAdminsCanEditSettings: group.restrict,
      isCommunity: group.isCommunity,
      linkedParent: group.linkedParent,
      size: group.size,
      participants: (group.participants ?? []).map(p => ({
        jid: p.id,
        ...(p.phoneNumber && { phoneNumber: p.phoneNumber }),
        ...(names.get(localPartOf(p.id)) && { name: names.get(localPartOf(p.id)) }),
        ...(p.admin && { admin: p.admin }),
      })),
    }
  },
})
