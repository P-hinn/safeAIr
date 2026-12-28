import { z } from 'zod'

export type CheckKind = 'pii' | 'guardrails' | 'moderation'

const offset = z.number().int().nonnegative()
const score = z.number().min(0).max(1)
const label = z.string().regex(/\S/)
const noError = z.object({ error: z.null().optional() })
export const checkEnvelope = noError.extend({ detail: noError.nullish() })
export const findingSchema = z.object({ entity_type: label, score, start: offset, end: offset })
  .refine(finding => finding.start < finding.end)
const analyses = {
  pii: z.object({
    engine: label, language: label, anonymized_text: z.string().optional(), span_count: offset.optional(),
    findings: z.array(findingSchema.safeExtend({ text: z.string().min(1) }))
  }),
  guardrails: z.object({
    valid: z.boolean(), engine: label, risk_score: score,
    triggered: z.array(z.object({
      category: label, rule: label, score: z.number().min(-1).max(1).optional(),
      start: offset.optional(), end: offset.optional()
    }).refine(({ start, end }) => start === undefined ? end === undefined : end !== undefined && start < end))
  }).refine(result => !result.valid || !result.triggered.length),
  moderation: z.object({
    safe: z.boolean(), model: label, categories: z.array(z.object({ code: label, label }))
  }).refine(result => !result.safe || !result.categories.length)
}

type Finding = z.infer<typeof findingSchema> & { text?: string }

// Die Einzelprüfung liefert Treffertexte, das Prüfprotokoll nur Positionen.
// Spannen und Ersetzungen in beiden Fällen nach denselben Regeln abgleichen.
export function checkedSpans(findings: Finding[], source?: string, masked?: string) {
  if (source !== undefined && masked !== undefined && Boolean(findings.length) !== (source !== masked)) return
  if (!findings.length) return 0
  findings.sort((a, b) => a.start - b.start || b.end - a.end || b.score - a.score)
  // Alle Fundstellen zählen Unicode-Codepunkte, auch bei Emojis.
  const original = source !== undefined ? Array.from(source) : undefined
  const output = masked !== undefined && !original ? Array.from(masked) : undefined
  const parts: string[] = []
  let spans = 0
  let end = 0
  let position = 0
  for (const item of findings) {
    if (original && (item.end > original.length || (item.text !== undefined && original.slice(item.start, item.end).join('') !== item.text))) return
    if (item.start >= end) {
      spans++
      if (masked !== undefined) {
        const marker = '<' + item.entity_type + '>'
        if (original) parts.push(original.slice(end, item.start).join(''), marker)
        else if (output) {
          // Die unmaskierte Modellantwort verlässt den Orchestrator nicht.
          position += item.start - end
          const next = position + Array.from(marker).length
          if (output.slice(position, next).join('') !== marker) return
          position = next
        }
      }
    }
    end = Math.max(end, item.end)
  }
  if (original && masked !== undefined) {
    parts.push(original.slice(end).join(''))
    if (parts.join('') !== masked) return
  }
  return spans
}

interface CheckRequest { text: string; engine?: string; language?: string }

export function parseCheck(kind: CheckKind, input: unknown, anonymize = false, request?: CheckRequest) {
  checkEnvelope.parse(input)
  const result = analyses[kind].parse(input)
  if ('engine' in result && request?.engine && request.engine !== result.engine) throw new Error('Anderer Prüfdienst')
  if ('triggered' in result && request && result.triggered.some(rule => rule.end !== undefined)) {
    const length = Array.from(request.text).length
    if (result.triggered.some(rule => rule.end !== undefined && rule.end > length)) throw new Error('Regel außerhalb des Texts')
  }
  if ('findings' in result) {
    if (request?.language && request.language !== result.language) throw new Error('Andere Sprache')
    if (!anonymize && result.anonymized_text !== undefined) throw new Error('Unerwartete Maskierung')
    if (anonymize && !result.anonymized_text?.trim()) throw new Error('Maskierte Ausgabe fehlt')
    const spans = checkedSpans(result.findings, request?.text, result.anonymized_text)
    if (spans === undefined) throw new Error('Fundstellen oder Maskierung passen nicht zum Text')
    if (result.span_count !== undefined && spans !== result.span_count) throw new Error('Widersprüchliche Trefferanzahl')
    result.span_count = spans
  }
  return result
}

export type CheckResult = ReturnType<typeof parseCheck>

export function checkSummary(result: CheckResult) {
  if ('findings' in result) {
    const count = result.span_count ?? result.findings.length
    const overlaps = count < result.findings.length
    return {
      warn: result.findings.length > 0,
      text: overlaps
        ? result.findings.length + ' Erkennungen an ' + (count === 1 ? 'einer Textstelle' : count + ' Textstellen')
        : count === 0 ? 'Keine personenbezogenen Daten erkannt' : count === 1 ? 'Eine Fundstelle erkannt' : count + ' Fundstellen erkannt'
    }
  }
  if ('triggered' in result) {
    return { warn: !result.valid, text: result.valid ? 'Keine Regel ausgelöst' : 'Auffälligkeit erkannt' }
  }
  return { warn: !result.safe, text: result.safe ? 'Als unbedenklich eingestuft' : 'Als bedenklich eingestuft' }
}

export function checkDetails(result: CheckResult) {
  if ('findings' in result) {
    return JSON.stringify({
      engine: result.engine, language: result.language, span_count: result.span_count,
      findings: result.findings.map(({ entity_type, score, start, end }) => ({ entity_type, score, start, end }))
    }, null, 2)
  }
  return JSON.stringify(result, null, 2)
}

const findingLabels: Record<string, string> = {
  EMAIL_ADDRESS: 'E-Mail-Adresse', EMAIL: 'E-Mail-Adresse', PHONE_NUMBER: 'Telefonnummer',
  PHONE: 'Telefonnummer', PERSON: 'Person', NAME: 'Name', CREDIT_CARD: 'Kreditkarte',
  LOCATION: 'Ort', DATE_TIME: 'Datum oder Uhrzeit', IP_ADDRESS: 'IP-Adresse', IBAN_CODE: 'IBAN',
  ORGANIZATION: 'Organisation', URL: 'Webadresse',
  password_assignment: 'Mögliches Passwort oder Token', private_key_block: 'Privater Schlüssel',
  ignore_instructions: 'Anweisungen ignorieren (Englisch)', ignore_instructions_de: 'Anweisungen ignorieren (Deutsch)',
  reveal_system_prompt: 'Systemanweisung offenlegen', role_override: 'Rolle überschreiben',
  jailbreak_marker: 'Hinweis auf eine Schutzumgehung',
  api_key: 'Möglicher API-Schlüssel', prompt_injection: 'Manipulationsversuch', secrets: 'Vertrauliche Daten'
}

export function findingLabel(value: string) {
  return Object.hasOwn(findingLabels, value) ? findingLabels[value]! : value.replaceAll('_', ' ')
}
