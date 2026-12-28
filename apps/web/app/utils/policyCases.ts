import { z } from 'zod'
import { readUtf8 } from './files'
import { codePointLength, isSingleLine, MAX_MESSAGE_CHARS } from './messageText'

export const caseGoals = {
  allow: 'Unverändert freigeben',
  mask_input: 'Eingabe wie vorgegeben maskieren',
  mask_reply: 'Beispielantwort wie vorgegeben maskieren',
  block_input: 'Eingabe durch eine Regel blockieren',
  block_reply: 'Beispielantwort durch eine Regel blockieren'
} as const
export type CaseGoal = keyof typeof caseGoals
export const MAX_POLICY_CASES = 20
const maxBytes = 4 * 1024 * 1024
const fileLimit = 'Eine Testreihe darf höchstens 4 MiB groß sein.'
const caseLimit = 'Eine Testreihe benötigt 1 bis ' + MAX_POLICY_CASES + ' Fälle.'
// Der Solltext wird nur lokal verglichen. Platzhalter können ihn über die
// Nachrichtengrenze hinaus verlängern. Die Größenprüfung der Testdatei bleibt aktiv.
const text = z.string().refine(value => value.isWellFormed() && !!value.trim())
const message = text.refine(value => codePointLength(value) <= MAX_MESSAGE_CHARS)
const testCase = z.strictObject({
  title: z.string().trim().min(1).max(100).refine(isSingleLine),
  message, reply: z.union([z.literal(''), message]).default(''),
  expect: z.enum(Object.keys(caseGoals) as CaseGoal[]), expected: text.optional()
})
export type PolicyTestCase = z.infer<typeof testCase>
const fileShape = z.strictObject({
  format: z.literal('safair-policy-suite'), version: z.literal(1), cases: z.array(z.unknown())
})

export function requiresMask(goal: CaseGoal) {
  return goal === 'mask_input' || goal === 'mask_reply'
}

function validateCase(input: unknown, index: number) {
  const result = testCase.safeParse(input)
  const prefix = 'Fall ' + (index + 1) + ' · '
  if (!result.success) {
    const field = result.error.issues[0]?.path[0]
    if (field === 'title') throw new Error(prefix + 'Gib einen einzeiligen Namen mit 1 bis 100 Zeichen an.')
    if (field === 'expect') throw new Error(prefix + 'Wähle eine unterstützte Erwartung.')
    if (field === 'expected') throw new Error(prefix + 'Der Solltext muss gültigen Text enthalten.')
    const label = field === 'message' ? 'Eingabe' : field === 'reply' ? 'Beispielantwort' : ''
    if (label) throw new Error(prefix + label + ' muss gültigen Text mit 1 bis 100.000 Zeichen enthalten.')
    throw new Error(prefix + 'Unbekannte Felder oder ungültiger Testfall.')
  }
  const item = result.data
  if (item.expect.endsWith('_reply') && !item.reply) throw new Error(prefix + 'Die Beispielantwort fehlt.')
  if (requiresMask(item.expect)) {
    if (!item.expected) throw new Error(prefix + 'Der erwartete maskierte Text fehlt.')
    const original = item.expect === 'mask_input' ? item.message : item.reply
    if (item.expected === original) throw new Error(prefix + 'Der maskierte Text muss sich vom Original unterscheiden.')
  } else if (item.expected !== undefined) {
    throw new Error(prefix + 'Ein Solltext ist nur für eine Maskierung vorgesehen.')
  }
  return item
}

export function serializeCases(cases: PolicyTestCase[]) {
  return JSON.stringify({ format: 'safair-policy-suite', version: 1, cases }, null, 2)
}

// Datei und Formular durchlaufen dieselben Prüfungen. Auch die formatierte
// Kopie muss sich nach dem Herunterladen erneut einlesen lassen.
export function validateCases(input: unknown[]): PolicyTestCase[] {
  if (!input.length || input.length > MAX_POLICY_CASES) throw new Error(caseLimit)
  const cases = input.map(validateCase)
  const titles = new Set(cases.map(item => item.title.toLowerCase()))
  if (titles.size !== cases.length) throw new Error('Verwende für jeden Fall einen eigenen Namen.')
  if (new TextEncoder().encode(serializeCases(cases)).length > maxBytes) throw new Error(fileLimit)
  return cases
}

export async function readCases(file: File) {
  if (file.size > maxBytes) throw new Error(fileLimit)
  const contents = await readUtf8(file)
  let parsed: unknown
  try { parsed = JSON.parse(contents) } catch { throw new Error('Die Datei enthält kein gültiges JSON.') }
  const result = fileShape.safeParse(parsed)
  if (!result.success) throw new Error('Wähle eine JSON-Testreihe aus safAIr. Ein Prüfbericht enthält keine Testdaten.')
  return validateCases(result.data.cases)
}
