// WebKit verwirft nach 100 History-Änderungen in zehn Sekunden weitere
// Aufrufe. Vue Router würde dann die Seite komplett neu laden. 125 ms pro
// Schreibvorgang lassen 80 pro Zeitfenster zu, plus zwölf sofort am Stück.
export function createHistoryPacer() {
  const interval = 125
  const burst = 12 * interval
  let next = 0

  return {
    wait(now: number) {
      return Math.max(0, Math.ceil(next - burst - now))
    },
    record(now: number, writes: 1 | 2) {
      next = Math.max(now, next) + writes * interval
    }
  }
}
