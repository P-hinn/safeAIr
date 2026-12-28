import { describe, expect, it } from 'vitest'
import { createHistoryPacer } from '../app/utils/history'

describe('Schnelle Wechsel zwischen Seiten und Diagrammen', () => {
  it('lässt einzelne Wechsel und kurze Folgen ohne Verzögerung durch', () => {
    const pacer = createHistoryPacer()
    for (let i = 0; i < 7; i++) {
      expect(pacer.wait(i * 5)).toBe(0)
      pacer.record(i * 5, 2)
    }
    expect(pacer.wait(40)).toBeGreaterThan(0)
    expect(pacer.wait(2100)).toBe(0)
  })

  it('zählt weder abgebrochene Navigation noch ruhende Tabs mehrfach', () => {
    const pacer = createHistoryPacer()
    for (let i = 0; i < 100; i++) expect(pacer.wait(i)).toBe(0)
    for (let i = 0; i < 100; i++) {
      expect(pacer.wait(i * 140)).toBe(0)
      pacer.record(i * 140, 1)
    }
  })

  it('bleibt auch über viele Zeitfenster mit gemischten Aktionen unter dem Browserlimit', () => {
    const pacer = createHistoryPacer()
    const active: number[] = []
    let now = 0
    let peak = 0
    let maxDelay = 0
    for (let i = 0; i < 10_000; i++) {
      now += (i % 5) * 11.5
      const delay = pacer.wait(now)
      maxDelay = Math.max(maxDelay, delay)
      now += delay
      const writes = i % 4 === 1 ? 1 : 2
      pacer.record(now, writes)
      while (active.length && active[0]! < now - 10_000) active.shift()
      for (let j = 0; j < writes; j++) active.push(now)
      peak = Math.max(peak, active.length)
    }
    expect(maxDelay).toBeLessThanOrEqual(250)
    expect(peak).toBeLessThanOrEqual(95)
  })
})
