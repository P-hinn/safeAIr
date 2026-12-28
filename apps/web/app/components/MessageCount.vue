<script setup lang="ts">
import { MAX_MESSAGE_CHARS } from '~/utils/messageText'

defineProps<{ count: number; label: string; always?: boolean }>()
</script>

<template>
  <span v-if="count > MAX_MESSAGE_CHARS" role="alert" class="tool-message tool-message--error">
    {{ label }} zu lang. Bitte von {{ count.toLocaleString('de-DE') }} auf höchstens 100.000 Zeichen kürzen.
  </span>
  <span v-else-if="always || count >= 90_000" class="tool-note">{{ always ? '' : label + ' · ' }}{{ count.toLocaleString('de-DE') }} / 100.000 Zeichen</span>
</template>
