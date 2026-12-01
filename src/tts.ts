import { pcmFromAudioResponse } from './wav.ts'

export interface TtsRequest {
  readonly apiKey: string
  readonly text: string
  readonly voiceId: string
  readonly url: string
  readonly signal: AbortSignal
}

function detailOf(body: string): string {
  try {
    const parsed = JSON.parse(body) as { error?: { message?: string }; message?: string }
    return parsed.error?.message ?? parsed.message ?? body
  } catch {
    return body
  }
}

function mergeBytes(a: Uint8Array, b: Uint8Array): Uint8Array {
  if (a.byteLength === 0) return b
  const joined = new Uint8Array(a.byteLength + b.byteLength)
  joined.set(a, 0)
  joined.set(b, a.byteLength)
  return joined
}

/** Read the TTS PCM body as it arrives and hand complete 16-bit samples to the
 *  caller. DeepSeek returns raw s16le mono PCM; body chunk boundaries are not
 *  guaranteed to align to samples. */
export async function streamSynthesize(
  { apiKey, text, voiceId, url, signal }: TtsRequest,
  onPcm: (pcm: Uint8Array) => void,
): Promise<void> {
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${apiKey}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      text,
      voice_id: voiceId,
      format: 'pcm',
      filter_markdown: true,
    }),
    signal,
  })
  if (!response.ok) {
    const body = await response.text().catch(() => '')
    throw new Error(`DeepSeek TTS ${response.status}${body === '' ? '' : `: ${detailOf(body).slice(0, 200)}`}`)
  }
  if (response.body === null) {
    const bytes = pcmFromAudioResponse(new Uint8Array(await response.arrayBuffer()))
    if (bytes.byteLength > 0) onPcm(bytes)
    return
  }
  const reader = response.body.getReader()
  let carry: Uint8Array = new Uint8Array(0)
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (value === undefined || value.byteLength === 0) continue
    const merged = mergeBytes(carry, value)
    const even = merged.byteLength - (merged.byteLength % 2)
    if (even > 0) {
      onPcm(merged.subarray(0, even))
      total += even
    }
    carry = merged.subarray(even)
  }
  if (total === 0 && carry.byteLength === 0) throw new Error('DeepSeek TTS returned empty audio')
}

export async function synthesize({ apiKey, text, voiceId, url, signal }: TtsRequest): Promise<Uint8Array> {
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${apiKey}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      text,
      voice_id: voiceId,
      format: 'pcm',
      filter_markdown: true,
    }),
    signal,
  })
  if (!response.ok) {
    const body = await response.text().catch(() => '')
    throw new Error(`DeepSeek TTS ${response.status}${body === '' ? '' : `: ${detailOf(body).slice(0, 200)}`}`)
  }
  const bytes = new Uint8Array(await response.arrayBuffer())
  if (bytes.byteLength === 0) throw new Error('DeepSeek TTS returned empty audio')
  return pcmFromAudioResponse(bytes)
}

export function sanitizeForSpeech(text: string): string {
  let value = text
  value = value.replace(/```[\s\S]*?```/g, ' ')
  value = value.replace(/~~~[\s\S]*?~~~/g, ' ')
  value = value.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')

  // GFM tables are structural, not prose. Drop rows and separator lines before
  // the generic link/emphasis cleanup; otherwise cells and pipes reach TTS and
  // can turn into a "No readable text" 400.
  let hadTable = false
  const rows = value.split('\n')
  const kept: string[] = []
  for (const row of rows) {
    const trimmed = row.trim()
    const separator = /^\|?[\s:|-]+\|[\s:|-]*$/.test(trimmed) && trimmed.includes('|')
    const tableRow = /^\|.*\|\s*$/.test(trimmed) || (trimmed.split('|').length >= 3)
    if ((separator || tableRow) && trimmed.includes('|')) {
      hadTable = true
      continue
    }
    kept.push(row)
  }
  value = kept.join('\n')

  value = value.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
  value = value.replace(/<[^>]+>/g, ' ')
  value = value.replace(/https?:\/\/\S+/g, ' ')
  value = value.replace(/^\s{0,3}#{1,6}\s+/gm, '')
  value = value.replace(/^\s{0,3}>\s?/gm, '')
  value = value.replace(/^\s{0,3}([-*+]|\d+[.)])\s+/gm, '')
  value = value.replace(/[*_~`]/g, '')
  value = value.replace(/[ \t]+/g, ' ')
  value = value.replace(/\n{2,}/g, '\n')
  const cleaned = value.trim()
  if (cleaned === '' && hadTable) return '表格内容在屏幕上，请查看聊天区。'
  return cleaned
}

const BREAKS = /[。！？!?；;\n]/

/** Split long replies at sentence boundaries so each TTS request stays bounded. */
export function chunkForSpeech(text: string, maxChars: number): string[] {
  const value = text.trim()
  if (value === '') return []
  const chunks: string[] = []
  let rest = value
  while (rest.length > maxChars) {
    let cut = -1
    for (let index = Math.min(maxChars, rest.length - 1); index > 0; index -= 1) {
      if (BREAKS.test(rest[index - 1] as string)) {
        cut = index
        break
      }
    }
    if (cut < Math.floor(maxChars / 2)) cut = maxChars
    chunks.push(rest.slice(0, cut).trim())
    rest = rest.slice(cut).trim()
  }
  if (rest !== '') chunks.push(rest)
  return chunks.filter((chunk) => chunk !== '')
}
