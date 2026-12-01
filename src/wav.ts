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
