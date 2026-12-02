import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { promisify } from 'node:util'
import { z } from 'zod'
import type { AppInstance } from './app-db'
import type { McpScope } from './mcp-scope'
import type { Actor } from './org'

const exec = promisify(execFile)
const configSchema = z.strictObject({
  orgId: z.string().min(1),
  sourceId: z.uuid(),
  sshTarget: z.string().regex(/^[\w][\w.-]*@[a-zA-Z0-9][a-zA-Z0-9.-]*$/),
  sshHostKeyAlias: z.string().regex(/^[a-zA-Z0-9][\w.-]*$/),
  sshIdentityFile: z.string().startsWith('/'),
  chats: z.array(z.strictObject({
    name: z.string().trim().min(1).max(100),
    id: z.number().int().positive(),
    guid: z.string().regex(/^(?:iMessage|any);[-+];[^\r\n]+$/).max(512),
  })).max(500),
}).refine(({ chats }) =>
  new Set(chats.map(chat => chat.id)).size === chats.length
  && new Set(chats.map(chat => chat.guid)).size === chats.length,
)

type ImsgConfig = z.infer<typeof configSchema>
type Address = Pick<AppInstance, 'org' | 'imessage_source_id'>
const chatSchema = z.object({ id: z.number(), guid: z.string(), service: z.string() })
const messageSchema = z.object({
  id: z.number().int().positive(),
  guid: z.string(),
  chat_id: z.number().int().positive(),
  chat_guid: z.string(),
  created_at: z.string(),
  is_from_me: z.boolean(),
  text: z.string().nullish(),
})
const historySchema = z.object({ messages: z.array(messageSchema) })
const readySchema = z.object({ version: z.string(), database: z.object({ ready: z.boolean() }) })
const hex = (value: string) => Buffer.from(value, 'utf8').toString('hex').toUpperCase()

async function loadIMessageConfig(orgId: string): Promise<ImsgConfig | undefined> {
  const path = useRuntimeConfig().imessageConfigPath
  if (!path || hostedMode()) return undefined
  let config
  try {
    config = configSchema.parse(JSON.parse(await readFile(path, 'utf8')))
  }
  catch {
    throw createError({ statusCode: 503, message: 'The iMessage bridge configuration is unavailable.' })
  }
  return config.orgId === orgId ? config : undefined
}

export async function iMessageAvailable(orgId: string): Promise<boolean> {
  return Boolean(await loadIMessageConfig(orgId).catch(() => undefined))
}

async function configForIMessage({ org, imessage_source_id }: Address) {
  const config = await loadIMessageConfig(org)
  if (!config || config.sourceId !== imessage_source_id) {
    throw createError({ statusCode: 503, message: 'The configured iMessage source is unavailable for this connection.' })
  }
  return config
}

async function runOnMac(config: ImsgConfig, command: string, input: string) {
  const operation = exec('/usr/bin/ssh', [
    '-F', '/dev/null', '-T', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes',
    '-o', 'IdentitiesOnly=yes', '-o', 'ForwardAgent=no', '-o', 'ConnectTimeout=6',
    '-o', `HostKeyAlias=${config.sshHostKeyAlias}`, '-i', config.sshIdentityFile,
    '--', config.sshTarget, command,
  ], { timeout: 12_000, maxBuffer: 4 * 1024 * 1024 })
  operation.child.stdin?.on('error', () => {})
  operation.child.stdin?.end(input)
  try {
    return (await operation).stdout
  }
  catch {
    throw createError({ statusCode: 503, message: 'Could not reach the Mac iMessage bridge.' })
  }
}

async function requestIMessage<T>(
  config: ImsgConfig,
  method: 'status' | 'chats.get' | 'messages.history',
  schema: z.ZodType<T>,
  params: Record<string, unknown> = {},
): Promise<T> {
  const input = JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) + '\n'
  const stdout = await runOnMac(config, '/opt/homebrew/bin/imsg rpc', input)
  try {
    const reply = JSON.parse(stdout)
    if (reply.jsonrpc === '2.0' && reply.id === 1 && !reply.error) return schema.parse(reply.result)
  }
  catch {
    // Upstream errors can contain account details. Report only a fixed message.
  }
  throw createError({ statusCode: 503, message: 'The Mac could not complete the iMessage read.' })
}

