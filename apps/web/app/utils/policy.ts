import { z } from 'zod'

const providerName = z.enum(['ollama', 'openai', 'anthropic'])
export type ProviderName = z.infer<typeof providerName>
const providerInfo = z.object({
  name: providerName, title: z.string().min(1), detail: z.string(), models: z.array(z.string().min(1)),
  status: z.enum(['ready', 'manual', 'error', 'not_configured'])
})
export type ProviderInfo = z.infer<typeof providerInfo>
export const providerInventorySchema = z.object({
  providers: z.array(providerInfo).min(1).refine(items => new Set(items.map(item => item.name)).size === items.length)
})

const engine = z.string().trim().min(1).max(80)
const pii = z.strictObject({ enabled: z.boolean(), engine, mode: z.enum(['anonymize', 'block']) })
const moderation = z.strictObject({ enabled: z.boolean(), action: z.enum(['block', 'warn']) })
const guardrails = moderation.extend({ engine })
const configSchema = z.strictObject({
  fail_closed: z.boolean(),
  language: z.enum(['de', 'en', 'es']),
  llm: z.strictObject({ provider: providerName, model: z.string().trim().min(1).max(200) }),
  pii_prompt: pii,
  guardrails_prompt: guardrails,
  moderation_prompt: moderation,
  guardrails_output: guardrails,
  moderation_output: moderation,
  pii_output: pii
})
export type PolicyConfig = z.infer<typeof configSchema>

export const storedPolicySchema = z.object({
  id: z.string().trim().min(1), name: z.string().min(1), builtin: z.boolean(),
  revision: z.number().int().positive().optional(),
  config: z.record(z.string(), z.unknown()).transform(input => policyConfig(input)).pipe(configSchema)
})
export type Policy = z.infer<typeof storedPolicySchema>
export const policyInventorySchema = z.object({
  policies: z.array(storedPolicySchema).min(1).refine(items => new Set(items.map(item => item.id)).size === items.length)
})

const policyFile = z.strictObject({
  format: z.literal('safair-policy'),
  version: z.literal(1),
  name: z.string().trim().min(1).max(120),
  config: configSchema
})

export function serializePolicy({ name, config }: Policy) {
  return JSON.stringify(policyFile.parse({ format: 'safair-policy', version: 1, name, config }), null, 2)
}

export function parsePolicyFile(text: string): Policy {
  const { name, config } = policyFile.parse(JSON.parse(text.replace(/^\uFEFF/, '')))
  // Dateien sind Vorlagen. Sie dürfen keine serverseitige Policy auswählen oder ersetzen.
  return { id: '', builtin: false, name, config }
}

export const policySteps = [
  { key: 'pii_prompt', label: 'Personenbezogene Daten', scope: 'prompt' },
  { key: 'guardrails_prompt', label: 'Guardrails', scope: 'prompt' },
  { key: 'moderation_prompt', label: 'Moderation', scope: 'prompt' },
  { key: 'guardrails_output', label: 'Guardrails', scope: 'output' },
  { key: 'moderation_output', label: 'Moderation', scope: 'output' },
  { key: 'pii_output', label: 'Personenbezogene Daten', scope: 'output' }
] as const

// Ältere Policies enthalten teilweise nur die aktivierten Prüfungen.
export function policyConfig(input?: Partial<PolicyConfig>): PolicyConfig {
  return {
    fail_closed: input?.fail_closed ?? false,
    language: input?.language ?? 'de',
    llm: { provider: 'ollama', model: 'llama3.2', ...input?.llm },
    pii_prompt: { enabled: !input, engine: 'presidio', mode: 'anonymize', ...input?.pii_prompt },
    guardrails_prompt: { enabled: !input, engine: 'heuristic', action: input ? 'warn' : 'block', ...input?.guardrails_prompt },
    moderation_prompt: { enabled: false, action: 'warn', ...input?.moderation_prompt },
    guardrails_output: { enabled: !input, engine: 'heuristic', action: 'warn', ...input?.guardrails_output },
    moderation_output: { enabled: false, action: 'warn', ...input?.moderation_output },
    pii_output: { enabled: false, engine: 'presidio', mode: 'anonymize', ...input?.pii_output }
  }
}

export function activeSteps(config: PolicyConfig, scope?: 'prompt' | 'output') {
  return policySteps.filter(step => (!scope || scope === step.scope) && config[step.key]?.enabled)
}

