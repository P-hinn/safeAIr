<script setup lang="ts">
import { policyInventorySchema, type Policy } from '~/utils/policy'

const { policyId, compareId, mode, target } = usePlaygroundSelection(useRuntimeConfig().public.desktop ? 'lokal' : 'standard')
const { data, status, refresh } = useServiceData('/api/orchestrator/v1/policies', policyInventorySchema)
// Auch während einer fehlgeschlagenen Aktualisierung bleiben die Formulare
// und ihre Eingaben im Tab. Senden ist erst nach erfolgreichem Laden möglich.
const catalogue = shallowRef<Policy[]>()
const policies = computed(() => catalogue.value ?? [])
const loading = computed(() => status.value === 'pending' || status.value === 'idle')
const notice = ref('')
const policyLabels = computed(() => choiceLabels(policies.value, policy => policy.name))
function selectedPolicy(id: Ref<string>) {
  // Eine unveränderte Auswahl behält ihre Testergebnisse und ihren Verlauf.
  return computed<Policy | undefined>(previous => {
    const next = policies.value.find(policy => policy.id === id.value)
    return previous && JSON.stringify(previous) === JSON.stringify(next) ? previous : next
  })
}
const primary = selectedPolicy(policyId)
const secondary = selectedPolicy(compareId)
const prior = shallowRef<Policy>()
const chatOpened = ref(false)
const running = ref(false)
const chatRunning = ref(false)
const draft = ref('')
const includeHistory = ref(true)
const chatSession = ref(0)
watch(primary, (_, previous) => {
  // Bei einem offenen Entwurf das bisherige Ziel beibehalten, auch wenn
  // die neue Policy einen anderen Anbieter oder ein anderes Modell vorgibt.
  if (previous && draft.value.trim() && !target.value) target.value = { ...previous.config.llm }
  chatSession.value++
})

watch(data, inventory => {
  if (!inventory) return
  const previous = primary.value
  const comparison = secondary.value
  const updated = catalogue.value !== undefined
  catalogue.value = inventory.policies
  if (!updated) {
    if (compareId.value && !secondary.value) {
      compareId.value = ''
      notice.value = 'Die verlinkte Vergleichs-Policy ist nicht verfügbar. Der Vergleich wurde ausgeschaltet.'
    }
    return
  }
  const messages = []
  if (previous !== primary.value) prior.value = primary.value ? previous : undefined
  if (primary.value && previous !== primary.value) {
    messages.push('Die gewählte Policy wurde aktualisiert.')
    if (chatOpened.value) messages.push('Ein neuer Chatverlauf beginnt. Bitte prüfe Anbieter und Modell vor dem Senden.')
  }
  if (comparison && !secondary.value) {
    compareId.value = ''
    messages.push('Die Vergleichs-Policy ist nicht mehr verfügbar. Der Vergleich wurde ausgeschaltet.')
  } else if (comparison !== secondary.value) {
    messages.push('Die Vergleichs-Policy wurde aktualisiert.')
  }
  notice.value = messages.join(' ') || 'Die Policies sind auf dem aktuellen Stand.'
}, { immediate: true })

watch(mode, (value) => { if (value === 'chat') chatOpened.value = true }, { immediate: true })
watch(policyId, id => {
  notice.value = ''
  prior.value = undefined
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
        <button :aria-pressed="mode === 'test'" :disabled="chatRunning" @click="mode = 'test'">Policy testen</button>
        <button :aria-pressed="mode === 'chat'" :disabled="running" @click="mode = 'chat'">Chat</button>
      </div>
    </header>

    <p v-if="!catalogue && loading" class="tool-message" role="status">Policies werden geladen …</p>
    <div v-else-if="!catalogue" class="tool-message tool-message--error" role="alert">
      Die Policies sind nicht verfügbar. <button class="button-secondary" @click="refresh()">Erneut versuchen</button>
    </div>
    <template v-else>
      <PolicyPreview editable-cases v-model:running="running" :disabled="status !== 'success'" :primary="primary" :secondary="secondary" :active="mode === 'test'">
        <div class="tool-fields">
          <ChoicePicker v-model="policyId" :choices="policyLabels" :disabled="running || chatRunning || loading"
            label="Policy" filter-label="Haupt-Policy filtern" />
          <ChoicePicker v-if="mode === 'test'" v-model="compareId" :choices="policyLabels" :exclude="policyId"
            label="Vergleichen mit" filter-label="Vergleichs-Policy filtern" empty-label="Kein Vergleich"
            :disabled="running || loading" @update:model-value="notice = ''" />
          <button class="button-secondary" :disabled="running || chatRunning || loading" @click="refresh()">Policies aktualisieren</button>
          <NuxtLink class="button button-secondary" to="/policies">Policies verwalten</NuxtLink>
        </div>
        <p v-if="loading" class="tool-note" role="status">Policies werden aktualisiert …</p>
        <p v-else-if="status === 'error'" class="tool-message tool-message--error" role="alert">
          Aktualisierung fehlgeschlagen. Deine Eingaben bleiben erhalten. Bitte aktualisiere die Policies vor dem nächsten Test oder Chat.
        </p>
        <p v-else-if="notice && primary" class="tool-note" role="status">{{ notice }}</p>
        <p v-if="!primary" class="tool-message tool-message--warn" role="alert">Diese Policy wurde nicht gefunden. Bitte wähle eine andere aus.</p>
        <PolicyRules v-else :primary="primary" :comparison="mode === 'test' && secondary ? secondary : prior" />
      </PolicyPreview>
      <PolicyChat
        v-if="primary && chatOpened" v-show="mode === 'chat'" v-model:running="chatRunning" :key="chatSession"
        v-model:draft="draft" v-model:include-history="includeHistory" :disabled="status !== 'success'"
        v-model:target="target" :policy="primary" :active="mode === 'chat'"
      />
    </template>
  </div>
</template>

<style scoped>
.tool-fields > label { flex-basis: 210px; }
.tool-fields > :is(.button, button) { min-height: 43px; }
</style>