export async function provisionIMessageInstance(actor: Actor, label?: string): Promise<AppInstance> {
  const config = await loadIMessageConfig(actor.org.id)
  if (!config) throw createError({ statusCode: 404, message: 'iMessage is unavailable for this organization.' })
  const status = await requestIMessage(config, 'status', readySchema)
  if (!status.database.ready) {
    throw createError({ statusCode: 503, message: 'The Mac cannot read its Messages database.' })
  }
  try {
    return await insertRow<AppInstance>('instances', {
      org: actor.org.id, created_by: actor.user.id, kind: 'imessage',
      name: generateInstanceName(), label: label?.trim() || 'iMessage', imessage_source_id: config.sourceId,
    })
  }
  catch (error) {
    if (isUniqueViolation(error) && (error as { constraint_name?: string }).constraint_name === 'instances_imessage_source_key') {
      throw createError({ statusCode: 409, message: 'This iMessage source is already connected.' })
    }
    throw error
  }
}

export async function getIMessageHealth(instance: AppInstance): Promise<{
  state: 'open' | 'close'
  version?: string
  error?: string
}> {
  try {
    const status = await requestIMessage(await configForIMessage(instance), 'status', readySchema)
    if (status.database.ready) return { state: 'open', version: status.version }
    return { state: 'close', error: 'The Mac cannot read its Messages database.' }
  }
  catch {
    return { state: 'close', error: 'The iMessage source is unavailable.' }
  }
}

function iMessageChatId(sourceId: string, guid: string) {
  return createHash('sha256').update(sourceId).update('\0').update(guid).digest('hex')
}

function chatCatalogue(config: ImsgConfig) {
  return config.chats.map(chat => ({
    jid: iMessageChatId(config.sourceId, chat.guid),
    name: chat.name,
    isGroup: chat.guid.split(';')[1] === '+',
  }))
}

export async function listIMessageChats(instance: AppInstance, scope: McpScope) {
  return filterChatsToScope(scope, chatCatalogue(await configForIMessage(instance)))
}

export async function listIMessageChatsForPicker(
  instance: AppInstance,
  { take, skip, q }: { take: number, skip: number, q?: string },
) {
  const needle = q?.trim().toLowerCase()
  const chats = chatCatalogue(await configForIMessage(instance))
    .filter(chat => !needle || chat.name.toLowerCase().includes(needle))
  return { chats: chats.slice(skip, skip + take), hasMore: chats.length > skip + take }
}

export async function readIMessageWindow(instance: AppInstance, scope: McpScope, chatId: string, limit: number) {
  assertChatAllowed(scope, chatId)
  const config = await configForIMessage(instance)
  const allowed = config.chats.find(chat => iMessageChatId(config.sourceId, chat.guid) === chatId)
  if (!allowed) throw createError({ statusCode: 404, message: 'This chat is unavailable in the configured iMessage source.' })

  const chat = await requestIMessage(config, 'chats.get', chatSchema, { chat_id: allowed.id })
  if (chat.id !== allowed.id || chat.guid !== allowed.guid || chat.service !== 'iMessage') {
    throw createError({ statusCode: 503, message: 'The Mac chat identity changed. Verify the configured chat on the Mac.' })
  }
  const { messages } = await requestIMessage(config, 'messages.history', historySchema, {
    chat_id: allowed.id, limit, attachments: false,
  })
  if (messages.length > limit || messages.some(message =>
    message.chat_id !== allowed.id || message.chat_guid !== allowed.guid,
  )) {
    throw createError({ statusCode: 503, message: 'The Mac did not return the requested iMessage chat.' })
  }
  if (!messages.length) return { chatName: allowed.name, windowSize: 0, messages: [] }

  // An "any" chat can mix Apple and carrier messages. Verify chat membership
  // and exact message identities against the underlying row's service.
  const ids = messages.map(message => message.id).join(',')
  const sql = `
    SELECT m.ROWID, hex(CAST(m.guid AS BLOB))
    FROM message m JOIN chat_message_join j ON j.message_id = m.ROWID
    JOIN chat c ON c.ROWID = j.chat_id
    WHERE c.ROWID = ${allowed.id} AND hex(CAST(c.guid AS BLOB)) = '${hex(allowed.guid)}'
      AND m.ROWID IN (${ids}) AND m.service = 'iMessage';
  `
  const stdout = await runOnMac(
    config, '/usr/bin/sqlite3 -readonly -batch -noheader -separator "|" "$HOME/Library/Messages/chat.db"', sql,
  )
  const appleRows = new Set(stdout.trim().split('\n'))
  return {
    chatName: allowed.name,
    windowSize: messages.length,
    messages: messages
      .filter(message => appleRows.has(`${message.id}|${hex(message.guid)}`))
      .map(message => ({ id: message.guid, timestamp: message.created_at, fromMe: message.is_from_me, text: message.text ?? '' })),
  }
}

export function publicIMessageText<T extends { text: string }>(message: T) {
  const text = message.text.slice(0, 12_000)
  return { ...message, text, ...(text.length < message.text.length && { truncated: true }) }
}
