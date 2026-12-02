export default defineKindTool({
  name: 'get-imessage-status',
  kind: 'imessage',
  title: 'Get iMessage status',
  description: 'Check whether the configured Mac can read its Messages database.',
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  handler: async () => getIMessageHealth(useMcpAuth().instance),
})
