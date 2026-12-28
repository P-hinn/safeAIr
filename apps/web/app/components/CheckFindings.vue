<script setup lang="ts">
import { findingLabel, type CheckResult } from '~/utils/checks'

type Findings = Extract<CheckResult, { findings: unknown[] } | { triggered: unknown[] }>
const props = defineProps<{ result: Findings }>()
const emit = defineEmits<{ mark: [start: number, end: number] }>()
const items = computed(() => 'findings' in props.result ? props.result.findings : props.result.triggered)
type Match = (typeof items.value)[number]
const label = computed(() => 'findings' in props.result ? 'Erkennungen' : 'Regeltreffer')
const byType = computed(() => Map.groupBy<string, Match>(items.value,
  item => 'entity_type' in item ? item.entity_type : item.rule))
const selectedType = ref('')
const filtered = computed<Match[]>(() => byType.value.get(selectedType.value) ?? items.value)
const page = ref(1)
const { visible, pages, goTo } = useListPage(filtered, page, 'findingsList')
const reveal = ref(false)
watch([selectedType, page], () => { reveal.value = false })
</script>

<template>
  <div class="tool-head">
    <h3>{{ label }} ({{ items.length }})</h3>
    <button v-if="'findings' in result" class="button-secondary" :aria-pressed="reveal" @click="reveal = !reveal">
      {{ reveal ? 'Werte ausblenden' : 'Werte einblenden' }}
    </button>
  </div>
  <p v-if="'findings' in result && result.span_count !== undefined && result.span_count < items.length" class="tool-note">
    Mehrere Regeln haben denselben Text erkannt. Überlappende Treffer zählen als eine Textstelle.
  </p>
  <label v-if="byType.size > 1" class="tool-field">{{ label }} filtern
    <select v-model="selectedType" @change="goTo(1)">
      <option value="">{{ 'findings' in result ? 'Alle Arten' : 'Alle Regeln' }} ({{ items.length }})</option>
      <option v-for="[type, matches] in byType" :key="type" :value="type">{{ findingLabel(type) }} · {{ type }} ({{ matches.length }})</option>
    </select>
  </label>
  <ol ref="findingsList" class="findings" :aria-label="label" tabindex="-1">
    <li v-for="(item, index) in visible" :key="index">
      <div class="tool-head">
        <strong>{{ findingLabel('entity_type' in item ? item.entity_type : item.rule) }}</strong>
        <button v-if="item.start !== undefined && item.end !== undefined" class="tool-link range" @click="emit('mark', item.start, item.end)">
          Zeichen {{ item.start + 1 }}–{{ item.end }} markieren
        </button>
      </div>
      <template v-if="'entity_type' in item">
        <span>{{ item.entity_type }} · Erkennungswert {{ Math.round(item.score * 100) }} %</span>
        <p v-if="reveal" class="tool-code" tabindex="0">{{ item.text }}</p>
      </template>
      <span v-else>{{ findingLabel(item.category) }}</span>
    </li>
  </ol>
  <ListPager :page="page" :pages="pages" :label="'Seiten der ' + label" @go="goTo" />
</template>

<style scoped>
.findings span { color: var(--ink-soft); }
.range { background: none; border: 0; padding: 5px 0; text-align: left; text-decoration: underline; overflow-wrap: anywhere; }
.range:hover { color: var(--ink); background: transparent; }
</style>
