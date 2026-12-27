import { z } from 'zod'

export type CheckKind = 'pii' | 'guardrails' | 'moderation'

const offset = z.number().int().nonnegative()
const score = z.number().min(0).max(1)
const analyses = {
  pii: z.object({
    engine: z.string(), language: z.string(), anonymized_text: z.string().optional(), span_count: offset.optional(),
    findings: z.array(z.object({ entity_type: z.string(), score, text: z.string(), start: offset, end: offset }))
  }),
  guardrails: z.object({
    valid: z.boolean(), engine: z.string(), risk_score: score,
    triggered: z.array(z.object({
      category: z.string(), rule: z.string(), score: z.number().optional(), start: offset.optional(), end: offset.optional()
    }))
  }),
  moderation: z.object({
    safe: z.boolean(), model: z.string(), categories: z.array(z.object({ code: z.string(), label: z.string() }))
  })
}

export function parseCheck(kind: CheckKind, input: unknown, anonymize = false) {
  const result = analyses[kind].parse(input)
  if ('findings' in result) {
    if (anonymize && result.anonymized_text === undefined) throw new Error('Maskierte Ausgabe fehlt')
    result.findings.sort((a, b) => a.start - b.start || b.end - a.end)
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

export function findingLabel(value: string) {
  const labels: Record<string, string> = {
    EMAIL_ADDRESS: 'E-Mail-Adresse', EMAIL: 'E-Mail-Adresse', PHONE_NUMBER: 'Telefonnummer',
    PHONE: 'Telefonnummer', PERSON: 'Person', NAME: 'Name', CREDIT_CARD: 'Kreditkarte',
    LOCATION: 'Ort', DATE_TIME: 'Datum oder Uhrzeit', IP_ADDRESS: 'IP-Adresse', IBAN_CODE: 'IBAN',
    ORGANIZATION: 'Organisation', URL: 'Webadresse',
    password_assignment: 'Mögliches Passwort oder Token', private_key_block: 'Privater Schlüssel',
    api_key: 'Möglicher API-Schlüssel', prompt_injection: 'Manipulationsversuch', secrets: 'Vertrauliche Daten'
  }
  return labels[value] ?? value.replaceAll('_', ' ')
}
