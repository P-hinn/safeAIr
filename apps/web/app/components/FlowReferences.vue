<script setup lang="ts">
import type { DataFlow } from '~/composables/useProcessMap'
import type { RegisterFilter } from '~/utils/flowRegister'

defineProps<{ flows: DataFlow[]; labels: ReadonlyMap<string, string>; reference?: string; filter?: RegisterFilter }>()
const { openRegister } = useRegisterFilters()
</script>

<template>
  <div v-if="flows.length" class="flow-references">
    <div v-for="flow in flows.slice(0, 5)" :key="flow.id" class="reference">
      <NuxtLink class="tool-link" :to="{ path: '/process-map', query: { process: flow.sourceProcessId, flow: flow.id } }">
        <slot name="prefix" :flow="flow" />{{ labels.get(flow.id) }} →
      </NuxtLink>
      <slot :flow="flow" />
    </div>
    <button class="button-ghost" type="button" @click="openRegister(reference, filter)">Im Register anzeigen ({{ flows.length }})</button>
  </div>
</template>

<style scoped>
.flow-references { margin-top: 12px; display: grid; justify-items: start; gap: 8px; overflow-wrap: anywhere; }
.reference { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 12px; max-width: 100%; }
.tool-link { font-size: 13px; }
</style>
