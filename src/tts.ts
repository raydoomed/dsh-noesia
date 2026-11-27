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
  value = value.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
  value = value.replace(/<[^>]+>/g, ' ')
  value = value.replace(/https?:\/\/\S+/g, ' ')
  value = value.replace(/^\s{0,3}#{1,6}\s+/gm, '')
  value = value.replace(/^\s{0,3}>\s?/gm, '')
  value = value.replace(/^\s{0,3}([-*+]|\d+[.)])\s+/gm, '')
  value = value.replace(/[*_~`]/g, '')
  value = value.replace(/[ \t]+/g, ' ')
  value = value.replace(/\n{2,}/g, '\n')
  return value.trim()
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
