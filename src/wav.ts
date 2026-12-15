function ascii(bytes: Uint8Array, offset: number, length: number): string {
  let value = ''
  for (let index = 0; index < length; index += 1) value += String.fromCharCode(bytes[offset + index] as number)
  return value
}

/** True when the bytes start with a RIFF/WAVE container header. */
export function isWav(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 12 && ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WAVE'
}

/** Some TTS deployments answer with WAV when PCM was requested; normalize either shape. */
export function pcmFromAudioResponse(bytes: Uint8Array): Uint8Array {
  if (!isWav(bytes)) return bytes
  let offset = 12
  while (offset + 8 <= bytes.byteLength) {
    const id = ascii(bytes, offset, 4)
    const size = new DataView(bytes.buffer, bytes.byteOffset + offset + 4, 4).getUint32(0, true)
    const start = offset + 8
    if (id === 'data') return bytes.subarray(start, Math.min(bytes.byteLength, start + size))
    offset = start + size + (size % 2)
  }
  return new Uint8Array(0)
}
