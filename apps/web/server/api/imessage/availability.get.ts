export default defineEventHandler(async (event) => {
  const actor = await requireOrgAdmin(event)
  return { available: await iMessageAvailable(actor.org.id) }
})
