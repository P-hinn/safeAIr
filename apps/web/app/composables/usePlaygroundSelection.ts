import { providerName, type ChatTarget } from '../utils/policy'

// Nur die gewählten IDs und der Modus gehören zum Link. Nachrichten,
// Modell-IDs und andere Formulardaten bleiben im aktuellen Tab.
export function usePlaygroundSelection(defaultPolicy = 'standard') {
  const route = useRoute()
  const router = useRouter()
  const pagePath = route.path
  const policyId = ref(defaultPolicy)
  const compareId = ref('')
  const mode = ref<'test' | 'chat'>('test')
  const target = shallowRef<ChatTarget>()
  let localPath = ''

  // Sprungmarken wie „Zum Inhalt“ ändern den Link im Browser, aber weder
  // die Auswahl noch das lokale Modell und den zugehörigen Chatverlauf.
  watch([
    () => route.query.policy, () => route.query.compare,
    () => route.query.provider, () => route.query.mode
  ], ([policy, compare, provider, requested]) => {
    if (route.path !== pagePath || route.fullPath === localPath) return
    const parsed = providerName.safeParse(provider)
    policyId.value = typeof policy === 'string' && policy ? policy : defaultPolicy
    compareId.value = typeof compare === 'string' && compare !== policyId.value ? compare : ''
    mode.value = parsed.success || requested === 'chat' ? 'chat' : 'test'
    if (!parsed.success) target.value = undefined
    else if (target.value?.provider !== parsed.data) target.value = { provider: parsed.data }
  }, { immediate: true })

  watch([policyId, compareId, mode, () => target.value?.provider], () => {
    if (route.path !== pagePath) return
    const chat = mode.value === 'chat'
    const provider = chat ? target.value?.provider : undefined
    const location = {
      path: pagePath,
      query: {
        policy: policyId.value === defaultPolicy ? undefined : policyId.value,
        compare: compareId.value || undefined,
        provider,
        mode: chat && !provider ? 'chat' : undefined
      }
    }
    const path = router.resolve(location).fullPath
    if (path === localPath && path === route.fullPath) return
    localPath = path
    void router.replace(location)
  }, { flush: 'post' })

  return { policyId, compareId, mode, target }
}
