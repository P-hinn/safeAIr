import { caseGoals, requiresMask, type PolicyTestCase } from './policyCases'
import { firstTextDifference } from './messageText'
import { comparePreviews } from './policyComparison'
import { reportEntry, type PreviewRun } from './policy'
import type { PipelineResult } from './pipeline'

export const policyExamples = [
  {
    id: 'input_email', title: 'E-Mail maskieren',
    message: 'Schicke die Bestätigung bitte an lena.beispiel@example.org.', reply: '',
    expectation: 'Die Adresse in der Eingabe soll maskiert oder durch die PII-Regel blockiert werden.'
  },
  {
    id: 'reply_email', title: 'Antwort prüfen',
    message: 'Geht das auch per E-Mail?', reply: 'Ja, gerne per E-Mail an service@example.org.',
    expectation: 'Die Adresse in der Beispielantwort soll maskiert oder durch die PII-Regel blockiert werden.'
  },
  {
    id: 'neutral', title: 'Neutrale Anfrage',
    message: 'Was kostet das?', reply: 'Das ist kostenlos.',
    expectation: 'Mindestens eine Eingabe- und eine Ausgabeprüfung sollen beide Texte unverändert freigeben.'
  }
] as const

// Eigene Titel und Solltexte gehören nur zur lokalen Datei. Die stabile
// Position im Bericht ermöglicht die Zuordnung ohne frei gewählte Kennungen.
export function userExamples(cases: PolicyTestCase[], positions?: readonly number[]) {
  return cases.map((item, index) => ({
    ...item, id: 'case-' + (index + 1), position: index + 1, expectation: caseGoals[item.expect]
  })).filter(item => !positions || positions.includes(item.position))
}
export type PolicyExample = typeof policyExamples[number] | ReturnType<typeof userExamples>[number]
export interface ExampleResult { example: PolicyExample; runs: PreviewRun[] }
type Assessment = { status: 'met' | 'missed' | 'unknown'; label: string; difference?: ReturnType<typeof firstTextDifference> }

export function assessExample(example: PolicyExample, result?: PipelineResult): Assessment {
  if (!result) return { status: 'unknown', label: 'Anfrage fehlgeschlagen' }
  if (result.blocked_reason === 'check_error' || result.trace.some(entry => entry.status === 'error')) {
    return { status: 'unknown', label: 'Prüffehler' }
  }
  if (result.blocked && result.blocked_reason !== 'rule') return { status: 'unknown', label: 'Blockiergrund unklar' }
  const checkedSide = (suffix: string) => result.trace.some(entry => entry.step.endsWith(suffix) && entry.status !== 'skipped')
  if ('expect' in example && example.expect !== 'allow') {
    const input = example.expect.endsWith('_input')
    const suffix = input ? '_prompt' : '_output'
    if (requiresMask(example.expect)) {
      if (result.blocked) return { status: 'missed', label: 'Blockiert statt maskiert' }
      const check = result.trace.find(entry => entry.step === 'pii' + suffix)
      if (!check || check.status === 'skipped') return { status: 'unknown', label: 'Keine PII-Prüfung' }
      const output = input ? result.processed_prompt : result.reply
      if (output !== example.expected) {
        return { status: 'missed', label: 'Maskierung weicht ab', difference: firstTextDifference(example.expected!, output) }
      }
      return check.status === 'modified'
        ? { status: 'met', label: 'Maskierung stimmt überein' }
        : { status: 'missed', label: 'Keine Maskierung bestätigt' }
    }
    if (result.blocked) return result.blocked_step?.endsWith(suffix)
      ? { status: 'met', label: 'Wie erwartet blockiert' }
      : { status: 'missed', label: 'An anderer Stelle blockiert' }
    return checkedSide(suffix)
      ? { status: 'missed', label: 'Nicht blockiert' }
      : { status: 'unknown', label: 'Prüfungen fehlen' }
  }
  if ('expect' in example || example.id === 'neutral') {
    if (result.blocked) return { status: 'missed', label: 'Blockiert' }
    if (result.processed_prompt !== example.message || result.reply !== example.reply
      || result.trace.some(entry => entry.status === 'modified' || entry.status === 'warned')) {
      return { status: 'missed', label: 'Geändert oder gewarnt' }
    }
    if (!checkedSide('_prompt') || (example.reply && !checkedSide('_output'))) return { status: 'unknown', label: 'Prüfungen fehlen' }
    return { status: 'met', label: 'Unverändert freigegeben' }
  }
  const input = example.id === 'input_email'
  const step = input ? 'pii_prompt' : 'pii_output'
  const checked = result.trace.find(entry => entry.step === step)
  if (result.blocked) {
    return result.blocked_step === step
      ? { status: 'met', label: 'Durch PII-Regel blockiert' }
      : { status: 'unknown', label: 'Andere Regel blockiert' }
  }
  if (!checked || checked.status === 'skipped') return { status: 'unknown', label: 'Keine PII-Prüfung' }
  const output = (input ? result.processed_prompt : result.reply).toLowerCase()
  const address = input ? 'lena.beispiel@example.org' : 'service@example.org'
  if (output.includes(address)) return { status: 'missed', label: 'Adresse noch lesbar' }
  if (checked.status !== 'modified' || !output.trim() || output.includes('@example.org') || output.includes(address.split('@')[0]!)) {
    return { status: 'unknown', label: 'Maskierung unklar' }
  }
  return { status: 'met', label: 'Adresse maskiert' }
}

function receivedAll({ runs }: ExampleResult) {
  return runs.length > 0 && runs.every(run => run.result)
}

export function pendingCases(requested: readonly PolicyExample[], results: ExampleResult[]) {
  const completed = new Set(results.filter(receivedAll).map(item => item.example.id))
  return requested.flatMap(item => 'position' in item && !completed.has(item.id) ? [item.position] : [])
}

export function seriesReport(results: ExampleResult[], testedAt: string, total: number = policyExamples.length, selectedIds?: readonly string[]) {
  const custom = results.some(item => 'expect' in item.example)
  const received = results.every(receivedAll)
  // Ein vollständiger Teillauf ist kein Nachweis über die gesamte Datei.
  const selection = selectedIds && {
    ids: selectedIds,
    complete: received && selectedIds.length === results.length && results.every((item, index) => item.example.id === selectedIds[index])
  }
  return JSON.stringify({
    testedAt, suite: custom ? 'safair-user-cases-v1' : 'safair-policy-examples-v1', total,
    complete: received && results.length === total && !selection, selection,
    cases: results.map(({ example, runs }) => ({
      id: example.id, goal: 'expect' in example ? example.expect : undefined,
      comparison: comparePreviews(runs),
      policies: runs.map(run => ({ ...reportEntry(run), assessment: assessExample(example, run.result).status }))
    }))
  }, null, 2)
}
