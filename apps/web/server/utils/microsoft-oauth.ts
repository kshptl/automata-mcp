import { createHash, randomBytes } from 'node:crypto'
import type { H3Event } from 'h3'
import type { AppInstance } from './app-db'

/**
 * Sign in with Microsoft, for Outlook.com and Microsoft 365 mailboxes.
 *
 * Microsoft no longer accepts a password over IMAP; it wants SASL XOAUTH2 with
 * an access token for `https://outlook.office.com/IMAP.AccessAsUser.All`. This
 * file is the only place that talks to Microsoft's identity platform:
 *
 * - **Authorization code + PKCE.** `startMicrosoftSignIn` builds the authorize
 *   URL and remembers the state, verifier and the user who started it in a
 *   short-lived, httpOnly cookie bound to that user. The callback accepts the
 *   code only when the state matches the cookie *and* the cookie belongs to
 *   the signed-in user — a code arriving in another person's browser, or a
 *   replayed callback, is refused.
 * - **Tokens are secrets like `imap_password`.** The refresh token and the
 *   cached access token sit in clear on the instance row and never leave the
 *   server (`toPublicInstance` does not read them).
 * - **Microsoft is this deployment's choice of host, not the user's,** so
 *   these requests do not go through `net-guard`. The tenant is operator
 *   config and is validated to a safe path segment.
 * - **Refresh is shared.** Every caller that needs a token goes through
 *   `microsoftAccessToken`, which single-flights per connection and writes the
 *   rotated refresh token back, since Microsoft may rotate it on every use.
 */

const SCOPES = ['https://outlook.office.com/IMAP.AccessAsUser.All', 'offline_access', 'openid', 'email', 'profile']
/** Renew this long before Microsoft says the token expires. */
const REFRESH_MARGIN_MS = 5 * 60_000
const REQUEST_TIMEOUT_MS = 20_000
const STATE_COOKIE = 'automata_ms_oauth'
const STATE_TTL_S = 10 * 60

export const MICROSOFT_IMAP_HOST = 'outlook.office365.com'
export const MICROSOFT_IMAP_PORT = 993

interface MicrosoftConfig {
  clientId: string
  clientSecret: string
  tenant: string
  redirectUri: string
}

/** The operator's app registration, or undefined when this deployment has none. */
export function microsoftConfig(): MicrosoftConfig | undefined {
  const config = useRuntimeConfig()
  const clientId = String(config.microsoftClientId ?? '').trim()
  const appUrl = String(config.public.appUrl ?? '').replace(/\/+$/, '')
  if (!clientId || !appUrl) return undefined
  const tenant = String(config.microsoftTenant ?? '').trim() || 'common'
  if (!/^[\w.-]+$/.test(tenant)) {
    console.error('[microsoft-oauth] NUXT_MICROSOFT_TENANT is not a valid tenant; sign-in disabled')
    return undefined
  }
  return {
    clientId,
    clientSecret: String(config.microsoftClientSecret ?? ''),
    tenant,
    redirectUri: `${appUrl}/api/oauth/microsoft/callback`,
  }
}

export function microsoftSignInAvailable(): boolean {
  return microsoftConfig() !== undefined
}

function requireConfig(): MicrosoftConfig {
  const config = microsoftConfig()
  if (config) return config
  throw createError({
    statusCode: 501,
    message: 'Sign in with Microsoft is not configured on this deployment (NUXT_MICROSOFT_CLIENT_ID).',
  })
}

function tokenEndpoint(config: MicrosoftConfig) {
  return `https://login.microsoftonline.com/${config.tenant}/oauth2/v2.0/token`
}

// ── starting a sign-in ─────────────────────────────────────────────────────

/** What the sign-in is for: a new connection, or new credentials for one. */
export type MicrosoftSignInPurpose =
  | { mode: 'create', label?: string }
  | { mode: 'update', instanceId: string }

interface PendingSignIn {
  state: string
  verifier: string
  userId: string
  orgId: string
  purpose: MicrosoftSignInPurpose
  /** Unix seconds. */
  exp: number
}

