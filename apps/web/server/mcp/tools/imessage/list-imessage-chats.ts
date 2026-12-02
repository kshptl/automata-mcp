export default defineKindTool({
  name: 'list-imessage-chats',
  kind: 'imessage',
  title: 'List iMessage chats',
  description: 'List configured iMessage chats allowed by this token. Pass a chat’s chatId to the read and search tools.',
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  handler: async () => {
    const { instance, scope } = useMcpAuth()
    const chats = await listIMessageChats(instance, scope)
    return { chats: chats.map(({ jid, name, isGroup }) => ({ chatId: jid, name, isGroup })) }
  },
})
