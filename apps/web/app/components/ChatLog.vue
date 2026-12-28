<script setup lang="ts">
import { failedPiiCheck, verdict, type ChatTurn } from '~/utils/policy'

const props = defineProps<{ turns: ChatTurn[] }>()
const feed = ref<HTMLElement>()
const pageSize = 25
// Vom neuesten Eintrag aus zählen. So bleibt der aktuelle Ausschnitt auch
// nach Beitrag 26 vollständig. Die Kontextauswahl geschieht separat.
const offset = ref(0)
const end = computed(() => props.turns.length - offset.value)
const start = computed(() => Math.max(0, end.value - pageSize))
const visible = computed(() => props.turns.slice(start.value, end.value).map((turn, index) => ({
  ...turn, number: start.value + index + 1, outcome: verdict(turn.result)
})))

async function show(nextOffset: number) {
  const older = nextOffset > offset.value
  offset.value = nextOffset
  await nextTick()
  if (!feed.value) return
  feed.value.scrollTop = older || !nextOffset ? feed.value.scrollHeight : 0
  feed.value.focus({ preventScroll: true })
  feed.value.scrollIntoView({ block: 'nearest' })
}

watch(() => props.turns.length, async () => {
  offset.value = 0
  await nextTick()
  const log = feed.value
  const last = log?.lastElementChild
  if (!log || !last) return
  // Erst innerhalb des Verlaufs blättern, dann die ganze Box ins Bild holen.
  // Verschachtelte Scrollvorgänge können den nächsten Klick in WebKit versetzen.
  const result = last.querySelector('.tool-head')
  if (result && last.clientHeight > log.clientHeight) {
    // Bei langen Nachrichten direkt zum Prüfergebnis und zur Antwort.
    log.scrollTop += result.getBoundingClientRect().top - log.getBoundingClientRect().top - 6
  } else {
    log.scrollTop = log.scrollHeight
  }
  log.scrollIntoView({ block: 'nearest' })
}, { immediate: true })
</script>

<template>
  <div class="tool-stack">
    <nav v-if="turns.length > pageSize" class="tool-actions" aria-label="Im Chatverlauf blättern">
      <button class="button-secondary" :disabled="!start" @click="show(offset + pageSize)">Ältere Beiträge</button>
      <button class="button-secondary" :disabled="!offset" @click="show(offset - pageSize)">Neuere Beiträge</button>
      <button v-if="offset > pageSize" class="button-ghost" @click="show(0)">Zum neuesten Beitrag</button>
      <span class="tool-note" role="status">Beiträge {{ start + 1 }}–{{ end }} von {{ turns.length }}</span>
    </nav>
    <div ref="feed" tabindex="0" class="chat-feed" role="log" aria-label="Chatverlauf">
      <article v-for="{ message: input, result, isolated, number, outcome } in visible" :key="number" :aria-label="'Beitrag ' + number" class="tool-stack">
        <div class="question"><strong>Du · Beitrag {{ number }}{{ isolated ? ' · Ohne Verlauf' : '' }}</strong><p>{{ input }}</p></div>
        <div class="tool-head">
          <strong :class="['tool-message', 'tool-message--' + outcome.level]">{{ outcome.text }}</strong>
          <CopyButton v-if="!result.blocked" :text="result.reply" label="Antwort kopieren" />
        </div>
        <p v-if="!result.blocked" class="reply">{{ result.reply }}</p>
        <details v-if="result.processed_prompt && result.processed_prompt !== input">
          <summary>Bearbeitete Eingabe ansehen</summary><p class="tool-code">{{ result.processed_prompt }}</p>
        </details>
        <p v-if="!isolated && !result.blocked && failedPiiCheck(result)" class="tool-note">
          Wegen eines PII-Prüffehlers wird dieses Paar nicht erneut mitgesendet.
        </p>
        <TracePanel :result="result" :expanded="result.blocked" />
      </article>
    </div>
    <p v-if="offset" class="tool-note">Du siehst ältere Beiträge. Beim Senden wird der aktuelle Chat fortgesetzt.</p>
  </div>
</template>

<style scoped>
.chat-feed { display: grid; gap: 28px; max-height: 64vh; overflow-y: auto; padding: 6px; }
.chat-feed article { gap: 12px; }
.question { align-self: flex-end; max-width: 90%; background: var(--surface-soft); padding: 14px; }
.question strong { font-size: 12px; }
.question p, .reply { white-space: pre-wrap; overflow-wrap: anywhere; line-height: 1.55; }
.chat-feed .tool-message { padding: 6px 12px; font-size: 13px; }
</style>
