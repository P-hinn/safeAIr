<script setup lang="ts">
const props = defineProps<{ text: string; label?: string }>()
const emit = defineEmits<{ copied: [] }>()
const feedback = ref('')
let attempt = 0
let timer: ReturnType<typeof setTimeout> | undefined
async function copy() {
  const id = ++attempt
  clearTimeout(timer)
  try {
    await navigator.clipboard.writeText(props.text)
    if (attempt !== id) return
    feedback.value = 'Kopiert ✓'
    emit('copied')
  } catch {
    if (attempt !== id) return
    feedback.value = 'Bitte manuell kopieren'
  }
  timer = setTimeout(() => { feedback.value = '' }, 2500)
}
function reset() {
  attempt++
  clearTimeout(timer)
  feedback.value = ''
}
watch(() => props.text, reset)
onBeforeUnmount(reset)
</script>

<template>
  <button type="button" class="button-secondary" :disabled="!text" aria-live="polite" @click="copy">
    {{ feedback || label || 'Kopieren' }}
  </button>
</template>
