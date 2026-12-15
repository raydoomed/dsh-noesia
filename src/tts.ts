import { isWav, pcmFromAudioResponse } from './wav.ts'

export interface TtsRequest {
  readonly apiKey: string
  readonly text: string
  readonly voiceId: string
  readonly url: string
  readonly signal: AbortSignal
}

// Retry budget for failures that happen before any audio body is read. A
// request that dies mid-stream is NOT retried: the browser has already played
// part of it, and replaying the whole segment would repeat words.
const RETRY_ATTEMPTS = 2
const RETRY_BASE_MS = 400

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

function retryableStatus(status: number): boolean {
  return status === 429 || status >= 500
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve) => {
    if (signal.aborted) {
      resolve()
      return
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    const finish = (): void => {
      if (timer !== undefined) clearTimeout(timer)
      signal.removeEventListener('abort', finish)
      resolve()
    }
    timer = setTimeout(finish, ms)
    signal.addEventListener('abort', finish, { once: true })
  })
}

async function requestSpeech({ apiKey, text, voiceId, url, signal }: TtsRequest): Promise<Response> {
  for (let attempt = 0; ; attempt += 1) {
    let response: Response
    try {
      response = await fetch(url, {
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
    } catch (error) {
      // undici reports connection failures as TypeError; AbortError is not one.
      if (signal.aborted || attempt >= RETRY_ATTEMPTS || !(error instanceof TypeError)) throw error
      await pause(RETRY_BASE_MS * 2 ** attempt, signal)
      continue
    }
    if (response.ok) return response
    const body = await response.text().catch(() => '')
    const error = new Error(`DeepSeek TTS ${response.status}${body === '' ? '' : `: ${detailOf(body).slice(0, 200)}`}`)
    if (!retryableStatus(response.status) || attempt >= RETRY_ATTEMPTS || signal.aborted) throw error
    await pause(RETRY_BASE_MS * 2 ** attempt, signal)
  }
}

/** Read the TTS PCM body as it arrives and hand complete 16-bit samples to the
 *  caller. DeepSeek returns raw s16le mono PCM; body chunk boundaries are not
 *  guaranteed to align to samples. */
export async function streamSynthesize(request: TtsRequest, onPcm: (pcm: Uint8Array) => void): Promise<void> {
  const response = await requestSpeech(request)
  if (response.body === null) {
    const bytes = pcmFromAudioResponse(new Uint8Array(await response.arrayBuffer()))
    if (bytes.byteLength > 0) onPcm(bytes)
    return
  }
  const reader = response.body.getReader()
  let carry: Uint8Array = new Uint8Array(0)
  let total = 0
  // Hold the first bytes until the payload is known to be raw PCM or WAV: a WAV
  // body must be normalized as a whole, while raw PCM keeps streaming.
  let pending: Uint8Array = new Uint8Array(0)
  let formatKnown = false
  const emitPcm = (chunk: Uint8Array): void => {
    const merged = mergeBytes(carry, chunk)
    const even = merged.byteLength - (merged.byteLength % 2)
    if (even > 0) {
      onPcm(merged.subarray(0, even))
      total += even
    }
    carry = merged.subarray(even)
  }
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (value === undefined || value.byteLength === 0) continue
    if (formatKnown) {
      emitPcm(value)
      continue
    }
    pending = mergeBytes(pending, value)
    if (pending.byteLength < 12) continue
    formatKnown = true
    if (isWav(pending)) {
      let all = pending
      for (;;) {
        const rest = await reader.read()
        if (rest.done) break
        if (rest.value !== undefined && rest.value.byteLength > 0) all = mergeBytes(all, rest.value)
      }
      const pcm = pcmFromAudioResponse(all)
      if (pcm.byteLength > 0) onPcm(pcm)
      return
    }
    emitPcm(pending)
    pending = new Uint8Array(0)
  }
  if (!formatKnown && pending.byteLength > 0) emitPcm(pending)
  if (total === 0 && carry.byteLength === 0) throw new Error('DeepSeek TTS returned empty audio')
}

export function sanitizeForSpeech(text: string): string {
  let value = text
  value = value.replace(/```[\s\S]*?```/g, ' ')
  value = value.replace(/~~~[\s\S]*?~~~/g, ' ')
  value = value.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')

  // GFM tables are structural, not prose. Drop only lines that belong to a real
  // table: a separator row (`| --- | --- |`), its pipe neighbours, or a row
  // bordered by pipes on both ends. A sentence that merely contains pipes is
  // prose and must stay readable.
  let hadTable = false
  const rows = value.split('\n')
  const drop = new Array<boolean>(rows.length).fill(false)
  const separatorAt = (index: number): boolean => {
    const line = rows[index]?.trim() ?? ''
    return line.includes('|') && /^\|?[\s:|-]+\|[\s:|-]*$/.test(line) && line.includes('-')
  }
  const pipeAt = (index: number): boolean => {
    const line = rows[index]
    return line !== undefined && line.trim() !== '' && line.includes('|')
  }
  for (let index = 0; index < rows.length; index += 1) {
    const bordered = /^\|.*\|\s*$/.test((rows[index] ?? '').trim())
    if (!bordered && !separatorAt(index)) continue
    drop[index] = true
    hadTable = true
    let up = index - 1
    while (up >= 0 && pipeAt(up)) {
      drop[up] = true
      up -= 1
    }
    let down = index + 1
    while (down < rows.length && pipeAt(down)) {
      drop[down] = true
      down += 1
    }
  }
  value = rows.filter((_, index) => drop[index] !== true).join('\n')

  value = value.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
  value = value.replace(/<[^>]+>/g, ' ')
  value = value.replace(/https?:\/\/\S+/g, ' ')
  value = value.replace(/^\s{0,3}#{1,6}\s+/gm, '')
  value = value.replace(/^\s{0,3}>\s?/gm, '')
  value = value.replace(/^\s{0,3}([-*+]|\d+[.)])\s+/gm, '')
  value = value.replace(/[*_~`]/g, '')
  value = value.replace(/[ \t]+/g, ' ')
  value = value.replace(/ *\n */g, '\n')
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

/** Keep the reply inside the configured speech budget without cutting the last
 *  sentence in half: prefer the last sentence break in the back half. */
export function truncateForSpeech(text: string, maxChars: number): string {
  const value = text.trim()
  if (value.length <= maxChars) return value
  const head = value.slice(0, maxChars)
  for (let index = head.length - 1; index >= Math.floor(maxChars / 2); index -= 1) {
    if (BREAKS.test(head[index - 1] as string)) return head.slice(0, index).trim()
  }
  return head.trim()
}
