<script setup lang="ts">
const props = defineProps<{ id: string, canManage: boolean }>()
const url = computed(() => `/api/instances/${props.id}`)
const { data, refresh } = await useFetch<{
  instance: PublicInstanceRow
  state: ConnectionState
  error?: string
}>(url, { lazy: true })
const { data: catalog, error: catalogError } = await useFetch<{ chats: ScopedChat[] }>(
  () => `${url.value}/chats`,
  { lazy: true },
)
</script>

<template>
  <div class="space-y-8">
    <InstanceHeader
      :id="id"
      :label="data?.instance.label"
      :can-manage="canManage"
      :state="data?.state ?? 'unknown'"
      kind="imessage"
      @renamed="refresh()"
    >
      <p class="text-sm text-muted-foreground">Messages on Mac</p>
    </InstanceHeader>

    <section class="space-y-3">
      <div class="flex items-center justify-between gap-3">
        <h2 class="font-heading text-lg font-semibold">Approved conversations</h2>
        <Button variant="outline" size="sm" @click="refresh()">Check Mac status</Button>
      </div>
      <p v-if="data?.error" class="text-sm text-destructive">{{ data.error }}</p>
      <p v-if="catalogError" class="text-sm text-muted-foreground">The configured chat list is unavailable.</p>
      <ul v-else-if="catalog?.chats.length" class="divide-y rounded-md border">
        <li v-for="chat in catalog.chats" :key="chat.jid" class="px-3 py-2 text-sm">{{ chat.name }}</li>
      </ul>
      <p v-else-if="catalog" class="text-sm text-muted-foreground">The operator has approved zero conversations for this source.</p>
    </section>

    <McpTokens :instance-id="id" kind="imessage" :connected="data?.state === 'open'" :can-manage="canManage" />

    <DeleteConnectionDialog v-if="canManage" :id="id" :label="data?.instance.label" kind="imessage" />
  </div>
</template>
