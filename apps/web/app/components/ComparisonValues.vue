<script setup lang="ts">
import { firstTextDifference } from '~/utils/messageText'

const props = defineProps<{ leftName: string; rightName: string; left?: string; right?: string }>()
const values = computed(() => [
  { name: props.leftName, value: props.left }, { name: props.rightName, value: props.right }
])
const difference = computed(() => {
  if (props.left === undefined || props.right === undefined) return
  const change = firstTextDifference(props.left, props.right)
  if (change && (change.position > 1 || props.left.trim() === props.right.trim())) return change
})
</script>

<template>
  <dl>
    <div v-for="{ name, value } in values" :key="name">
      <dt>{{ name }}</dt>
      <dd v-if="value" :tabindex="value.length > 60 || value.includes('\n') ? 0 : undefined">{{ value }}</dd>
      <dd v-else><em>{{ value === undefined ? 'Nicht vorhanden' : 'Leer' }}</em></dd>
    </div>
  </dl>
  <p v-if="difference">
    Erste Abweichung bei Zeichen {{ difference.position }} · {{ leftName }} {{ difference.expected }} · {{ rightName }} {{ difference.actual }}
  </p>
</template>

<style scoped>
dl { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 220px), 1fr)); margin: 8px 0; gap: 8px; }
dl > div { background: var(--surface-muted); padding: 10px; min-width: 0; }
dt { font-size: 12px; font-weight: 700; }
dd { margin: 4px 0 0; max-height: 12rem; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; }
p { color: var(--ink-soft); font-size: 13px; margin: 5px 0; }
</style>
