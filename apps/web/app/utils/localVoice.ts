// The desktop recorder produces WebM or MP4. Decode it in Chromium and only
// send uncompressed, 16 kHz, mono samples to the bundled speech recognizer.
export async function voiceSamples(recording: Blob) {
  const rate = 16_000
  const decoder = new OfflineAudioContext(1, 1, rate)
  const decoded = await decoder.decodeAudioData(await recording.arrayBuffer())
  const channels = Array.from({ length: decoded.numberOfChannels }, (_, i) => decoded.getChannelData(i))
  // MediaRecorder may include a few extra frames at the five-minute limit.
  const length = Math.min(rate * 300, decoded.length)
  const samples = new DataView(new ArrayBuffer(length * 2))
  for (let i = 0; i < length; i++) {
    let value = 0
    for (const channel of channels) value += channel[i] ?? 0
    value = Math.max(-1, Math.min(1, value / channels.length))
    samples.setInt16(i * 2, Math.round(value * (value < 0 ? 32768 : 32767)), true)
  }
  return new Blob([samples.buffer], { type: 'application/octet-stream' })
}
