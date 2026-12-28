import { z } from 'zod'

const name = z.string().trim().min(1)
const engineInfo = z.object({
  name, title: name, status: name, detail: z.string().default(''),
  docs_url: z.string().optional(), languages: z.array(name).optional(), scopes: z.array(name).optional()
})
export type EngineInfo = z.infer<typeof engineInfo>
const engines = z.array(engineInfo).min(1).refine(items => new Set(items.map(item => item.name)).size === items.length)
export const engineInventorySchema = z.object({ default: name, engines })
  .refine(inventory => inventory.engines.some(item => item.name === inventory.default))
export const toolInventorySchema = z.object({ tools: engines })

export const scanSchema = z.object({
  id: name, tool: name, preset: name, status: z.enum(['running', 'completed', 'failed']),
  started_at: z.string().refine(value => Number.isFinite(Date.parse(value))), log_tail: z.string().optional()
})
export const scanInventorySchema = z.object({ scans: z.array(scanSchema) })
export type ScanJob = z.infer<typeof scanSchema>

export const platformHealthSchema = z.object({
  status: z.enum(['ok', 'degraded']),
  services: z.record(name, z.object({ status: z.enum(['ok', 'degraded', 'down']) }))
}).refine(value => Object.keys(value.services).length > 0
  && (value.status === 'ok') === Object.values(value.services).every(service => service.status === 'ok'))
export type PlatformHealth = z.infer<typeof platformHealthSchema>

export function supportsEngine(engine: EngineInfo, language?: string, scope?: string) {
  return engine.status === 'ready' && compatibleEngine(engine, language, scope)
}

export function compatibleEngine(engine: Pick<EngineInfo, 'languages' | 'scopes'>, language?: string, scope?: string) {
  return (!language || !engine.languages || engine.languages.includes('*') || engine.languages.includes(language))
    && (!scope || !engine.scopes || engine.scopes.includes(scope))
}

export const connectionMessages = {
  unavailable: 'Der Dienst ist momentan nicht verfügbar. Bitte im Monitoring prüfen.',
  timeout: 'Zeitlimit überschritten. Der Dienst verarbeitet die Anfrage möglicherweise noch.',
  offline: 'Keine Verbindung zum Gateway. Bitte prüfe die Netzwerkverbindung.'
} as const

export function serviceError(error: unknown, fallback = 'Anfrage fehlgeschlagen. Bitte erneut versuchen.') {
  const err = error as {
    status?: number
    statusCode?: number
    name?: string
    data?: { error?: string; detail?: { error?: { message?: string } } | { msg?: string }[] }
    cause?: { name?: string }
  }
  const status = err?.status ?? err?.statusCode
  if (error instanceof Error && error.name === 'ZodError') return 'Der Dienst lieferte eine ungültige Antwort. Bitte erneut versuchen.'
  if (status === 401) return 'Bei der letzten Anfrage war die Sitzung abgelaufen. Bitte bei Bedarf erneut anmelden und die Aktion wiederholen.'
  const detail = err?.data?.detail
  if (Array.isArray(detail)) {
    const message = detail[0]?.msg
    if (typeof message === 'string' && message.startsWith('Value error, ') && message.slice(13).trim()) return message.slice(13)
    return 'Bitte prüfe die Eingaben und die gewählten Einstellungen.'
  }
  if (typeof detail?.error?.message === 'string' && detail.error.message.trim()) return detail.error.message
  if (err?.cause?.name === 'TimeoutError' || status === 504) return connectionMessages.timeout
  if (!status && err?.name === 'FetchError' && err.cause?.name === 'TypeError') return connectionMessages.offline
  if (status === 429) return 'Zu viele Anfragen. Bitte etwas warten und erneut versuchen.'
  if (status === 503 && err?.data?.error === 'protection_not_configured') return 'Der zentrale Zugriffsschutz ist nicht eingerichtet. Bitte die Konfiguration prüfen.'
  if (status === 502 || status === 503) return connectionMessages.unavailable
  return fallback
}

export function engineStatus(status: string) {
  const states: Record<string, string> = {
    ready: 'Bereit', manual: 'Manuelle Modellwahl', not_installed: 'Nicht installiert',
    not_configured: 'Nicht eingerichtet', error: 'Fehler', planned: 'Geplant', pilot: 'Pilot', active: 'Aktiv'
  }
  return states[status] ?? status
}
