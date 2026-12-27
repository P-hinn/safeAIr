<script setup lang="ts">
const props = defineProps<{ text: string; label?: string }>()
const feedback = ref('')
let timer: ReturnType<typeof setTimeout> | undefined
async function copy() {
  try {
    await navigator.clipboard.writeText(props.text)
    feedback.value = 'Kopiert ✓'
  } catch {
    feedback.value = 'Bitte manuell kopieren'
  }
  clearTimeout(timer)
  timer = setTimeout(() => { feedback.value = '' }, 2500)
}
watch(() => props.text, () => { feedback.value = '' })
onBeforeUnmount(() => clearTimeout(timer))
</script>

<template>
  <button type="button" class="button-secondary" :disabled="!text" aria-live="polite" @click="copy">
    {{ feedback || label || 'Kopieren' }}
  </button>
</template>
