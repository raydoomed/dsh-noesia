/** Wrap 24 kHz / 16-bit / mono PCM in a small WAV container for browser playback. */
export function wavFromPcm(pcm: Uint8Array, sampleRate = 24_000, channels = 1, bits = 16): Uint8Array {
  const blockAlign = channels * (bits / 8)
  const byteRate = sampleRate * blockAlign
  const out = new Uint8Array(44 + pcm.byteLength)
  const view = new DataView(out.buffer)
  const ascii = (offset: number, value: string): void => {
    for (let index = 0; index < value.length; index += 1) out[offset + index] = value.charCodeAt(index)
  }
  ascii(0, 'RIFF')
  view.setUint32(4, 36 + pcm.byteLength, true)
  ascii(8, 'WAVE')
  ascii(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, channels, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, byteRate, true)
  view.setUint16(32, blockAlign, true)
  view.setUint16(34, bits, true)
  ascii(36, 'data')
  view.setUint32(40, pcm.byteLength, true)
  out.set(pcm, 44)
  return out
}

/** Some TTS deployments answer with WAV when PCM was requested; normalize either shape. */
export function pcmFromAudioResponse(bytes: Uint8Array): Uint8Array {
  if (bytes.byteLength >= 12) {
    const ascii = (offset: number, length: number): string => {
      let value = ''
      for (let index = 0; index < length; index += 1) value += String.fromCharCode(bytes[offset + index] as number)
      return value
    }
    if (ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WAVE') {
      let offset = 12
      while (offset + 8 <= bytes.byteLength) {
        const id = ascii(offset, 4)
        const size = new DataView(bytes.buffer, bytes.byteOffset + offset + 4, 4).getUint32(0, true)
        const start = offset + 8
        if (id === 'data') return bytes.subarray(start, Math.min(bytes.byteLength, start + size))
        offset = start + size + (size % 2)
      }
      return new Uint8Array(0)
    }
  }
  return bytes
}
