import { z } from 'zod'

const count = z.number().int().nonnegative()
const percent = z.number().min(0).max(100)
const id = z.string().min(1)
const date = z.string().refine(value => Number.isFinite(Date.parse(value)))
const status = z.enum(['up', 'degraded', 'down'])
const capabilityStatus = z.enum(['available', 'manual', 'unconfigured', 'unavailable', 'issue'])
const sample = z.object({ checkedAt: date, status, latencyMs: count })
const check = sample.extend({
  id, name: id, service: id, path: id, kind: z.enum(['health', 'inventory', 'api']),
  critical: z.boolean(), statusCode: z.number().int().nullable(), error: z.string().optional()
})

export const monitoringSchema = z.object({
  status, checkedAt: date, durationMs: count,
  checks: z.array(check).min(1),
  services: z.array(z.object({
    id, name: id, status, latencyMs: count, endpointsUp: count, endpointsTotal: count,
    capabilityIssues: count, uptimePercent: percent
  })).min(1),
  capabilities: z.array(z.object({
    id, name: id, service: id, category: id, status: capabilityStatus, sourceStatus: id,
    detail: z.string(), parentId: id.optional()
  })),
  history: z.record(id, z.array(sample)),
  summary: z.object({
    servicesUp: count, servicesTotal: count, endpointsUp: count, endpointsTotal: count,
    capabilitiesAvailable: count, capabilitiesTotal: count, averageLatencyMs: count,
    uptimePercent: percent, activeIssues: count
  })
}).refine(({ summary, services, checks, capabilities }) =>
  summary.servicesTotal === services.length && summary.servicesUp <= services.length
  && summary.endpointsTotal === checks.length && summary.endpointsUp <= checks.length
  && summary.capabilitiesTotal === capabilities.length && summary.capabilitiesAvailable <= capabilities.length
)

export type MonitorStatus = z.infer<typeof status>
export type CapabilityStatus = z.infer<typeof capabilityStatus>
export type MonitorCheck = z.infer<typeof check>
export type HistorySample = z.infer<typeof sample>
export type MonitoringSnapshot = z.infer<typeof monitoringSchema>
