import { watch } from 'vue'
import type { ZodType } from 'zod'
import { platformHealthSchema, type PlatformHealth } from '../utils/service'

function useSessionExpired() {
  return useState('session-expired', () => false)
}

// Nur eine lokale Nummer, keine Anmeldedaten. So kann eine verspätete
// Absage der alten Sitzung die gerade bestätigte Anmeldung nicht aufheben.
function useSessionRevision() {
  return useState('session-revision', () => 0)
}

export function useGateway() {
  const config = useRuntimeConfig()
  const expired = useSessionExpired()
  const revision = useSessionRevision()
  const started = new WeakMap<object, number>()
  return $fetch.create({
    baseURL: String(config.public.apiBase || '/').replace(/\/+$/, ''),
    credentials: 'include',
    retry: 0,
    timeout: 15_000,
    onRequest({ options }) {
      started.set(options, revision.value)
      // ofetch setzt bei eigenem Abbruchsignal selbst kein Zeitlimit.
      if (options.signal && options.timeout && typeof AbortSignal.any === 'function') {
        options.signal = AbortSignal.any([options.signal, AbortSignal.timeout(options.timeout)])
      }
    },
    onResponseError({ options, response }) {
      if (response.status === 401 && started.get(options) === revision.value) expired.value = true
    }
  })
}

// Nur für lesende Abfragen. Eine Absage der alten Sitzung kann vor oder
// nach der bestätigten Anmeldung eintreffen. Der nächste Versuch gehört
// bereits zur neuen Sitzung und darf keine Wiederholungsschleife auslösen.
export function useSessionRead() {
  const revision = useSessionRevision()
  let attempted = revision.value
  function start() {
    attempted = revision.value
  }
  function onRenewal(rejected: () => boolean, refresh: () => void) {
    watch([revision, rejected], ([current, failed]) => {
      if (!failed || attempted === current) return
      attempted = current
      refresh()
    })
  }
  return { start, onRenewal }
}

export function useServiceData<T>(path: string, schema: ZodType<T>) {
  const gateway = useGateway()
  const read = useSessionRead()
  const result = useAsyncData<T>(path, async (_app, { signal }) => {
    read.start()
    return schema.parse(await gateway<unknown>(path, { signal }))
  }, {
    server: false,
    lazy: true,
    deep: false
  })

  read.onRenewal(
    () => result.status.value === 'error' && result.error.value?.statusCode === 401,
    () => { void result.refresh() }
  )
  return result
}

// Keine weiteren Prüfungen in ausgeblendeten Tabs. Beim Zurückkehren sofort auffrischen.
export function useVisiblePolling(refresh: () => void, interval = 30_000) {
  let timer: ReturnType<typeof setInterval> | undefined
  function updateTimer() {
    clearInterval(timer)
    if (!document.hidden) {
      refresh()
      timer = setInterval(refresh, interval)
    }
  }
  onMounted(() => {
    document.addEventListener('visibilitychange', updateTimer)
    if (!document.hidden) timer = setInterval(refresh, interval)
  })
  onBeforeUnmount(() => {
    document.removeEventListener('visibilitychange', updateTimer)
    clearInterval(timer)
  })
}

export function usePlatformHealth() {
  const gateway = useGateway()
  const expired = useSessionExpired()
  const revision = useSessionRevision()
  const data = useState<PlatformHealth | null>('platform-health', () => null)
  const status = useState<'idle' | 'pending' | 'error' | 'success'>('platform-health-status', () => 'idle')
  async function refresh() {
    if (status.value === 'pending') return
    status.value = 'pending'
    const confirmingSession = expired.value
    try {
      data.value = platformHealthSchema.parse(await gateway<unknown>('/health', { timeout: 6000 }))
      status.value = 'success'
      // Eine noch laufende Abfrage aus der alten Sitzung darf die Warnung
      // nicht aufheben. Abgelehnte Nutzeranfragen werden nicht wiederholt.
      if (confirmingSession) {
        expired.value = false
        revision.value++
      }
    } catch {
      data.value = null
      status.value = 'error'
    }
  }
  const state = computed(() => expired.value || status.value === 'error' ? 'error'
    : !data.value ? 'pending' : data.value.status === 'ok' ? 'ok' : 'warn')
  const label = computed(() => expired.value ? 'Sitzung abgelaufen' : ({
    pending: 'Status wird geprüft', error: 'Gateway nicht erreichbar',
    ok: 'Alle Dienste erreichbar', warn: 'Betrieb eingeschränkt'
  })[state.value])
  return { data, status, refresh, state, label, expired }
}
