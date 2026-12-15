import { readFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import type { CompanionConfig } from './config.ts'

const IMAGE_PATH = new URL('../assets/greenscreen/noesia_greenscreen.png', import.meta.url)
const FRAME_BYTES = 960 // 20 ms of 24 kHz / 16-bit / mono PCM
const FRAME_MS = 20

export interface RtcCredentials {
  readonly provider: string
  readonly appId: string
  readonly channelId: string
  readonly userId: string
  readonly token: string
  readonly expireAt?: number
}

export interface LiveSession {
  readonly liveId: string
  readonly clientSecret: string
  readonly rtc: RtcCredentials | undefined
  readonly raw: unknown
}

interface RawResponse {
  readonly live?: { readonly id?: string }
  readonly client_secret?: string
  readonly rtc?: Record<string, unknown>
  readonly managed_rtc?: Record<string, unknown>
}

function textOf(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : typeof value === 'number' ? String(value) : undefined
}

function rtcOf(raw: Record<string, unknown> | undefined): RtcCredentials | undefined {
  if (raw === undefined) return undefined
  const appId = textOf(raw.app_id ?? raw.appId) ?? ''
  const channelId = textOf(raw.channel_id ?? raw.channelId) ?? ''
  const userId = textOf(raw.user_id ?? raw.userId) ?? ''
  const token = textOf(raw.token) ?? ''
  if (channelId === '' || userId === '' || token === '') return undefined
  const expire = Number(raw.token_expire_at ?? raw.tokenExpireAt ?? 0)
  return {
    provider: textOf(raw.provider) ?? 'artc',
    appId,
    channelId,
    userId,
    token,
    ...(Number.isFinite(expire) && expire > 0 ? { expireAt: expire } : {}),
  }
}

function rtcFrom(value: unknown, depth = 0): RtcCredentials | undefined {
  if (depth > 4 || value === null || typeof value !== 'object') return undefined
  const record = value as Record<string, unknown>
  const direct = rtcOf(record)
  if (direct !== undefined) return direct
  for (const key of ['rtc', 'managed_rtc', 'rtc_info', 'customer_rtc', 'live', 'data', 'result']) {
    const found = rtcFrom(record[key], depth + 1)
    if (found !== undefined) return found
  }
  return undefined
}

let imageDataUri: string | undefined

async function avatarDataUri(): Promise<string> {
  if (imageDataUri !== undefined) return imageDataUri
  const image = await readFile(IMAGE_PATH)
  imageDataUri = `data:image/png;base64,${image.toString('base64')}`
  return imageDataUri
}

export function billedSeconds(value: unknown): number | undefined {
  if (value === null || typeof value !== 'object') return undefined
  const record = value as Record<string, unknown>
  for (const key of ['billed_seconds', 'billedSeconds', 'duration_seconds']) {
    const raw = record[key]
    if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) return Math.round(raw)
  }
  for (const key of ['live', 'data', 'result', 'usage', 'billing']) {
    const found = billedSeconds(record[key])
    if (found !== undefined) return found
  }
  return undefined
}

