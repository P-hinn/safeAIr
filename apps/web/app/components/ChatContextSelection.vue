<script setup lang="ts">
import type { chatContext } from '~/utils/policy'

defineProps<{ context: ReturnType<typeof chatContext>; busy: boolean }>()
defineEmits<{ toggle: [number: number] }>()

const open = ref(false)
const preview = ref<number>()

function toggleDetails(event: Event) {
  open.value = (event.currentTarget as HTMLDetailsElement).open
  if (!open.value) preview.value = undefined
}
</script>

<template>
  <details v-if="context.choices.length" class="context" @toggle="toggleDetails">
    <summary>Kontext auswählen · {{ context.numbers.length }} von {{ context.choices.length }}</summary>
    <div v-if="open" class="tool-stack">
      <p class="tool-note">
        Nur angehakte Beiträge werden erneut geprüft. Die Auswahl gilt auch für Folgefragen.
        Beim Abwählen rücken keine älteren Beiträge nach.
      </p>
      <ul>
        <li v-for="pair in context.choices" :key="pair.number">
          <div class="tool-actions">
            <label>
              <input type="checkbox" :checked="pair.selected" :disabled="busy"
                :aria-label="'Beitrag ' + pair.number + ' mitsenden'" @change="$emit('toggle', pair.number)" />
              Beitrag {{ pair.number }}
            </label>
            <button type="button" class="button-ghost" :aria-expanded="preview === pair.number"
              :aria-label="(preview === pair.number ? 'Text ausblenden' : 'Text anzeigen') + ' · Beitrag ' + pair.number"
              @click="preview = preview === pair.number ? undefined : pair.number">
              {{ preview === pair.number ? 'Text ausblenden' : 'Text anzeigen' }}
            </button>
          </div>
          <div v-if="preview === pair.number" class="contents" tabindex="0">
            <strong>Bearbeitete Eingabe</strong>
            <p>{{ pair.prompt }}</p>
            <strong>Antwort</strong>
            <p>{{ pair.reply }}</p>
          </div>
        </li>
      </ul>
      <span class="tool-note" role="status">
        {{ context.characters.toLocaleString('de-DE') }} Zeichen im Kontext einschließlich Trennzeichen
      </span>
    </div>
  </details>
  <p v-if="context.limited" class="tool-note">
    Ein weiteres vollständiges Paar würde die Grenze von 100.000 Zeichen überschreiten.
    Es und frühere Beiträge bleiben außerhalb des Kontexts.
  </p>
</template>

<style scoped>
.context { margin-top: 8px; }
.context > div { gap: 8px; }
ul { padding: 0; margin: 0; list-style: none; max-height: 48vh; overflow-y: auto; }
li { padding: 4px; border-bottom: 1px solid var(--border); }
li > div:first-child { justify-content: space-between; gap: 4px; }
label { display: flex; align-items: center; gap: 8px; font-size: 14px; min-height: 36px; cursor: pointer; }
input { width: 18px; height: 18px; }
button { font-size: 13px; padding-inline: 4px; }
.contents { padding: 10px; background: var(--surface-soft); font-size: 14px; max-height: 30vh; overflow-y: auto; }
.contents p { white-space: pre-wrap; overflow-wrap: anywhere; margin: 4px 0 10px; }
</style>
