/**
 * Where Microsoft sends the browser back. A GET by necessity, so it answers
 * with redirects into the app rather than JSON, carrying an error message in
 * the query when something failed.
 *
 * Accepts the code only when the state matches this browser's pending cookie
 * and that cookie belongs to the signed-in user (`takePendingSignIn`), then
 * re-checks the same authorization the start route did.
 */
export default defineEventHandler(async (event) => {
  const query = getQuery(event)
  const state = typeof query.state === 'string' ? query.state : ''
  const code = typeof query.code === 'string' ? query.code : ''

  const fail = (where: string, message: string) =>
    sendRedirect(event, `${where}${where.includes('?') ? '&' : '?'}oauthError=${encodeURIComponent(message)}`)

  const user = await requireSessionUser(event)
  const pending = takePendingSignIn(event, state, user.id)
  if (!pending) return fail('/instances/new?kind=imap', 'The Microsoft sign-in expired or was started in another browser. Try again.')

  const back = pending.purpose.mode === 'update' ? `/instances/${pending.purpose.instanceId}` : '/instances/new?kind=imap'

  if (typeof query.error === 'string') {
    // The user pressed Cancel, or the tenant refused consent. Description is Microsoft's, for a person.
    const description = typeof query.error_description === 'string' ? query.error_description.split('\n')[0]!.slice(0, 300) : query.error
    console.info(`[microsoft-oauth] sign-in not completed (${query.error})`)
    return fail(back, `Microsoft sign-in was not completed: ${description}`)
  }
  if (!code) return fail(back, 'Microsoft did not return a sign-in code.')

  try {
    if (pending.purpose.mode === 'create') {
      const actor = await requireOrgAdmin(event)
      if (actor.org.id !== pending.orgId) return fail(back, 'Your organization changed during sign-in. Try again.')
      await assertCanAdd(await appDb(), actor.org.id, 'connection')
      const tokens = await exchangeMicrosoftCode(code, pending.verifier)
      const instance = await provisionMicrosoftImapInstance(actor, tokens, pending.purpose.label)
      recordHostedEventQuietly({ type: 'connection.created', org: actor.org.id, userId: actor.user.id, payload: { id: instance.id, kind: 'imap' } })
      return sendRedirect(event, `/instances/${instance.id}`)
    }
    const { instance } = await requireManagedInstanceOfKind(event, pending.purpose.instanceId, 'imap')
    const tokens = await exchangeMicrosoftCode(code, pending.verifier)
    await updateMicrosoftImapCredentials(instance, tokens)
    return sendRedirect(event, `/instances/${instance.id}?oauth=updated`)
  }
  catch (cause) {
    const err = cause as { statusCode?: number, message?: string, statusMessage?: string }
    if (!err?.statusCode || err.statusCode >= 500) console.error('[microsoft-oauth] callback failed', cause)
    return fail(back, err?.message || err?.statusMessage || 'Connecting the mailbox failed.')
  }
})