export function providerUsable(provider?: ProviderInfo) {
  return provider?.status === 'ready' || provider?.status === 'manual'
}

export const traceStatus = {
  ok: 'Geprüft', modified: 'Maskiert', warned: 'Warnung',
  blocked: 'Blockiert', error: 'Fehler', skipped: 'Übersprungen'
}
const traceLabels: Record<string, string> = {
  history: 'Verlauf', pii_history: 'Verlauf · PII', guardrails_history: 'Verlauf · Guardrails',
  moderation_history: 'Verlauf · Moderation', llm: 'Chat-Modell',
  pii_prompt: 'Eingabe · PII', guardrails_prompt: 'Eingabe · Guardrails', moderation_prompt: 'Eingabe · Moderation',
  pii_output: 'Antwort · PII', guardrails_output: 'Antwort · Guardrails', moderation_output: 'Antwort · Moderation'
}
export function stepLabel(key: string) {
  return traceLabels[key] ?? key
}

const step = z.enum(Object.keys(traceLabels))
const pipelineSchema = z.object({
  blocked: z.boolean(),
  blocked_step: step.nullable(),
  processed_prompt: z.string(),
  reply: z.string(),
  trace: z.array(z.object({
    step,
    status: z.enum(Object.keys(traceStatus) as (keyof typeof traceStatus)[]),
    detail: z.string(),
    duration_ms: z.number().nonnegative()
  })).min(1)
}).refine(result => result.blocked === (result.blocked_step !== null)
  && (result.blocked || !result.trace.some(entry => entry.status === 'blocked')))

export type PipelineResult = z.infer<typeof pipelineSchema>

export function parsePipelineResult(input: unknown, mode: 'chat' | 'preview') {
  const result = pipelineSchema.parse(input)
  if (mode === 'chat' && !result.blocked && (!result.processed_prompt.trim() || !result.reply.trim())) {
    throw new Error('Unvollständige Chat-Antwort')
  }
  return result
}

export interface ChatTurn {
  message: string
  result: PipelineResult
}

export function chatHistory(turns: ChatTurn[]) {
  // Vollständige Paare aus freigegebenen, bereits bearbeiteten Nachrichten.
  const history: { role: 'user' | 'assistant'; content: string }[] = []
  let length = 0
  for (let index = turns.length - 1; index >= 0 && history.length < 50; index--) {
    const { result } = turns[index]!
    if (result.blocked) continue
    // Der Orchestrator prüft den Verlauf mit zwei Zeilenumbrüchen zwischen Nachrichten.
    length += result.processed_prompt.length + result.reply.length + (history.length ? 4 : 2)
    if (length > 100_000) break
    history.unshift(
      { role: 'user', content: result.processed_prompt },
      { role: 'assistant', content: result.reply }
    )
  }
  return history
}

export function verdict(result: PipelineResult) {
  if (result.blocked) {
    return result.blocked_step === 'llm'
      ? { level: 'error', text: 'Modellaufruf fehlgeschlagen' }
      : { level: 'error', text: 'Blockiert · ' + stepLabel(result.blocked_step ?? '') }
  }
  const checks = result.trace.filter(entry => entry.step !== 'llm' && entry.status !== 'skipped')
  if (!checks.length) return { level: 'warn', text: 'Ohne Prüfung durchgelassen' }
  if (checks.some(entry => entry.status === 'error')) return { level: 'warn', text: 'Durchgelassen trotz Prüffehler' }
  if (checks.some(entry => entry.status === 'warned')) return { level: 'warn', text: 'Durchgelassen mit Warnung' }
  if (checks.some(entry => entry.status === 'modified')) return { level: 'ok', text: 'Maskiert und durchgelassen' }
  return { level: 'ok', text: 'Prüfungen bestanden' }
}

export interface PreviewRun {
  policy: Policy
  result?: PipelineResult
  error?: string
}

export function traceReport(runs: PreviewRun[], testedAt: string) {
  // Absichtlich keine Eingaben, Antworten, Rohdaten oder Freitext-Fehlermeldungen.
  return JSON.stringify({
    testedAt,
    policies: runs.map(({ policy, result }) => ({
      id: policy.id || undefined, name: policy.name, revision: policy.revision, draft: !policy.id,
      status: result ? verdict(result).text : 'Anfrage fehlgeschlagen',
      trace: result?.trace.map(({ step, status, duration_ms }) => ({ step, status, duration_ms }))
    }))
  }, null, 2)
}
