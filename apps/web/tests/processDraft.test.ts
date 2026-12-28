// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { conditionForLabel, parseBpmn } from '../app/utils/bpmn'
import { parseBackup, serializeBackup } from '../app/utils/processBackup'
import { materializeAiDraft, processDraftSchema } from '../app/utils/processDraft'
import { normalizeXmlInput, validXmlText } from '../app/utils/xmlText'
import fixture from './fixtures/process-draft.json'

describe('KI-Prozessentwurf', () => {
  it('erhält Unicode, ersetzt manuelle Umbrüche und markiert unzulässige XML-Zeichen sichtbar', () => {
    const text = '🙂\tAbsatz\n漢字\r\n'
    expect(validXmlText(text)).toBe(true)
    expect(normalizeXmlInput(text)).toBe(text)
    expect(normalizeXmlInput('A\vB\fC')).toBe('A\nB\nC')
    expect(normalizeXmlInput('A\vB\fC', true)).toBe('A B C')
    for (const char of ['\u0000', '\u0001', '\u0008', '\u001f', '\ud800', '\udfff', '\ufffe', '\uffff']) {
      expect(validXmlText('A' + char)).toBe(false)
      expect(normalizeXmlInput(char)).toBe('�')
      expect(validXmlText(normalizeXmlInput(char))).toBe(true)
    }
  })

  it('übernimmt nur einen validierten Entwurf und erhält ihn in BPMN und Sicherung', () => {
    const draft = processDraftSchema.parse(fixture)
    const { process, document } = materializeAiDraft(draft)
    const read = parseBpmn(document.xml).processes[0]!
    expect(read.name).toBe(fixture.name)
    expect(read.steps[1]).toMatchObject({
      id: 'Check', workflowType: 'ai', department: 'Prüfung', risk: 'high', humanApproval: true,
      control: 'Eingang prüfen\nFreigabe einholen', description: 'Prüfen < 24 h', executionMode: 'ai_assisted'
    })
    expect(read.connections.map(flow => flow.condition)).toEqual(['always', 'yes'])
    const restored = parseBackup(serializeBackup({
      processes: [{ ...process, bpmnDocumentId: document.id }], dataFlows: [], bpmnDocuments: [document], demoPreset: 'custom'
    }))
    expect(restored.bpmnDocuments[0]?.xml).toBe(document.xml)
  })

  it('erlaubt Rücksprünge mit einem erreichbaren Ausgang', () => {
    const draft = structuredClone(fixture)
    draft.flows.push({ id: 'Back', source: 'Check', target: 'Check', label: 'Nein' })
    expect(processDraftSchema.safeParse(draft).success).toBe(true)
  })

  it.each([
    ['leerer Name', { name: '  ' }],
    ['ungültiges XML-Zeichen', { description: 'Text\u0000' }],
    ['defekte ID', { lanes: [{ id: '123', name: 'Name' }] }],
    ['unbekannte Lane', { lanes: [] }],
    ['unbekannte Ausführung', { activities: fixture.activities.map(item => ({ ...item, execution_mode: 'other' })) }],
    ['unbekannter Schritt', { flows: fixture.flows.map(flow => ({ ...flow, source: 'missing' })) }],
    ['doppelte ID', { flows: [...fixture.flows, { ...fixture.flows[0], id: 'Check' }] }],
    ['eingehend am Start', { flows: [...fixture.flows, { id: 'Back', source: 'Check', target: 'Start', label: null }] }],
    ['ausgehend am Ende', { flows: [...fixture.flows, { id: 'Back', source: 'End', target: 'Check', label: null }] }],
    ['Sackgasse', { flows: [fixture.flows[0], { ...fixture.flows[1], target: 'Check' }] }],
    ['nicht erreichbar', { activities: [...fixture.activities, { ...fixture.activities[1], id: 'Extra' }] }],
    ['fehlendes Ende', { activities: fixture.activities.map(step => step.id === 'End' ? { ...step, bpmn_element_type: 'task' } : step) }]
  ])('lehnt eine beschädigte Vorschau ab (%s)', (_name, patch) => {
    expect(processDraftSchema.safeParse({ ...fixture, ...patch }).success).toBe(false)
  })

  it.each([
    ['Januar', 'always'], ['Reineingang', 'always'], ['nicht freigegeben', 'no'], ['not approved', 'no'],
    ['Fehler', 'fallback'], ['Ja', 'yes'], [null, 'always']
  ])('erkennt Zweig „%s“ ohne falsche Teiltreffer', (label, condition) => {
    expect(conditionForLabel(label)).toBe(condition)
  })
})
