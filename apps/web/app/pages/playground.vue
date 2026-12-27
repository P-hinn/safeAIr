<script setup lang="ts">
import { policyInventorySchema } from '~/utils/policy'

const route = useRoute()
const requestedProvider = computed(() => {
  const provider = route.query.provider
  return provider === 'ollama' || provider === 'openai' || provider === 'anthropic' ? provider : undefined
})
const { data, status, refresh } = useServiceData('/api/orchestrator/v1/policies', policyInventorySchema)
const policies = computed(() => data.value?.policies ?? [])
const policyId = ref('standard')
const compareId = ref('')
const primary = computed(() => policies.value.find(policy => policy.id === policyId.value))
const secondary = computed(() => policies.value.find(policy => policy.id === compareId.value))
const mode = ref<'test' | 'chat'>('test')
const chatOpened = ref(false)
const running = ref(false)

watch([() => route.query.policy, requestedProvider], ([id, provider]) => {
  policyId.value = typeof id === 'string' && id ? id : 'standard'
  mode.value = provider ? 'chat' : 'test'
}, { immediate: true })
watch(mode, (value) => { if (value === 'chat') chatOpened.value = true }, { immediate: true })
watch(policyId, id => {
  if (id === compareId.value) compareId.value = ''
})
</script>

<template>
  <div class="tool-page">
    <header class="page-head">
      <div>
        <p class="page-kicker">Safety-Labor</p>
        <h1>Playground</h1>
        <p class="page-description">Vergleiche, was deine Policies maskieren, melden oder blockieren. Im Chat siehst du die Prüfungen für jede Antwort.</p>
      </div>
      <div class="tool-choice" role="group" aria-label="Modus">
        <button :aria-pressed="mode === 'test'" @click="mode = 'test'">Policy testen</button>
        <button :aria-pressed="mode === 'chat'" :disabled="running" @click="mode = 'chat'">Chat</button>
      </div>
    </header>

    <p v-if="status === 'pending' || status === 'idle'" class="tool-message" role="status">Policies werden geladen …</p>
    <div v-else-if="!policies.length" class="tool-message tool-message--error" role="alert">
      Die Policies sind nicht verfügbar. <button class="button-secondary" @click="refresh()">Erneut versuchen</button>
    </div>
    <template v-else>
      <PolicyPreview v-model:running="running" :primary="primary" :secondary="secondary" :active="mode === 'test'">
        <div class="tool-fields">
          <label class="tool-field">Policy
            <select v-model="policyId" :disabled="running">
              <option v-if="!primary" :value="policyId" disabled>Nicht mehr verfügbar</option>
              <option v-for="policy in policies" :key="policy.id" :value="policy.id">{{ policy.name }}</option>
            </select>
          </label>
          <label v-if="mode === 'test'" class="tool-field">Vergleichen mit
            <select v-model="compareId" :disabled="running">
              <option value="">Kein Vergleich</option>
              <option v-for="policy in policies.filter(p => p.id !== policyId)" :key="policy.id" :value="policy.id">{{ policy.name }}</option>
            </select>
          </label>
          <NuxtLink class="button button-secondary" to="/policies">Policies verwalten</NuxtLink>
        </div>
        <p v-if="!primary" class="tool-message tool-message--warn" role="alert">Diese Policy wurde nicht gefunden. Bitte wähle eine andere aus.</p>
      </PolicyPreview>
      <PolicyChat
        v-if="primary && chatOpened" v-show="mode === 'chat'" :key="primary.id + ':' + primary.revision + ':' + requestedProvider"
        :policy="primary" :active="mode === 'chat'" :initial-provider="requestedProvider"
      />
    </template>
  </div>
</template>

<style scoped>
.tool-fields > label { flex-basis: 210px; }
.tool-fields > .button { min-height: 43px; }
</style>
