import { z } from 'zod'

const count = z.number().int().nonnegative()
const percent = z.number().min(0).max(100)
const id = z.string().trim().min(1)
const date = z.string().refine(value => Number.isFinite(Date.parse(value)))
const status = z.enum(['up', 'degraded', 'down'])
const capabilityStatus = z.enum(['available', 'manual', 'unconfigured', 'unavailable', 'issue'])
const sample = z.object({ checkedAt: date, status, latencyMs: count })
const check = sample.extend({
  id, name: id, service: id, path: id, kind: z.enum(['health', 'inventory', 'api']),
  critical: z.boolean(), statusCode: z.number().int().min(100).max(599).nullable(), error: z.string().optional()
})

const capability = z.object({
  id, name: id, service: id, category: id, status: capabilityStatus, sourceStatus: id,
  detail: z.string(), parentId: id.optional()
})

function validModels(items: z.infer<typeof capability>[]) {
  // Nur einsatzbereite Anbieter melden Modelle. Deren Namen sind pro Anbieter eindeutig.
  const providers = new Map(items.filter(item => item.category === 'AI Provider')
    .map(item => [item.id, { provider: item, names: new Set<string>() }]))
  for (const item of items) {
    if (item.category !== 'AI Model') {
      if (item.parentId) return false
      continue
    }
    const group = item.parentId && providers.get(item.parentId)
    if (!group || group.provider.service !== item.service || item.status !== 'available'
      || item.sourceStatus !== 'ready' || group.names.has(item.name)) return false
    group.names.add(item.name)
  }
  for (const { provider, names } of providers.values()) {
    if ((provider.status === 'available') !== (names.size > 0) || (provider.sourceStatus === 'ready') !== (names.size > 0)) return false
  }
  return true
}

function uptime(samples: z.infer<typeof sample>[]) {
  return Math.round(samples.filter(item => item.status === 'up').length / samples.length * 10_000) / 100
}

export const monitoringSchema = z.object({
  status, checkedAt: date, durationMs: count,
  checks: z.array(check).min(1),
  services: z.array(z.object({
    id, name: id, status, latencyMs: count, endpointsUp: count, endpointsTotal: count,
    capabilityIssues: count, uptimePercent: percent
  })).min(1),
  capabilities: z.array(capability),
  history: z.record(id, z.array(sample).min(1).max(60)),
  summary: z.object({
    servicesUp: count, servicesTotal: count, endpointsUp: count, endpointsTotal: count,
    capabilitiesAvailable: count, capabilitiesTotal: count, averageLatencyMs: count,
    uptimePercent: percent, activeIssues: count
  })
}).refine(({ status, summary, services, checks, capabilities, history }) => {
  // Kennzahlen, Detailansicht und Verlauf stammen aus derselben Messung.
  const serviceIds = new Set(services.map(service => service.id))
  if (serviceIds.size !== services.length || new Set(checks.map(check => check.id)).size !== checks.length
    || new Set(capabilities.map(item => item.id)).size !== capabilities.length) return false
  if (checks.some(check => !serviceIds.has(check.service)) || capabilities.some(item => !serviceIds.has(item.service))) return false
  const series = new Map(Object.entries(history))
  if (series.size !== checks.length || !validModels(capabilities)) return false
  for (const check of checks) {
    const last = series.get(check.id)?.at(-1)
    if (!last || last.status !== check.status || last.checkedAt !== check.checkedAt || last.latencyMs !== check.latencyMs) return false
    const code = check.statusCode
    if (check.status === 'up' && (code === null || code < 200 || code >= 300)) return false
    if ((check.status === 'down') !== (code === null || code >= 500)) return false
  }
  const byService = Map.groupBy(checks, check => check.service)
  const problems = capabilities.filter(item => item.status === 'issue')
  const problemsByService = Map.groupBy(problems, item => item.service)
  for (const service of services) {
    const endpoints = byService.get(service.id) ?? []
    const [health, duplicate] = endpoints.filter(check => check.kind === 'health')
    if (!health?.critical || duplicate) return false
    const samples = series.get(health.id)
    if (!samples) return false
    const up = endpoints.filter(check => check.status === 'up').length
    const issues = problemsByService.get(service.id)?.length ?? 0
    const expected = health.status === 'down' ? 'down' : issues || up !== endpoints.length ? 'degraded' : 'up'
    if (service.endpointsTotal !== endpoints.length || service.endpointsUp !== up
      || service.capabilityIssues !== issues || service.status !== expected
      || service.latencyMs !== health.latencyMs || service.uptimePercent !== uptime(samples)) return false
  }
  const up = checks.filter(check => check.status === 'up').length
  const issues = checks.length - up + problems.length
  const down = checks.some(check => check.critical && check.status === 'down')
  return status === (down ? 'down' : issues ? 'degraded' : 'up')
    && summary.averageLatencyMs === Math.round(checks.reduce((sum, check) => sum + check.latencyMs, 0) / checks.length)
    && summary.uptimePercent === uptime(Object.values(history).flat())
    && summary.activeIssues === issues && summary.endpointsTotal === checks.length && summary.endpointsUp === up
    && summary.servicesTotal === services.length && summary.servicesUp === services.filter(item => item.status === 'up').length
    && summary.capabilitiesTotal === capabilities.length
    && summary.capabilitiesAvailable === capabilities.filter(item => item.status === 'available').length
})

export type MonitorStatus = z.infer<typeof status>
export type CapabilityStatus = z.infer<typeof capabilityStatus>
export type MonitorCheck = z.infer<typeof check>
export type HistorySample = z.infer<typeof sample>
export type MonitoringSnapshot = z.infer<typeof monitoringSchema>

// Nur technische Messwerte. Freitexte, Pfade, Modellnamen und lokale Prozessdaten bleiben im Browser.
export function monitoringReport(snapshot: MonitoringSnapshot, checks: MonitorCheck[], refreshFailed: boolean) {
  return JSON.stringify({
    format: 'safair-monitoring', version: 1, checkedAt: snapshot.checkedAt, refreshFailed,
    checks: checks.map(({ id, service, kind, critical, checkedAt, status, statusCode, latencyMs }) => ({
      id, service, kind, critical, checkedAt, status, statusCode, latencyMs, history: snapshot.history[id]
    }))
  }, null, 2)
}
