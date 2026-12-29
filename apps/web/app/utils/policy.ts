import { z } from 'zod'
import type { PipelineResult } from './pipeline'
import { choiceLabels } from './choiceLabels'
import { comparePreviews } from './policyComparison'
import { codePointLength, isSingleLine, MAX_MESSAGE_CHARS } from './messageText'

export const providerName = z.enum(['ollama', 'openai', 'anthropic', 'local'])
export type ProviderName = z.infer<typeof providerName>
export interface ChatTarget { provider: ProviderName; model?: string }
function policyField(limit: number) {
  return z.string().trim().min(1).max(limit).refine(isSingleLine)
}
export const modelNameSchema = policyField(200)
export const policyNameSchema = policyField(120)
const providerInfo = z.object({
  name: providerName, title: z.string().trim().min(1), detail: z.string(),
  models: z.array(modelNameSchema),
  status: z.enum(['ready', 'manual', 'error', 'not_configured'])
}).refine(({ status, models }) => new Set(models).size === models.length && (status === 'ready') === (models.length > 0))
export type ProviderInfo = z.infer<typeof providerInfo>
export const providerInventorySchema = z.object({
  providers: z.array(providerInfo).min(1).refine(items => new Set(items.map(item => item.name)).size === items.length)
})

const engine = policyField(80)
const pii = z.strictObject({ enabled: z.boolean(), engine, mode: z.enum(['anonymize', 'block']) })
const moderation = z.strictObject({ enabled: z.boolean(), action: z.enum(['block', 'warn']) })
const guardrails = moderation.extend({ engine })
const configSchema = z.strictObject({
  fail_closed: z.boolean(),
  language: z.enum(['de', 'en', 'es']),
  llm: z.strictObject({ provider: providerName, model: modelNameSchema }),
  pii_prompt: pii,
  guardrails_prompt: guardrails,
  moderation_prompt: moderation,
  guardrails_output: guardrails,
  moderation_output: moderation,
  pii_output: pii
})
export type PolicyConfig = z.infer<typeof configSchema>

// Ältere Server liefern nur gespeicherte Einstellungen. Prüfe deren Form vor
// dem Ergänzen von Vorgaben, damit ein Tippfehler keine Regel verschwinden lässt.
const storedPii = pii.partial({ engine: true, mode: true }).optional()
const storedGuardrails = guardrails.partial({ engine: true, action: true }).optional()
const storedModeration = moderation.partial({ action: true }).optional()
const storedConfig = z.strictObject({
  fail_closed: configSchema.shape.fail_closed.optional(),
  language: configSchema.shape.language.optional(),
  llm: configSchema.shape.llm.partial().optional(),
  pii_prompt: storedPii, guardrails_prompt: storedGuardrails, moderation_prompt: storedModeration,
  pii_output: storedPii, guardrails_output: storedGuardrails, moderation_output: storedModeration
}).refine(value => Object.keys(value).length > 0)

const policyIdentity = z.object({
  id: z.string().trim().min(1), name: z.string().min(1), builtin: z.boolean(),
  revision: z.number().int().positive().optional()
})
export type PolicyIdentity = z.infer<typeof policyIdentity>

// Für Suche und Anzeige zählen auch gesperrte Policies. Zum Ausführen
// und neu Zuordnen dürfen nur die gültigen Regeln angeboten werden.
export function flowPolicyIndex(policies: PolicyIdentity[], blocked: PolicyIdentity[] = []) {
  const valid = choiceLabels([...policies, ...blocked], policy => policy.name)
  const invalid = new Map<string, string>()
  for (const { id } of blocked) {
    invalid.set(id, valid.get(id)!)
    valid.delete(id)
  }
  return { valid, invalid }
}
export type FlowPolicyIndex = ReturnType<typeof flowPolicyIndex>

export const storedPolicySchema = policyIdentity.extend({
  config: storedConfig.transform(input => policyConfig(input))
})
export type Policy = z.infer<typeof storedPolicySchema>
const summaryPolicy = policyIdentity.required().strict()
const inventory = z.object({
  policies: z.array(storedPolicySchema),
  // Für gesperrte Altdaten nur die Metadaten übernehmen. Eine möglicherweise
  // enthaltene defekte Konfiguration darf weder geladen noch ausgeführt werden.
  invalid_policies: z.array(policyIdentity.required()).default([])
})
function distinctIds({ policies, invalid_policies }: { policies: PolicyIdentity[]; invalid_policies: PolicyIdentity[] }) {
  const ids = [...policies, ...invalid_policies].map(policy => policy.id)
  return ids.length > 0 && new Set(ids).size === ids.length
}
export const policyInventorySchema = inventory.refine(distinctIds)
// Während eines gestaffelten Updates kann der Server die Ansicht noch
// ignorieren. Eine vollständige Antwort wie bisher prüfen und einkürzen.
export const policySummarySchema = inventory.extend({
  policies: z.array(z.union([summaryPolicy, storedPolicySchema.transform(({ config: _config, ...identity }) => identity)])),
  invalid_policies: z.array(summaryPolicy).default([])
}).refine(distinctIds)

