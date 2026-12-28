import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, shallowRef } from 'vue'
import { useVoiceNote } from '../app/composables/useVoiceNote'

class Recorder {
  static isTypeSupported = vi.fn((_type: string) => true)
  static instances: Recorder[] = []
  state = 'inactive'
  mimeType: string
  ondataavailable?: (event: { data: Blob }) => void
  onstop?: () => void
  onerror?: () => void

  constructor(_input: unknown, options: { mimeType: string }) {
    this.mimeType = options.mimeType
    Recorder.instances.push(this)
  }

  start() { this.state = 'recording' }
  stop() { this.state = 'inactive' }

  ended(text: string) {
    this.state = 'inactive'
    this.ondataavailable?.({ data: new Blob([text]) })
    this.onstop?.()
  }
}

const track = { stop: vi.fn() }
const stream = { getTracks: () => [track] }
const getUserMedia = vi.fn(async () => stream)
let scope: ReturnType<typeof effectScope>
let note: ReturnType<typeof useVoiceNote>
const audioElement = shallowRef<HTMLAudioElement | null>(null)

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  Recorder.instances = []
  Recorder.isTypeSupported.mockReturnValue(true)
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } })
  vi.stubGlobal('MediaRecorder', Recorder)
  scope = effectScope()
  audioElement.value = null
  note = scope.run(() => useVoiceNote(audioElement))!
})

afterEach(() => {
  scope.stop()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('Lokale Sprachnotizen', () => {
  it('ignoriert verspätete Daten und Fehler nach Verwerfen und erneutem Start', async () => {
    await note.start()
    const { ondataavailable, onstop, onerror } = Recorder.instances[0]!
    note.discard()
    expect(track.stop).toHaveBeenCalledOnce()
    await note.start()
    ondataavailable!({ data: new Blob(['alt']) })
    onstop!()
    onerror!()
    expect(note.phase.value).toBe('recording')
    expect(track.stop).toHaveBeenCalledOnce()
    note.stop()
    expect(note.phase.value).toBe('stopping')
    Recorder.instances[1]!.ended('neu')
    expect(await note.audio.value?.text()).toBe('neu')
    expect(track.stop).toHaveBeenCalledTimes(2)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('hält die Aufnahme nach fünf Minuten nur zur Vorschau bereit und gibt sie beim Schließen frei', async () => {
    const revoke = vi.spyOn(URL, 'revokeObjectURL')
    await note.start()
    vi.advanceTimersByTime(299_000)
    expect(note.phase.value).toBe('recording')
    vi.advanceTimersByTime(1_000)
    expect(Recorder.instances[0]?.state).toBe('inactive')
    expect(note.seconds.value).toBe(300)
    Recorder.instances[0]!.ended('lokal')
    expect(note.phase.value).toBe('ready')
    expect(await note.audio.value?.text()).toBe('lokal')
    const url = note.previewUrl.value
    expect(url.startsWith('blob:')).toBe(true)
    scope.stop()
    expect(revoke).toHaveBeenCalledWith(url)
    expect(note.audio.value).toBeUndefined()
    expect(note.previewUrl.value).toBe('')
  })

  it('löst den Player von der Aufnahme, bevor die Blob-URL ungültig wird', async () => {
    await note.start()
    Recorder.instances[0]!.ended('Notiz')
    const revoke = vi.spyOn(URL, 'revokeObjectURL')
    const player = { pause: vi.fn(), removeAttribute: vi.fn(), load: vi.fn() }
    audioElement.value = player as unknown as HTMLAudioElement
    note.discard()
    expect(player.pause).toHaveBeenCalledOnce()
    expect(player.removeAttribute).toHaveBeenCalledWith('src')
    expect(player.load).toHaveBeenCalledOnce()
    expect(player.load).toHaveBeenCalledBefore(revoke)
    expect(revoke).toHaveBeenCalledOnce()
  })

  it('stoppt eine spät erteilte Freigabe und lässt eine neue Sitzung in Ruhe', async () => {
    let permit!: (value: typeof stream) => void
    getUserMedia.mockImplementationOnce(() => new Promise(resolve => { permit = resolve }))
    const pending = note.start()
    expect(note.phase.value).toBe('pending')
    await note.start()
    expect(getUserMedia).toHaveBeenCalledOnce()
    note.discard()
    await note.start()
    permit(stream)
    await pending
    expect(track.stop).toHaveBeenCalledOnce()
    expect(Recorder.instances).toHaveLength(1)
    expect(note.phase.value).toBe('recording')
    scope.stop()
    expect(track.stop).toHaveBeenCalledTimes(2)
  })

  it('fällt auf MP4 zurück und behält die Notiz auch nach einem unerwarteten Stopp lokal', async () => {
    Recorder.isTypeSupported.mockImplementation(type => type === 'audio/mp4')
    await note.start()
    Recorder.instances[0]!.ended('test')
    expect(note.phase.value).toBe('ready')
    expect(note.audio.value?.type).toBe('audio/mp4')
    expect(track.stop).toHaveBeenCalledOnce()
  })

  it('fordert ohne geeignetes Aufnahmeformat keine Mikrofonberechtigung an', async () => {
    Recorder.isTypeSupported.mockReturnValue(false)
    await note.start()
    expect(note.error.value).toMatch(/MP4/)
    vi.stubGlobal('MediaRecorder', undefined)
    await note.start()
    expect(note.error.value).toMatch(/Browser/)
    expect(getUserMedia).not.toHaveBeenCalled()
  })

  it('lässt nach einer Ablehnung einen erneuten Versuch zu', async () => {
    getUserMedia.mockRejectedValueOnce(new DOMException('blocked', 'NotAllowedError'))
    await note.start()
    expect(note.phase.value).toBe('idle')
    expect(note.error.value).toMatch(/abgelehnt/)
    await note.start()
    expect(note.error.value).toBe('')
    expect(note.phase.value).toBe('recording')
  })

  it.each(['leer', 'zu groß', 'unterbrochen'])('verwirft unbrauchbare Aufnahmen (%s)', async (reason) => {
    await note.start()
    const capture = Recorder.instances[0]!
    if (reason === 'leer') capture.ended('')
    else if (reason === 'zu groß') capture.ondataavailable?.({ data: { size: 20 * 1024 * 1024 + 1 } as Blob })
    else capture.onerror?.()
    expect(track.stop).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
    expect(note.phase.value).toBe('idle')
    expect(note.error.value).toBeTruthy()
    expect(note.audio.value).toBeUndefined()
  })
})
