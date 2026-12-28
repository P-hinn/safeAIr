<script setup lang="ts">
import { stepLabel, traceStatus } from '~/utils/policy'
import type { PipelineResult } from '~/utils/pipeline'

const props = defineProps<{ result: PipelineResult; expanded?: boolean }>()
const duration = computed(() => Math.round(props.result.trace.reduce((sum, entry) => sum + entry.duration_ms, 0)))
const active = computed(() => props.result.trace.filter(entry => entry.status !== 'skipped'))
const skipped = computed(() => props.result.trace.length - active.value.length)
const showSkipped = ref(false)
const open = ref(Boolean(props.expanded))
watch(() => props.expanded, expanded => { open.value = Boolean(expanded) })

function toggle(event: Event) {
  open.value = (event.currentTarget as HTMLDetailsElement).open
}
</script>

<template>
  <details class="trace" :open="open" @toggle="toggle">
    <summary>Prüfverlauf · {{ active.length }} von {{ result.trace.length }} {{ result.trace.length === 1 ? 'Schritt' : 'Schritten' }} · {{ duration }} ms</summary>
    <ol v-if="open && (active.length || showSkipped)">
      <li v-for="(entry, index) in showSkipped ? result.trace : active" :key="index">
        <div><strong>{{ stepLabel(entry.step) }}</strong><span :class="entry.status">{{ traceStatus[entry.status] }}</span></div>
        <p>{{ entry.detail }}<small v-if="entry.status !== 'skipped'"> · {{ Math.round(entry.duration_ms) }} ms</small></p>
      </li>
    </ol>
    <button v-if="open && skipped" type="button" class="button-ghost" :aria-expanded="showSkipped" @click="showSkipped = !showSkipped">
      {{ showSkipped ? 'Übersprungene ausblenden' : skipped === 1 ? 'Einen übersprungenen Schritt zeigen' : skipped + ' übersprungene Schritte zeigen' }}
    </button>
  </details>
</template>

<style scoped>
.trace { border-top: 1px solid var(--border); padding-top: 12px; }
ol { padding: 0; margin: 0; list-style: none; display: grid; gap: 12px; }
li { font-size: 13px; overflow-wrap: anywhere; }
li div { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 6px; align-items: center; }
li span { font-size: 11px; font-weight: 750; padding: 3px 7px; color: var(--muted); background: var(--surface-muted); }
li p { color: var(--ink-soft); line-height: 1.5; margin-top: 3px; }
li small { white-space: nowrap; font-size: 12px; }
.trace > button { padding-inline: 0; margin-top: 6px; font-size: 11px; text-align: left; }
.ok, .modified { background: var(--ok-soft); color: var(--ok); }
.blocked, .error { background: var(--err-soft); color: var(--err); }
.warned { background: var(--warn-soft); color: var(--warn); }
</style>