const policyFile = z.strictObject({
  format: z.literal('safair-policy'),
  version: z.literal(1),
  name: policyNameSchema,
  config: configSchema
})

export function policyCopyName(name: string) {
  const suffix = ' (Kopie)'
  return Array.from(name).slice(0, 120 - suffix.length).join('').trimEnd() + suffix
}

export function serializePolicy({ name, config }: Policy) {
  return JSON.stringify(policyFile.parse({ format: 'safair-policy', version: 1, name, config }), null, 2)
}

export function parsePolicyFile(text: string): Policy {
  let input: unknown
  try { input = JSON.parse(text.replace(/^\uFEFF/, '')) } catch {
    throw new Error('Die Datei enthält kein gültiges JSON.')
  }
  const result = policyFile.safeParse(input)
  if (!result.success) {
    // Keine Dateiinhalte oder unbekannten Feldnamen in Fehlermeldungen ausgeben.
    const format = (input as { format?: unknown } | null)?.format
    if (format === 'safair-policy-suite') throw new Error('Das ist eine Testreihe. Wähle im Playground „Testreihe öffnen“.')
    if (format === 'safair-process-map') throw new Error('Das ist eine Kartensicherung. Wähle auf der Prozesskarte „Wiederherstellen“.')
    const path = result.error.issues[0]?.path
    const hint = path?.[0] === 'name' ? 'Der Name muss einzeilig sein und 1 bis 120 Zeichen enthalten.'
      : path?.[2] === 'model' ? 'Die Modell-ID muss einzeilig sein und 1 bis 200 Zeichen enthalten.'
      : path?.[2] === 'engine' ? 'Die Prüfdienst-ID muss einzeilig sein und 1 bis 80 Zeichen enthalten.'
      : 'Wähle eine über „JSON exportieren“ gespeicherte Vorlage.'
    throw new Error('Die Datei enthält keine gültige safAIr-Policy. ' + hint)
  }
  const { name, config } = result.data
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
export function policyConfig(input?: z.infer<typeof storedConfig>): PolicyConfig {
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

export function policySettings(config: PolicyConfig, comparison?: PolicyConfig) {
  function row(label: string, value: (policy: PolicyConfig) => string) {
    const current = value(config)
    const other = comparison && value(comparison)
    return { label, current, other, different: other !== undefined && current !== other }
  }
  return [
    ...policySteps.map(({ key, scope, label }) => row(
      (scope === 'prompt' ? 'Eingabe' : 'Antwort') + ' · ' + label,
      policy => {
        const check = policy[key]
        if (!check.enabled) return 'Aus'
        const engine = 'engine' in check ? check.engine : 'Llama Guard über Ollama'
        const action = 'mode' in check ? check.mode : check.action
        return engine + ' · ' + ({ block: 'Blockieren', warn: 'Warnen', anonymize: 'Maskieren' })[action]
      }
    )),
    row('Sprache für PII', policy => ({ de: 'Deutsch', en: 'Englisch', es: 'Spanisch' })[policy.language]),
    row('Bei Prüffehlern', policy => policy.fail_closed ? 'Blockieren' : 'Fortfahren'),
    row('Vorgabe für den Chat', policy => policy.llm.provider + ' / ' + policy.llm.model)
  ]
}

export function policySearchText(policy: Policy) {
  const { llm } = policy.config
  const fields = [policy.name, policy.id, llm.provider, llm.model]
  for (const step of activeSteps(policy.config)) {
    const setting = policy.config[step.key]
    fields.push(step.label, step.key.split('_')[0]!, 'engine' in setting ? setting.engine : 'llama-guard')
  }
  return fields.join(' ').toLowerCase()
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
  return Object.hasOwn(traceLabels, key) ? traceLabels[key]! : key
}

export interface ChatTurn {
  message: string
  result: PipelineResult
  isolated?: boolean
  omitted?: boolean
  historyTurns?: number[]
}

export function failedPiiCheck(result: PipelineResult) {
  return result.trace.some(({ step, status }) => status === 'error' && (step === 'pii_prompt' || step === 'pii_output'))
}

export function chatContext(turns: ChatTurn[]) {
  // Zuerst das Fenster bestimmen, danach die Auswahl anwenden. Beim Abwählen
  // darf kein älterer, vorher unsichtbarer Text in die nächste Anfrage rücken.
  const choices: { number: number; prompt: string; reply: string; selected: boolean; length: number }[] = []
  let length = 0
  let limited = false
  for (let index = turns.length - 1; index >= 0 && choices.length < 25; index--) {
    const { result, isolated, omitted } = turns[index]!
    if (isolated || result.blocked || failedPiiCheck(result)) continue
    const { processed_prompt: prompt, reply } = result
    // Der Orchestrator trennt alle Nachrichten mit zwei Zeilenumbrüchen.
    const pairLength = codePointLength(prompt) + codePointLength(reply) + 2
    length += pairLength + (choices.length ? 2 : 0)
    if (length > MAX_MESSAGE_CHARS) {
      limited = true
      break
    }
    choices.unshift({ number: index + 1, prompt, reply, selected: !omitted, length: pairLength })
  }
  const messages: { role: 'user' | 'assistant'; content: string }[] = []
  const numbers: number[] = []
  let characters = 0
  for (const pair of choices) {
    if (!pair.selected) continue
    characters += pair.length + (numbers.length ? 2 : 0)
    numbers.push(pair.number)
    messages.push({ role: 'user', content: pair.prompt }, { role: 'assistant', content: pair.reply })
  }
  return { choices, numbers, messages, characters, limited }
}

export function verdict(result: PipelineResult) {
  if (result.blocked) {
    if (result.blocked_reason === 'check_error') return { level: 'error', text: 'Wegen Prüffehler blockiert · ' + stepLabel(result.blocked_step!) }
    return result.blocked_step === 'llm'
      ? { level: 'error', text: 'Modellaufruf fehlgeschlagen' }
      : { level: 'error', text: 'Blockiert · ' + stepLabel(result.blocked_step ?? '') }
  }
  const checks = result.trace.filter(entry => entry.step !== 'llm' && entry.status !== 'skipped')
  if (!checks.length) return { level: 'warn', text: 'Ohne Prüfung durchgelassen' }
  if (checks.some(entry => entry.status === 'error')) return { level: 'warn', text: 'Durchgelassen trotz Prüffehler' }
  if (checks.some(entry => entry.status === 'warned')) return { level: 'warn', text: 'Durchgelassen mit Warnung' }
  if (!checks.some(entry => entry.step.endsWith('_prompt'))) {
    return { level: 'warn', text: 'Eingabe ohne Prüfung durchgelassen' }
  }
  if (result.reply && !checks.some(entry => entry.step.endsWith('_output'))) {
    return { level: 'warn', text: 'Antwort ohne Prüfung durchgelassen' }
  }
  if (checks.some(entry => entry.status === 'modified')) return { level: 'ok', text: 'Maskiert und durchgelassen' }
  return { level: 'ok', text: 'Prüfungen bestanden' }
}

export interface PreviewRun {
  policy: Policy
  result?: PipelineResult
  error?: string
}

// Absichtlich keine Eingaben, Antworten, Rohdaten oder Freitext-Fehlermeldungen.
function reportResult(result?: PipelineResult) {
  return {
    status: result ? verdict(result).text : 'Anfrage fehlgeschlagen',
    blocked_reason: result?.blocked_reason ?? undefined,
    trace: result?.trace.map(({ step, status, duration_ms }) => ({ step, status, duration_ms }))
  }
}

export function reportEntry({ policy, result }: PreviewRun) {
  return {
    id: policy.id || undefined, name: policy.name, revision: policy.revision, draft: !policy.id,
    ...reportResult(result)
  }
}

export function chatReport(policy: Policy, provider: ProviderName, turns: ChatTurn[], exportedAt: string) {
  return JSON.stringify({
    format: 'safair-chat-report', version: 1, exportedAt,
    policy: { id: policy.id, revision: policy.revision }, provider,
    turns: turns.map(({ result, isolated, historyTurns }, index) => ({
      number: index + 1, isolated: Boolean(isolated), historyPairs: historyTurns?.length, historyTurns,
      blocked: result.blocked,
      blocked_step: result.blocked_step ?? undefined, ...reportResult(result)
    }))
  }, null, 2)
}

export function traceReport(runs: PreviewRun[], testedAt: string) {
  return JSON.stringify({ testedAt, policies: runs.map(reportEntry), comparison: comparePreviews(runs) }, null, 2)
}
