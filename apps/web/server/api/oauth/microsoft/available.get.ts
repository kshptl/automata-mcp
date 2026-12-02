/** Whether this deployment can offer "Sign in with Microsoft" for mailboxes. Config only. */
export default defineEventHandler(async (event) => {
  await requireSessionUser(event)
  return { available: microsoftSignInAvailable() }
})
