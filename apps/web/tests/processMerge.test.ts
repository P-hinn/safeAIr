// @vitest-environment jsdom
import { assert, describe, expect, it } from 'vitest'
import { createDefaultDataFlows, createDefaultProcesses } from '../app/composables/useProcessMap'
import { createBpmn, parseBpmn } from '../app/utils/bpmn'
import { combineSnapshots } from '../app/utils/processMerge'
import { parseBackup, serializeBackup, validateImportedSnapshot } from '../app/utils/processBackup'

function tabs() {
  const base = validateImportedSnapshot({
    processes: createDefaultProcesses(), dataFlows: createDefaultDataFlows(), bpmnDocuments: [], demoPreset: 'compact'
  })
  return { base, local: structuredClone(base), saved: structuredClone(base) }
}

function resolved(result: ReturnType<typeof combineSnapshots>) {
  assert('next' in result)
  return result
}

function pending(result: ReturnType<typeof combineSnapshots>) {
  assert('conflicts' in result)
  return result.conflicts
}

describe('Zusammenführen zweier Tabs', () => {
  it('übernimmt pro ID nur unabhängige Änderungen und arbeitet auf einer geprüften Kopie', () => {
    const { base, local, saved } = tabs()
    local.dataFlows[0]!.owner = 'Rechnungswesen'
    saved.dataFlows[1]!.controlNote = 'Gespeicherte Notiz'
    saved.processes[0]!.name = 'Umbenannter Prozess'
    const { next, kept, incoming } = resolved(combineSnapshots(base, local, saved))
    expect(kept).toBe(1)
    expect(incoming).toBe(2)
    expect(next.dataFlows[0]!.owner).toBe('Rechnungswesen')
    expect(next.dataFlows[1]!.controlNote).toBe('Gespeicherte Notiz')
    expect(next.processes[0]!.name).toBe('Umbenannter Prozess')
    expect(next.demoPreset).toBe('custom')
    expect(parseBackup(serializeBackup(next))).toEqual(next)
    next.dataFlows[0]!.owner = 'Nur Kopie'
    expect(local.dataFlows[0]!.owner).toBe('Rechnungswesen')
    expect(saved.dataFlows[0]).toEqual(base.dataFlows[0])
  })

  it('erhält Ergänzungen und Löschungen in beiden Richtungen, auch bei gleicher Bezeichnung', () => {
    const { base, local, saved } = tabs()
    local.dataFlows.shift()
    saved.dataFlows.pop()
    local.dataFlows.push({ ...base.dataFlows[0]!, id: 'nur-hier', label: 'Übergabe' })
    saved.dataFlows.push({ ...base.dataFlows[0]!, id: 'nur-dort', label: 'Übergabe' })
    const { next, kept, incoming } = resolved(combineSnapshots(base, local, saved))
    expect(kept).toBe(2)
    expect(incoming).toBe(2)
    expect(next.dataFlows.map(flow => flow.id)).toEqual([
      ...base.dataFlows.slice(1, -1).map(flow => flow.id), 'nur-dort', 'nur-hier'
    ])
  })

  it('behandelt identische Änderungen, gleiche Ergänzungen und Löschungen nur einmal', () => {
    const { base, local, saved } = tabs()
    for (const map of [local, saved]) {
      map.dataFlows.shift()
      map.processes[0]!.name = 'Gleicher Name'
      map.dataFlows.push({ ...base.dataFlows[0]!, id: 'gleich' })
    }
    const result = resolved(combineSnapshots(base, local, saved))
    expect(result.kept + result.incoming).toBe(0)
    expect(result.next.dataFlows).toEqual(saved.dataFlows)
  })

  it.each(['geändert', 'gelöscht', 'hinzugefügt'])('übernimmt bei einer Überschneidung den ausdrücklich gewählten Datenfluss (%s)', type => {
    const { base, local, saved } = tabs()
    local.dataFlows[0]!.controlNote = 'Vertraulicher Text'
    if (type === 'gelöscht') saved.dataFlows.shift()
    else saved.dataFlows[0]!.owner = 'Anderer Stand'
    if (type === 'hinzugefügt') base.dataFlows.shift()
    const conflicts = pending(combineSnapshots(base, local, saved))
    expect(conflicts).toHaveLength(1)
    const issue = conflicts[0]!
    expect(issue).toMatchObject({ kind: 'Datenfluss', savedDeleted: type === 'gelöscht' })
    expect(JSON.stringify(conflicts)).not.toContain('Vertraulicher Text')
    expect(issue.differences()).toContainEqual(expect.objectContaining({ field: 'Kontrollnotiz', local: 'Vertraulicher Text' }))
    for (const side of ['local', 'saved'] as const) {
      const result = resolved(combineSnapshots(base, local, saved, { choices: new Map([[issue.key, side]]) }))
      const expected = side === 'saved' ? saved.dataFlows
        : type === 'gelöscht' ? [...saved.dataFlows, local.dataFlows[0]!] : local.dataFlows
      expect(result.next.dataFlows).toEqual(expected)
      expect(result.kept).toBe(side === 'local' ? 1 : 0)
      expect(result.incoming).toBe(side === 'saved' ? 1 : 0)
    }
  })

  it('mischt auch unterschiedliche Felder desselben Prozesses nicht automatisch', () => {
    const { base, local, saved } = tabs()
    local.processes[0]!.steps[0]!.control = 'Prüfung'
    saved.processes[0]!.name = 'Andere Fassung'
    const issues = pending(combineSnapshots(base, local, saved))
    expect(issues).toMatchObject([{ kind: 'Prozess' }])
    const choices = new Map([[issues[0]!.key, 'local' as const]])
    expect(resolved(combineSnapshots(base, local, saved, { choices })).next.processes).toEqual(local.processes)
  })

  it('fordert für jeden Konflikt eine eigene Entscheidung und behält unabhängige Änderungen', () => {
    const { base, local, saved } = tabs()
    for (const map of [base, local, saved]) map.dataFlows[0]!.id = map.processes[0]!.id
    local.processes[0]!.name = 'Umbenannt'
    saved.processes[0]!.owner = 'Anderes Team'
    local.dataFlows[0]!.label = 'Entwurf'
    saved.dataFlows[0]!.label = 'Gespeichert'
    local.dataFlows[1]!.label = 'Nur hier'
    saved.dataFlows[2]!.label = 'Nur dort'
    const issues = pending(combineSnapshots(base, local, saved))
    expect(issues).toHaveLength(2)
    const choices = new Map([[issues[0]!.key, 'local' as const]])
    const rest = pending(combineSnapshots(base, local, saved, { choices }))
    expect(rest).toMatchObject([{ kind: 'Datenfluss' }])
    const result = resolved(combineSnapshots(base, local, saved, {
      choices: new Map([[issues[0]!.key, 'local'], [issues[1]!.key, 'saved']])
    }))
    expect(result).toMatchObject({ kept: 2, incoming: 2 })
    expect(result.next.processes).toEqual(local.processes)
    expect(result.next.dataFlows.slice(0, 3).map(item => item.label)).toEqual(['Gespeichert', 'Nur hier', 'Nur dort'])
  })

  it('prüft auch bei bewusst gewählter Löschung alle Verweise vor der Freigabe', () => {
    const { base, local, saved } = tabs()
    const old = { ...base.processes[0]!, id: 'entscheidung', relations: [] }
    base.processes.push(old)
    saved.processes.push({ ...old, name: 'Umbenannt' })
    saved.dataFlows.push({ ...saved.dataFlows[0]!, id: 'dazu', sourceProcessId: old.id, sourceStepId: undefined })
    const [issue] = pending(combineSnapshots(base, local, saved))
    expect(issue?.localDeleted).toBe(true)
    const choices = new Map([[issue!.key, 'local' as const]])
    expect(() => combineSnapshots(base, local, saved, { choices })).toThrow('Verknüpfungen')
    const result = resolved(combineSnapshots(base, local, saved, { choices: new Map([[issue!.key, 'saved']]) }))
    expect(result.next.processes.at(-1)?.name).toBe('Umbenannt')
  })

  it('erkennt verloren gehende Verweise auch bei Änderungen an unterschiedlichen Einträgen', () => {
    const { base, local, saved } = tabs()
    const process = { ...base.processes[0]!, id: 'neuer-prozess', relations: [] }
    base.processes.push(process)
    saved.processes.push(process)
    saved.dataFlows.push({
      ...saved.dataFlows[0]!, id: 'ausgang', sourceProcessId: process.id, sourceStepId: process.steps[0]!.id
    })
    expect(validateImportedSnapshot(local)).toBeDefined()
    expect(validateImportedSnapshot(saved)).toBeDefined()
    expect(() => combineSnapshots(base, local, saved)).toThrow('Verknüpfungen')
  })

  it('prüft BPMN gemeinsam mit den Prozessen und ignoriert reine Zeitstempel', () => {
    const { base, local, saved } = tabs()
    const { document } = parseBpmn(createBpmn(base.processes))
    for (const map of [base, local, saved]) {
      map.bpmnDocuments.push({ ...document })
      map.processes.forEach(process => { process.bpmnDocumentId = document.id })
    }
    local.bpmnDocuments[0]!.updatedAt = '2026-01-01'
    saved.bpmnDocuments[0]!.updatedAt = '2026-02-01'
    saved.bpmnDocuments[0]!.xml += '\n'
    expect(resolved(combineSnapshots(base, local, saved)).kept).toBe(0)
    local.bpmnDocuments[0]!.xml += ' '
    const issues = pending(combineSnapshots(base, local, saved))
    expect(issues).toMatchObject([{ kind: 'BPMN-Dokument' }])
    expect(issues[0]!.differences().map(entry => entry.field)).toEqual(['BPMN-XML'])
  })

  it.each(['local', 'saved'] as const)('lässt beim ersten Entwurf nur das gewählte XML in der Sicherung (%s)', side => {
    const { base, local, saved } = tabs()
    const independent = { ...parseBpmn(createBpmn([base.processes[1]!])).document, id: 'vorhanden' }
    for (const map of [base, local, saved]) map.bpmnDocuments.push(independent)
    for (const [id, map] of [['local', local], ['saved', saved]] as const) {
      const process = map.processes[0]!
      process.steps[0]!.description = 'Vertraulicher Entwurf ' + id
      const { document } = parseBpmn(createBpmn([process]))
      map.bpmnDocuments.push({ ...document, id })
      process.bpmnDocumentId = id
      expect(validateImportedSnapshot(map)).toBeDefined()
    }
    const issues = pending(combineSnapshots(base, local, saved))
    expect(issues).toMatchObject([{ kind: 'Prozess' }])
    const result = resolved(combineSnapshots(base, local, saved, { choices: new Map([[issues[0]!.key, side]]) }))
    expect(result.next.bpmnDocuments.map(doc => doc.id)).toEqual(['vorhanden', side])
    expect(result.next.processes[0]?.bpmnDocumentId).toBe(side)
    expect(serializeBackup(result.next)).not.toContain('Vertraulicher Entwurf ' + (side === 'local' ? 'saved' : 'local'))
    expect(result.kept).toBe(side === 'local' ? 2 : 0)
    expect(result.incoming).toBe(side === 'saved' ? 2 : 0)
  })

  it('bewahrt ein gemeinsames Dokument, solange ein anderer Prozess es benötigt', () => {
    const { base, local, saved } = tabs()
    const { document } = parseBpmn(createBpmn(local.processes.slice(0, 2)))
    local.bpmnDocuments.push(document)
    for (const process of local.processes.slice(0, 2)) process.bpmnDocumentId = document.id
    saved.processes[0]!.name = 'Umbenannt'
    const [issue] = pending(combineSnapshots(base, local, saved))
    const result = resolved(combineSnapshots(base, local, saved, { choices: new Map([[issue!.key, 'saved']]) }))
    expect(result.next.bpmnDocuments).toEqual([document])
    expect(result.next.processes[0]?.bpmnDocumentId).toBeUndefined()
    expect(result.next.processes[1]?.bpmnDocumentId).toBe(document.id)
  })

  it('hält an, wenn zwei getrennte Änderungen gemeinsam den letzten Dokumentverweis entfernen', () => {
    const { base, local, saved } = tabs()
    const { document } = parseBpmn(createBpmn(base.processes.slice(0, 2)))
    for (const map of [base, local, saved]) {
      map.bpmnDocuments.push(document)
      for (const process of map.processes.slice(0, 2)) process.bpmnDocumentId = document.id
    }
    delete local.processes[0]!.bpmnDocumentId
    delete saved.processes[1]!.bpmnDocumentId
    expect(() => combineSnapshots(base, local, saved)).toThrow('Verknüpfungen')
  })
})