export async function createLive(config: CompanionConfig, signal: AbortSignal): Promise<LiveSession> {
  const image = await avatarDataUri()
  const response = await fetch(`${config.viduApiHost}/live/s_avatar/component`, {
    method: 'POST',
    headers: {
      authorization: `Token ${config.viduApiKey}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      model: config.viduModel,
      image_uri: image,
      managed_rtc: { provider: 'artc' },
      // Runtime action matching is opt-in: `enabled` defaults to false, so
      // sending only library_id still leaves gestures disabled.
      action: { enabled: true, library_id: '0' },
    }),
    signal,
  })
  const body = await response.text()
  if (!response.ok) throw new Error(`Vidu ${response.status}: ${body.slice(0, 300)}`)
  let parsed: RawResponse
  try {
    parsed = JSON.parse(body) as RawResponse
  } catch {
    throw new Error(`Vidu returned non-JSON: ${body.slice(0, 200)}`)
  }
  const liveId = textOf(parsed.live?.id)
  const clientSecret = textOf(parsed.client_secret)
  if (liveId === undefined || clientSecret === undefined) {
    throw new Error(`Vidu response missing live.id/client_secret: ${body.slice(0, 300)}`)
  }
  const rtc = rtcFrom(parsed)
  return { liveId, clientSecret, rtc, raw: parsed }
}

export async function readBilling(config: CompanionConfig, liveId: string, signal: AbortSignal): Promise<number | undefined> {
  const response = await fetch(`${config.viduApiHost}/live/v1/lives/${encodeURIComponent(liveId)}`, {
    headers: { authorization: `Token ${config.viduApiKey}` },
    signal,
  })
  if (!response.ok) return undefined
  const body = await response.text()
  try {
    return billedSeconds(JSON.parse(body) as unknown)
  } catch {
    return undefined
  }
}

export interface StreamHooks {
  onLost(reason: string): void
}

function abortError(): Error {
  const error = new Error('aborted')
  error.name = 'AbortError'
  return error
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(abortError())
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, Math.max(0, ms))
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(abortError())
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

function delay(ms: number): Promise<void> {
  return new Promise<void>((resolve) => { setTimeout(resolve, Math.max(0, ms)) })
}

export class ViduStream {
  private readonly live: LiveSession
  private readonly apiHost: string
  private readonly hooks: StreamHooks
  private socket: WebSocket | undefined
  private ready = false
  private closed = false
  private intentional = false
  private seq = 0
  private generation = 0
  private speaking = false
  private speechQueue: Uint8Array[] = []
  private speechBytes = 0
  private speechDone = true
  private speechGeneration = 0
  private writer: Promise<void> | undefined
  private silenceTimer: ReturnType<typeof setInterval> | undefined
  private attempts = 0
  private retryTimer: ReturnType<typeof setTimeout> | undefined
  private initResolve: (() => void) | undefined
  private initReject: ((error: Error) => void) | undefined
  private readonly connId = randomUUID().replaceAll('-', '')

  constructor(live: LiveSession, apiHost: string, hooks: StreamHooks) {
    this.live = live
    this.apiHost = apiHost
    this.hooks = hooks
  }

  async open(signal: AbortSignal): Promise<void> {
    const wsBase = this.apiHost.replace(/^http/, 'ws')
    const url = `${wsBase}/live/v1/external-lives/${encodeURIComponent(this.live.liveId)}/stream`
      + `?conn_id=${encodeURIComponent(this.connId)}`
      + `&client_secret=${encodeURIComponent(this.live.clientSecret)}`
    const socket = new WebSocket(url)
    this.socket = socket
    await new Promise<void>((resolve, reject) => {
      const onOpen = (): void => { cleanup(); resolve() }
      const onError = (): void => { cleanup(); reject(new Error('Vidu control socket failed to open')) }
      const onAbort = (): void => { cleanup(); reject(abortError()) }
      const cleanup = (): void => {
        socket.removeEventListener('open', onOpen)
        socket.removeEventListener('error', onError)
        signal.removeEventListener('abort', onAbort)
      }
      socket.addEventListener('open', onOpen)
      socket.addEventListener('error', onError)
      signal.addEventListener('abort', onAbort, { once: true })
    })
    if (signal.aborted) throw abortError()

    socket.addEventListener('message', (event: MessageEvent) => { this.receive(event.data) })
    socket.addEventListener('close', () => {
      if (this.intentional) return
      this.closed = true
      this.release(new Error('Vidu control socket closed'))
    })
    socket.addEventListener('error', () => {
      if (this.intentional) return
      this.closed = true
      this.release(new Error('Vidu control socket error'))
    })

    await this.initialize(signal)
  }

  private initialize(signal: AbortSignal): Promise<void> {
    if (this.ready) return Promise.resolve()
    return new Promise<void>((resolve, reject) => {
      this.initResolve = resolve
      this.initReject = reject
      const onAbort = (): void => {
        signal.removeEventListener('abort', onAbort)
        reject(abortError())
      }
      signal.addEventListener('abort', onAbort, { once: true })
      this.sendInit()
    })
  }

  private sendInit(): void {
    if (this.closed) return
    if (this.attempts >= 12) {
      this.release(new Error('Vidu conn_init timed out'))
      return
    }
    this.attempts += 1
    this.sendJson({
      type: 1,
      live_id: this.live.liveId,
      conn_id: this.connId,
      seq_id: ++this.seq,
      payload: { conn_init: { version: 1 } },
    })
    if (this.retryTimer !== undefined) clearTimeout(this.retryTimer)
    this.retryTimer = setTimeout(() => {
      if (!this.ready && !this.closed) this.sendInit()
    }, 2_000)
    this.retryTimer.unref?.()
  }

  private release(error?: Error): void {
    if (this.retryTimer !== undefined) clearTimeout(this.retryTimer)
    this.retryTimer = undefined
    const reject = this.initReject
    this.initReject = undefined
    this.initResolve = undefined
    if (reject !== undefined) {
      reject(error ?? new Error('Vidu stream closed'))
    } else if (error !== undefined && !this.intentional) {
      this.hooks.onLost(error.message)
    }
  }

  private receive(data: unknown): void {
    if (typeof data !== 'string') return
    let message: Record<string, unknown>
    try {
      message = JSON.parse(data) as Record<string, unknown>
    } catch {
      return
    }
    const type = message.type
    if (type === 2 || message.event === 'conn_init_ack') {
      const payload = (message.payload ?? {}) as Record<string, unknown>
      const ack = (payload.conn_init_ack ?? message) as Record<string, unknown>
      const success = ack.success === true
      const code = typeof ack.error_code === 'string' ? ack.error_code : ''
      if (success) {
        this.ready = true
        const resolve = this.initResolve
        this.initResolve = undefined
        this.initReject = undefined
        if (this.retryTimer !== undefined) clearTimeout(this.retryTimer)
        this.retryTimer = undefined
        resolve?.()
        return
      }
      if (code === 'NOT_READY') {
        if (this.retryTimer !== undefined) clearTimeout(this.retryTimer)
        this.retryTimer = setTimeout(() => {
          if (!this.closed && !this.ready) this.sendInit()
        }, 2_000)
        this.retryTimer.unref?.()
        return
      }
      this.release(new Error(`Vidu conn_init failed${code === '' ? '' : `: ${code}`}`))
      return
    }
    if (type === 6 || message.event === 'force_hangup') {
      this.closed = true
      this.release(new Error('Vidu ended the session'))
    }
  }

  get isReady(): boolean {
    return this.ready && !this.closed
  }

  async prime(seconds: number, signal: AbortSignal): Promise<void> {    if (!this.isReady || seconds <= 0) return
    const frames = Math.ceil((seconds * 1000) / FRAME_MS)
    const silence = new Uint8Array(FRAME_BYTES)
    const started = performance.now()
    for (let index = 0; index < frames; index += 1) {
      if (signal.aborted) throw abortError()
      if (this.closed) return
      const target = started + index * FRAME_MS
      const wait = target - performance.now()
      if (wait > 0) await sleep(wait, signal)
      this.sendBinary(silence)
    }
  }

  /** type=9: the user's transcript, used by Vidu to drive gestures. */
  notifyUser(text: string): void {
    if (!this.isReady || text.trim() === '') return
    this.sendJson({
      type: 9,
      live_id: this.live.liveId,
      conn_id: this.connId,
      seq_id: ++this.seq,
      payload: {
        text_msg: {
          msg_id: randomUUID(),
          content: text.slice(0, 10_000),
          timestamp: Date.now(),
        },
      },
    })
  }

  /** type=15: return the avatar to the closed-mouth idle pose. No ack. */
  resetBaseline(): void {
    if (!this.isReady) return
    this.sendJson({
      type: 15,
      live_id: this.live.liveId,
      conn_id: this.connId,
      seq_id: ++this.seq,
    })
  }

  /** Keep PCM flowing between replies. Without it the renderer can hold the
   *  last action frame (e.g. a heart gesture) instead of showing the reset. */
  startSilence(): void {
    if (this.silenceTimer !== undefined) return
    const silence = new Uint8Array(FRAME_BYTES)
    this.silenceTimer = setInterval(() => {
      if (this.closed || this.speaking) return
      this.sendBinary(silence)
    }, FRAME_MS)
    this.silenceTimer.unref?.()
  }

  /** Start one spoken reply. Text signals go out before any audio; PCM can
   *  then be appended as the TTS stream produces it. */
  async beginSpeech(text: string, signal: AbortSignal, userText?: string): Promise<void> {
    if (!this.isReady) throw new Error('Vidu stream is not ready')
    this.speaking = true
    const generation = ++this.generation
    this.speechGeneration = generation
    this.speechQueue = []
    this.speechBytes = 0
    this.speechDone = false
    try {
      // The renderer waits for an audio stream before it starts the video; a
      // short silent lead also prevents the first spoken phoneme being dropped.
      await this.prime(0.2, signal)
      if (this.closed || generation !== this.generation) return
      if (userText !== undefined && userText.trim() !== '') this.notifyUser(userText)
      this.sendJson({
        type: 10,
        live_id: this.live.liveId,
        conn_id: this.connId,
        seq_id: ++this.seq,
        payload: {
          text_msg: {
            msg_id: randomUUID(),
            content: text.slice(0, 10_000),
            timestamp: Date.now(),
          },
        },
      })
      await sleep(80, signal)
      if (this.closed || generation !== this.generation) return
      this.writer = this.writeSpeech(generation)
    } catch (error) {
      if (generation === this.generation) this.speaking = false
      throw error
    }
  }

  /** Append PCM while `beginSpeech`/`endSpeech` brackets the reply. */
  pushPcm(pcm: Uint8Array): void {
    if (!this.speaking || this.closed || pcm.byteLength === 0) return
    const copy = pcm.slice()
    this.speechQueue.push(copy)
    this.speechBytes += copy.byteLength
  }

  /** Mark the reply complete and wait until every queued frame was paced out. */
  async endSpeech(signal: AbortSignal): Promise<void> {
    this.speechDone = true
    const generation = this.speechGeneration
    const writer = this.writer
    this.writer = undefined
    if (writer !== undefined) await writer
    if (this.closed || generation !== this.generation) {
      this.speaking = false
      return
    }
    // Let the last action beat finish under continuous silence, then reset.
    await sleep(250, signal).catch(() => undefined)
    if (!this.closed && generation === this.generation) this.resetBaseline()
    this.speaking = false
  }

  private async writeSpeech(generation: number): Promise<void> {
    let nextFrameAt = performance.now()
    const silence = new Uint8Array(FRAME_BYTES)
    while (!this.closed && generation === this.generation) {
      if (this.speechDone && this.speechBytes === 0) return
      const wait = nextFrameAt - performance.now()
      if (wait > 0) await delay(wait)
      if (this.closed || generation !== this.generation) return

      // Vidu renders continuously. If TTS is slower than real time, keep the
      // 20 ms cadence with silence instead of starving the renderer; otherwise
      // its video clock runs ahead of the audio and the two never re-align.
      const frame = this.speechBytes >= FRAME_BYTES || this.speechDone
        ? this.takeSpeechFrame()
        : null
      this.sendBinary(frame ?? silence)
      nextFrameAt = Math.max(performance.now(), nextFrameAt + FRAME_MS)
    }
  }

  private takeSpeechFrame(): Uint8Array<ArrayBuffer> | null {
    if (this.speechBytes === 0) return null
    const frame = new Uint8Array(FRAME_BYTES)
    let filled = 0
    while (filled < FRAME_BYTES && this.speechQueue.length > 0) {
      const head = this.speechQueue[0] as Uint8Array
      const take = Math.min(FRAME_BYTES - filled, head.byteLength)
      frame.set(head.subarray(0, take), filled)
      filled += take
      this.speechBytes -= take
      if (take === head.byteLength) {
        this.speechQueue.shift()
      } else {
        this.speechQueue[0] = head.subarray(take)
      }
    }
    return filled === 0 ? null : frame
  }

  interrupt(): void {
    this.generation += 1
    this.speaking = false
    this.speechDone = true
    this.speechQueue = []
    this.speechBytes = 0
    this.sendJson({
      type: 7,
      live_id: this.live.liveId,
      conn_id: this.connId,
      seq_id: ++this.seq,
      payload: {},
    })
    this.resetBaseline()
  }

  hangup(): void {
    if (this.closed) return
    this.intentional = true
    this.sendJson({
      type: 5,
      live_id: this.live.liveId,
      conn_id: this.connId,
      seq_id: ++this.seq,
      payload: { hangup: { hangup_reason: 'client_hangup' } },
    })
    this.close()
  }

  close(): void {
    this.closed = true
    this.intentional = true
    this.speaking = false
    this.speechDone = true
    this.speechQueue = []
    this.speechBytes = 0
    if (this.silenceTimer !== undefined) clearInterval(this.silenceTimer)
    this.silenceTimer = undefined
    if (this.retryTimer !== undefined) clearTimeout(this.retryTimer)
    this.retryTimer = undefined
    this.release(new Error('Vidu stream closed'))
    try {
      this.socket?.close()
    } catch {
      /* already gone */
    }
  }

  private sendJson(message: unknown): void {
    if (this.closed) return
    try {
      this.socket?.send(JSON.stringify(message))
    } catch {
      /* socket already gone */
    }
  }

  private sendBinary(frame: Uint8Array<ArrayBuffer>): void {
    if (this.closed) return
    try {
      this.socket?.send(frame)
    } catch {
      /* socket already gone */
    }
  }
}
