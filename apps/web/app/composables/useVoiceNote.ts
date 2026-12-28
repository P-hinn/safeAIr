import { onScopeDispose, ref, shallowRef, type Ref } from 'vue'

const maxBytes = 20 * 1024 * 1024
const maxSeconds = 300

// Nur lokal aufnehmen. Auch ein automatischer Stopp darf niemals eine Übertragung auslösen.
export function useVoiceNote(player: Readonly<Ref<HTMLAudioElement | null>>) {
  const phase = ref<'idle' | 'pending' | 'recording' | 'stopping' | 'ready'>('idle')
  const seconds = ref(0)
  const error = ref('')
  const audio = shallowRef<Blob>()
  const previewUrl = ref('')
  let session = 0
  let recorder: MediaRecorder | undefined
  let stream: MediaStream | undefined
  let timer: ReturnType<typeof setInterval> | undefined

  function release() {
    clearInterval(timer)
    if (recorder) {
      recorder.ondataavailable = recorder.onstop = recorder.onerror = null
      if (recorder.state !== 'inactive') recorder.stop()
      recorder = undefined
    }
    stream?.getTracks().forEach(track => track.stop())
    stream = undefined
  }

  function discard() {
    session++
    release()
    if (previewUrl.value) {
      // WebKit liest vor dem nächsten DOM-Update noch Teilbereiche des Blobs.
      // Erst die Medienquelle lösen, dann die lokale URL freigeben.
      if (player.value) {
        player.value.pause()
        player.value.removeAttribute('src')
        player.value.load()
      }
      URL.revokeObjectURL(previewUrl.value)
    }
    previewUrl.value = ''
    audio.value = undefined
    seconds.value = 0
    phase.value = 'idle'
    error.value = ''
  }

  function fail(message: string) {
    discard()
    error.value = message
  }

  function stop() {
    if (phase.value !== 'recording' || !recorder) return
    phase.value = 'stopping'
    clearInterval(timer)
    if (recorder.state !== 'inactive') recorder.stop()
  }

  async function start() {
    if (phase.value !== 'idle') return
    error.value = ''
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
      return fail('Sprachaufnahme wird von diesem Browser nicht unterstützt.')
    }
    const mimeType = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm']
      .find(type => MediaRecorder.isTypeSupported(type))
    if (!mimeType) return fail('Für die Aufnahme wird ein Browser mit WebM- oder MP4-Unterstützung benötigt.')

    const current = ++session
    phase.value = 'pending'
    try {
      const input = await navigator.mediaDevices.getUserMedia({ audio: true })
      if (current !== session) {
        input.getTracks().forEach(track => track.stop())
        return
      }
      stream = input
      const capture = recorder = new MediaRecorder(input, { mimeType })
      const chunks: Blob[] = []
      let size = 0
      capture.ondataavailable = (event) => {
        if (current !== session || !event.data.size) return
        size += event.data.size
        if (size > maxBytes) return fail('Die Sprachnotiz ist größer als 20 MiB. Bitte nimm eine kürzere Notiz auf.')
        chunks.push(event.data)
      }
      capture.onerror = () => {
        if (current === session) fail('Die Aufnahme wurde unterbrochen. Bitte prüfe das Mikrofon und versuche es erneut.')
      }
      capture.onstop = () => {
        if (current !== session) return
        if (!size) return fail('Die Aufnahme enthält keine Audiodaten. Bitte versuche es erneut.')
        release()
        audio.value = new Blob(chunks, { type: capture.mimeType || mimeType })
        previewUrl.value = URL.createObjectURL(audio.value)
        phase.value = 'ready'
      }
      capture.start(1000)
      phase.value = 'recording'
      const started = Date.now()
      timer = setInterval(() => {
        seconds.value = Math.min(maxSeconds, Math.floor((Date.now() - started) / 1000))
        if (seconds.value >= maxSeconds) stop()
      }, 1000)
    } catch (reason) {
      if (current !== session) return
      fail(reason instanceof DOMException && reason.name === 'NotAllowedError'
        ? 'Mikrofonzugriff wurde abgelehnt. Du kannst die Prozessbeschreibung weiterhin eintippen.'
        : 'Die Sprachaufnahme konnte nicht gestartet werden.')
    }
  }

  onScopeDispose(discard)
  return { phase, seconds, error, audio, previewUrl, start, stop, discard }
}