function base64url(buf: Buffer) {
  return buf.toString('base64url')
}

/**
 * Remember the pending sign-in and answer the URL to send the browser to.
 * The cookie is signed by nothing because it is only ever compared with
 * itself: the state in the URL must equal the state in the cookie, and the
 * cookie's user must equal the session's. Forging one gains a sign-in into
 * your own account, nothing more.
 */
export function startMicrosoftSignIn(
  event: H3Event,
  actor: { userId: string, orgId: string },
  purpose: MicrosoftSignInPurpose,
): string {
  const config = requireConfig()
  const state = base64url(randomBytes(24))
  const verifier = base64url(randomBytes(48))
  const challenge = base64url(createHash('sha256').update(verifier).digest())

  const pending: PendingSignIn = {
    state,
    verifier,
    userId: actor.userId,
    orgId: actor.orgId,
    purpose,
    exp: Math.floor(Date.now() / 1000) + STATE_TTL_S,
  }
  setCookie(event, STATE_COOKIE, base64url(Buffer.from(JSON.stringify(pending))), {
    ...authCookieOptions('/api/oauth/microsoft'),
    maxAge: STATE_TTL_S,
  })

  const url = new URL(`https://login.microsoftonline.com/${config.tenant}/oauth2/v2.0/authorize`)
  url.search = new URLSearchParams({
    client_id: config.clientId,
    response_type: 'code',
    redirect_uri: config.redirectUri,
    response_mode: 'query',
    scope: SCOPES.join(' '),
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    prompt: 'select_account',
  }).toString()
  return url.toString()
}

/**
 * Take the pending sign-in back out of its cookie, once. Answers undefined
 * for a missing, expired or mismatched one; the cookie is cleared regardless.
 */
export function takePendingSignIn(event: H3Event, state: string, userId: string): PendingSignIn | undefined {
  const raw = getCookie(event, STATE_COOKIE)
  deleteCookie(event, STATE_COOKIE, authCookieOptions('/api/oauth/microsoft'))
  if (!raw || !state) return undefined
  let pending: PendingSignIn
  try {
    pending = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'))
  }
  catch {
    return undefined
  }
  if (pending.state !== state) return undefined
  if (pending.userId !== userId) return undefined
  if (!pending.exp || pending.exp < Date.now() / 1000) return undefined
  return pending
}

// ── tokens ─────────────────────────────────────────────────────────────────

export interface MicrosoftTokens {
  accessToken: string
  refreshToken: string
  expiresAt: Date
  /** The mailbox address, from the ID token. */
  email: string
}

interface TokenResponse {
  access_token?: string
  refresh_token?: string
  expires_in?: number
  id_token?: string
  error?: string
  error_description?: string
}

