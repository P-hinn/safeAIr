import { describe, expect, it } from 'vitest'
import { monitoringReport, monitoringSchema, type MonitoringSnapshot } from '../app/utils/monitoring'

function measurement(): MonitoringSnapshot {
  const checkedAt = '2026-04-04T10:00:00Z'
  const health = { checkedAt, latencyMs: 20, status: 'up' as const }
  const inventory = { ...health, latencyMs: 35 }
  const other = { ...health, latencyMs: 5 }
  const provider = {
    id: 'provider-local', category: 'AI Provider', name: 'Lokaler Anbieter', service: 'chat',
    detail: 'Intern', sourceStatus: 'ready', status: 'available' as const
  }
  return {
    status: 'up', checkedAt, durationMs: 35,
    summary: {
      servicesUp: 2, servicesTotal: 2, endpointsUp: 3, endpointsTotal: 3, capabilitiesAvailable: 2,
      capabilitiesTotal: 2, averageLatencyMs: 20, uptimePercent: 75, activeIssues: 0
    },
    checks: [
      { ...health, id: 'chat', name: 'Health', service: 'chat', path: '/health', critical: true, kind: 'health', statusCode: 200 },
      { ...inventory, id: 'list', name: 'Katalog', service: 'chat', path: '/providers', critical: false, kind: 'inventory', statusCode: 200 },
      { ...other, id: 'pii', name: 'Health', service: 'pii', path: '/health', critical: true, kind: 'health', statusCode: 200 }
    ],
    services: [
      { ...health, id: 'chat', name: 'Chat', endpointsUp: 2, endpointsTotal: 2, capabilityIssues: 0, uptimePercent: 50 },
      { ...other, id: 'pii', name: 'PII', endpointsUp: 1, endpointsTotal: 1, capabilityIssues: 0, uptimePercent: 100 }
    ],
    capabilities: [provider, { ...provider, id: 'llm', category: 'AI Model', name: 'Privat', parentId: provider.id }],
    history: {
      chat: [{ ...health, status: 'down', checkedAt: '2026-04-04T09:59:30Z' }, health],
      list: [inventory], pii: [other]
    }
  }
}

describe('Messwerte im Monitoring', () => {
  it('unterscheidet die Verfügbarkeit des Dienstes und aller Endpunkte und exportiert nur die Auswahl', () => {
    const current = monitoringSchema.parse(measurement())
    const file = monitoringReport(current, current.checks.filter(check => check.service === 'chat'), false)
    const report = JSON.parse(file)
    expect(report.checks.map((item: { id: string }) => item.id)).toEqual(['chat', 'list'])
    expect(report.checks[0].history).toHaveLength(2)
    expect(file).not.toMatch(/pii|Privat|Intern|providers|health\//)
  })

  it.each<[string, (value: MonitoringSnapshot) => void]>([
    ['fehlender Anbieter', value => { value.capabilities[1]!.parentId = 'unbekannt' }],
    ['fehlende Zuordnung', value => { delete value.capabilities[1]!.parentId }],
    ['Zuordnung zu anderem Dienst', value => { value.capabilities[1]!.service = 'pii' }],
    ['Zuordnung zum Modell selbst', value => { value.capabilities[1]!.parentId = 'llm' }],
    ['Modell eines nicht eingerichteten Anbieters', value => {
      Object.assign(value.capabilities[0]!, { status: 'unconfigured', sourceStatus: 'not_configured' })
      value.summary.capabilitiesAvailable = 1
    }],
    ['Anbieter ohne gemeldetes Modell', value => {
      value.capabilities.pop()
      value.summary.capabilitiesAvailable = value.summary.capabilitiesTotal = 1
    }],
    ['mehrfach erfasstes Modell', value => {
      value.capabilities.push({ ...value.capabilities[1]!, id: 'anderer-name' })
      value.summary.capabilitiesAvailable = value.summary.capabilitiesTotal = 3
    }],
    ['fehlende Antwort trotz Erfolg', value => { value.checks[0]!.statusCode = null }],
    ['HTTP-Fehler trotz Erfolg', value => { value.checks[1]!.statusCode = 503 }],
    ['Dienst ohne Health-Prüfung', value => { value.checks[0]!.kind = 'api' }],
    ['fremde Messreihe', value => { value.history.alt = value.history.pii! }],
    ['abweichende Latenz', value => { value.services[0]!.latencyMs = 0 }],
    ['abweichende Verfügbarkeit', value => { value.services[0]!.uptimePercent = 100 }],
    ['falsche mittlere Latenz', value => { value.summary.averageLatencyMs = 5 }],
    ['falsche Verfügbarkeit aller Endpunkte', value => { value.summary.uptimePercent = 100 }]
  ])('verwirft widersprüchliche Messungen (%s)', (_, change) => {
    const value = measurement()
    change(value)
    expect(monitoringSchema.safeParse(value).success).toBe(false)
  })

  it('wertet einen ausgefallenen Katalog als Einschränkung bei weiterhin erreichbarem Dienst', () => {
    const value = measurement()
    value.capabilities = []
    value.status = value.services[0]!.status = 'degraded'
    value.services[0]!.endpointsUp = 1
    value.history.list![0]!.status = value.checks[1]!.status = 'down'
    value.checks[1]!.statusCode = 503
    Object.assign(value.summary, { capabilitiesTotal: 0, capabilitiesAvailable: 0, servicesUp: 1,
      endpointsUp: 2, activeIssues: 1, uptimePercent: 50 })
    expect(monitoringSchema.safeParse(value).success).toBe(true)
    value.services[0]!.status = 'down'
    expect(monitoringSchema.safeParse(value).success).toBe(false)
  })
})
