import { z } from 'zod'
import { checkEnvelope, checkedSpans, findingSchema } from './checks'
import { policySteps, traceStatus, type PolicyConfig } from './policy'

type PipelineRequest = { config: PolicyConfig; message: string } & (
  { mode: 'preview'; sample_reply: string | null } | { mode: 'chat'; historyLength: number }
)
type Step = typeof policySteps[number]['key']
const inputs = policySteps.filter(s => s.scope === 'prompt').map(s => s.key)
const outputs = policySteps.filter(s => s.scope === 'output').map(s => s.key)
const order = [...inputs, 'llm', ...outputs] as const
const historySteps = ['pii_history', 'guardrails_history', 'moderation_history']

const response = z.object({
  blocked: z.boolean(),
  blocked_step: z.string().nullable(),
  blocked_reason: z.enum(['rule', 'check_error', 'model_error']).nullable().optional(),
  processed_prompt: z.string(),
  reply: z.string(),
  trace: z.array(z.object({
    step: z.string(),
    status: z.enum(Object.keys(traceStatus) as (keyof typeof traceStatus)[]),
    detail: z.string(),
    duration_ms: z.number().int().nonnegative(),
    data: z.object({ findings: z.array(findingSchema).optional() })
  })).min(1)
})
type PipelineResponse = z.infer<typeof response>
type Entry = PipelineResponse['trace'][number]

function matchesCheck(result: PipelineResponse, config: PolicyConfig, entry: Entry, key: Step, hasText = true) {
  const rule = config[key]
  const { status, data } = entry
  const blockedByRule = status === 'blocked' && result.blocked_reason === 'rule'
  const hasFindings = 'mode' in rule && (blockedByRule || status === 'modified')
  if (Boolean(data.findings?.length) !== hasFindings) return false
  if (!hasText || !rule.enabled) return status === 'skipped'
  if (status === 'ok') return true
  if (status === 'error') return !config.fail_closed
  if (status === 'blocked' && result.blocked_reason === 'check_error') return config.fail_closed
  if ('mode' in rule) return rule.mode === 'block' ? blockedByRule : status === 'modified'
  return rule.action === 'block' ? blockedByRule : status === 'warned'
}

// Unauffällige Verläufe haben nur eine Zusammenfassung. Bei Auffälligkeiten
// kommen die PII-Meldungen pro Nachricht vor den beiden Gesamtprüfungen.
function matchesHistory(result: PipelineResponse, entries: Entry[], request: PipelineRequest) {
  if (request.mode !== 'chat' || !request.historyLength) return !entries.length
  if (!entries.length) return false
  if (entries[0]!.step === 'history') {
    const checked = inputs.some(key => request.config[key].enabled)
    return entries.length === 1 && entries[0]!.status === (checked ? 'ok' : 'skipped')
  }
  let previous = -1
  for (const [index, entry] of entries.entries()) {
    const phase = historySteps.indexOf(entry.step)
    const key = inputs[phase]
    if (!key || phase < previous || (phase === previous && phase !== 0)) return false
    if (phase === 0 && index >= request.historyLength) return false
    if (entry.status === 'ok' || entry.status === 'skipped' || !matchesCheck(result, request.config, entry, key)) return false
    previous = phase
  }
  return true
}

function matchesRequest(result: PipelineResponse, request: PipelineRequest) {
  const { trace, blocked, blocked_step, blocked_reason, processed_prompt, reply } = result
  const last = trace.at(-1)
  if (!last) return false
  if (blocked !== Boolean(blocked_reason) || blocked_step !== (blocked ? last.step : null)) return false
  for (const entry of trace) {
    const stop = entry.status === 'blocked' || (entry.step === 'llm' && entry.status === 'error')
    if (stop !== (blocked && entry === last)) return false
  }

  let first = 0
  while (first < trace.length && (trace[first]!.step === 'history' || historySteps.includes(trace[first]!.step))) first++
  if (!matchesHistory(result, trace.slice(0, first), request)) return false
  const steps = trace.slice(first)
  if (!blocked && steps.length !== order.length) return false
  const hasOutput = request.mode === 'chat' || request.sample_reply !== null
  for (const [index, entry] of steps.entries()) {
    const key = order[index]
    if (!key || entry.step !== key) return false
    if (key === 'llm') {
      const expected = request.mode === 'preview' ? 'skipped' : blocked_reason === 'model_error' ? 'error' : 'ok'
      if (entry.status !== expected || (blocked && last === entry && expected !== 'error')) return false
    } else {
      if (!matchesCheck(result, request.config, entry, key, hasOutput || index < inputs.length)) return false
    }
  }

  // Erst nach allen Eingangsprüfungen gibt der Dienst einen Text zurück.
  const reachedModel = steps.length > inputs.length
  if (!reachedModel && processed_prompt !== '') return false
  const prompt = steps[0]
  if (prompt && checkedSpans(prompt.data.findings ?? [], request.message, reachedModel ? processed_prompt : undefined) === undefined) return false
  if (blocked) return true
  if (hasOutput && !reply.trim()) return false
  const sample = request.mode === 'preview' ? request.sample_reply ?? '' : undefined
  return checkedSpans(last.data.findings ?? [], sample, reply) !== undefined
}

export function parsePipelineResult(input: unknown, request: PipelineRequest) {
  checkEnvelope.parse(input)
  const { trace, ...rest } = response.refine(result => matchesRequest(result, request)).parse(input)
  // Nach dem Abgleich weder Fundstellen noch sonstige Rohdaten im Chat halten.
  return { ...rest, trace: trace.map(({ step, status, detail, duration_ms }) => ({ step, status, detail, duration_ms })) }
}

export type PipelineResult = ReturnType<typeof parsePipelineResult>