async function tokenRequest(params: Record<string, string>): Promise<TokenResponse> {
  const config = requireConfig()
  const body = new URLSearchParams({
    client_id: config.clientId,
    ...(config.clientSecret && { client_secret: config.clientSecret }),
    scope: SCOPES.join(' '),
    ...params,
  })
  let response: Response
  try {
    response = await fetch(tokenEndpoint(config), {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
  }
  catch (cause) {
    console.error('[microsoft-oauth] token endpoint unreachable', cause)
    throw createError({ statusCode: 503, message: 'Could not reach Microsoft to sign in. Try again.' })
  }
  const json = await response.json().catch(() => ({})) as TokenResponse
  if (!response.ok || !json.access_token) {
    // error_description can carry a correlation id, never a secret; still kept to the log.
    console.error(`[microsoft-oauth] token request refused (${response.status} ${json.error ?? ''})`, json.error_description)
    const err = createError({
      statusCode: json.error === 'invalid_grant' ? 401 : 502,
      message: json.error === 'invalid_grant'
        ? 'Microsoft no longer accepts this sign-in. Sign in with Microsoft again on the connection\'s page.'
        : `Microsoft refused the sign-in (${json.error ?? response.status}).`,
      data: { code: json.error === 'invalid_grant' ? 'auth' : 'oauth' },
    })
    throw err
  }
  return json
}

/** The `email` (or `preferred_username`) claim of an ID token we just received over TLS from Microsoft. */
function emailFromIdToken(idToken: string | undefined): string | undefined {
  if (!idToken) return undefined
  const [, payload] = idToken.split('.')
  if (!payload) return undefined
  try {
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Record<string, unknown>
    const value = [claims.email, claims.preferred_username, claims.upn].find(v => typeof v === 'string' && v.includes('@'))
    return typeof value === 'string' ? value.trim() : undefined
  }
  catch {
    return undefined
  }
}

export async function exchangeMicrosoftCode(code: string, verifier: string): Promise<MicrosoftTokens> {
  const config = requireConfig()
  const json = await tokenRequest({
    grant_type: 'authorization_code',
    code,
    redirect_uri: config.redirectUri,
    code_verifier: verifier,
  })
  const email = emailFromIdToken(json.id_token)
  if (!email) {
    throw createError({ statusCode: 422, message: 'Microsoft did not say which mailbox signed in.' })
  }
  if (!json.refresh_token) {
    throw createError({ statusCode: 502, message: 'Microsoft did not grant offline access, so the mailbox could not be synced.' })
  }
  return {
    accessToken: json.access_token!,
    refreshToken: json.refresh_token,
    expiresAt: new Date(Date.now() + (json.expires_in ?? 3600) * 1000),
    email,
  }
}

const refreshing = new Map<string, Promise<string>>()

/**
 * A usable access token for this connection, refreshing it when it is close
 * to expiry. Reads the row fresh, so a token another replica refreshed is
 * picked up rather than refreshed again with a refresh token Microsoft has
 * since rotated away.
 */
export async function microsoftAccessToken(instance: Pick<AppInstance, 'id'>): Promise<string> {
  const inFlight = refreshing.get(instance.id)
  if (inFlight) return await inFlight

  const sql = await appDb()
  const [row] = await sql<Array<Pick<AppInstance, 'imap_oauth_access_token' | 'imap_oauth_refresh_token' | 'imap_oauth_expires_at'>>>`
    SELECT imap_oauth_access_token, imap_oauth_refresh_token, imap_oauth_expires_at
    FROM app.instances WHERE id = ${instance.id} AND imap_auth = 'microsoft'`
  if (!row?.imap_oauth_refresh_token) {
    throw Object.assign(new Error('No Microsoft sign-in is stored for this connection.'), { authenticationFailed: true })
  }
  const expiresAt = row.imap_oauth_expires_at ? Date.parse(row.imap_oauth_expires_at) : 0
  if (row.imap_oauth_access_token && expiresAt - REFRESH_MARGIN_MS > Date.now()) {
    return row.imap_oauth_access_token
  }

  const run = (async () => {
    let json: TokenResponse
    try {
      json = await tokenRequest({ grant_type: 'refresh_token', refresh_token: row.imap_oauth_refresh_token! })
    }
    catch (cause) {
      // A revoked or expired grant reads to the sync as a refused login, which
      // stops it until someone signs in again — the same as a wrong password.
      if ((cause as { data?: { code?: string } })?.data?.code === 'auth') {
        throw Object.assign(new Error('Microsoft refused the stored sign-in'), { authenticationFailed: true })
      }
      // Coded rather than an H3 error: the sync reads any `statusCode` as the
      // host guard refusing the mail server, which this is not.
      throw Object.assign(new Error('Could not renew the Microsoft sign-in'), { code: 'oauth', cause })
    }
    const next = new Date(Date.now() + (json.expires_in ?? 3600) * 1000)
    await sql`
      UPDATE app.instances
      SET imap_oauth_access_token = ${json.access_token!},
          imap_oauth_refresh_token = ${json.refresh_token || row.imap_oauth_refresh_token!},
          imap_oauth_expires_at = ${next}
      WHERE id = ${instance.id}`
    return json.access_token!
  })()
  refreshing.set(instance.id, run)
  try {
    return await run
  }
  finally {
    refreshing.delete(instance.id)
  }
}
