<script setup lang="ts">
import { connectionMessages } from '~/utils/service'

defineProps<{ message: string }>()
</script>

<template>
  <p class="tool-message tool-message--error" role="alert">
    {{ message }}
    <NuxtLink v-if="message === connectionMessages.unavailable || message === connectionMessages.timeout"
      class="tool-link" target="_blank" rel="noopener" to="/monitoring">Monitoring in neuem Tab öffnen ↗</NuxtLink>
  </p>
</template>
