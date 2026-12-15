/** Build a minimal 16-bit mono WAV container around raw PCM payload bytes. */
export function wav(payload: number[]): Uint8Array {
  const header = new Uint8Array(44)
  const ascii = (offset: number, text: string): void => {
    for (let index = 0; index < text.length; index += 1) header[offset + index] = text.charCodeAt(index)
  }
  const view = new DataView(header.buffer)
  ascii(0, 'RIFF')
  view.setUint32(4, 36 + payload.length, true)
  ascii(8, 'WAVE')
  ascii(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, 24_000, true)
  view.setUint32(28, 48_000, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  ascii(36, 'data')
  view.setUint32(40, payload.length, true)
  const out = new Uint8Array(44 + payload.length)
  out.set(header, 0)
  out.set(payload, 44)
  return out
}
