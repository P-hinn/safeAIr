import type { ProcessStep } from '../composables/useProcessMap'

type Timer = NonNullable<NonNullable<ProcessStep['boundary']>['timer']>

// Nur eindeutig lesbare Zeitspannen erläutern. Kalenderdaten, Ausdrücke
// der Prozess-Engine und andere Formate bleiben unverändert sichtbar.
function durationText(input: string) {
  const match = /^P(?:(\d{1,8})D)?(?:T(?=\d)(?:(\d{1,8})H)?(?:(\d{1,8})M)?(?:(\d{1,8})S)?)?$/.exec(input)
  if (!match) return
  const parts: string[] = []
  for (const [index, unit] of ['day', 'hour', 'minute', 'second'].entries()) {
    const value = match[index + 1]
    if (value) parts.push(new Intl.NumberFormat('de-DE', { style: 'unit', unit, unitDisplay: 'long' }).format(Number(value)))
  }
  if (parts.length) return new Intl.ListFormat('de-DE').format(parts)
}

export function formatBpmnTimer({ kind, value }: Timer) {
  if (kind === 'timeDate') return 'Zeitpunkt · ' + value
  if (kind === 'timeDuration') {
    const text = durationText(value)
    return 'Dauer · ' + (text ? text + ' (' + value + ')' : value)
  }
  const cycle = /^R(\d{0,8})\/(P.+)$/.exec(value)
  const interval = cycle && durationText(cycle[2]!)
  if (!cycle || !interval) return 'Wiederholung · ' + value
  const count = cycle[1] ? Number(cycle[1]) + '-mal ' : ''
  return 'Wiederholung · ' + count + 'alle ' + interval + ' (' + value + ')'
}
