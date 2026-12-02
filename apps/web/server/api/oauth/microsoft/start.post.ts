import { z } from 'zod'

const body = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('create'), label: z.string().max(100).optional() }),
  z.object({ mode: z.literal('update'), instanceId: z.string().min(1).max(100) }),
])

/**
 * Begin "Sign in with Microsoft" for a mailbox connection. Answers the URL the
 * browser should go to; the pending sign-in rides in a short-lived cookie
 * bound to this user (`startMicrosoftSignIn`).
 *
 * Authorized here exactly as the matching password route is: create is
 * admin-only and within the connection limit, update needs a manager of that
 * IMAP connection. The callback checks both again, since time passes between.
 */
export default defineEventHandler(async (event) => {
  const input = await parseBody(event, body)

  let actor
  if (input.mode === 'create') {
    actor = await requireOrgAdmin(event)
    await assertCanAdd(await appDb(), actor.org.id, 'connection')
  }
  else {
    const found = await requireManagedInstanceOfKind(event, input.instanceId, 'imap')
    actor = found.actor
  }

  const url = startMicrosoftSignIn(event, { userId: actor.user.id, orgId: actor.org.id }, input)
  return { url }
})
