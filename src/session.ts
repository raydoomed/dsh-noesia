import type { CompanionConfig } from './config.ts'
import { hasAvatar, hasSpeech } from './config.ts'
import { createLive, readBilling, ViduStream } from './vidu.ts'
import { chunkForSpeech, sanitizeForSpeech, streamSynthesize, truncateForSpeech } from './tts.ts'
import type { CompanionMode, CompanionPhase, CompanionState } from './state.ts'

const MAX_SPEECH_MS = 120_000
const PCM_BYTES_PER_MS = 48
// Fade the end of every TTS segment to zero. Each segment is a separate HTTP
// response and often ends at a non-zero sample; starting the next segment after
// a network gap is then an audible click. Eight milliseconds is short enough
// not to clip speech and long enough to remove the step.
const SEGMENT_FADE_BYTES = Math.round(PCM_BYTES_PER_MS * 8)
// Roughly 30–45 seconds of Chinese speech. Long TTS responses and very large
// requests are where the service starts truncating or looping; keep each
// request/segment close to the official read-aloud pacing.
const VOICE_SEGMENT_CHARS = 240

interface Job {
  readonly text: string
}

export interface PcmChunk {
  readonly pcm: Uint8Array
}

/** `null` stops the browser-side PCM queue immediately. */
export type PcmPublisher = (chunk: PcmChunk | null) => void

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function isAbort(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError'
}

function joinPcm(a: Uint8Array, b: Uint8Array): Uint8Array {
  if (a.byteLength === 0) return b
  if (b.byteLength === 0) return a
  const out = new Uint8Array(a.byteLength + b.byteLength)
  out.set(a, 0)
  out.set(b, a.byteLength)
  return out
}

/** Linear fade to zero over the final samples of one TTS segment. */
function fadeOutPcm(input: Uint8Array): Uint8Array {
  const out = input.slice()
  const samples = Math.floor(out.byteLength / 2)
  const fade = Math.min(Math.floor(SEGMENT_FADE_BYTES / 2), samples)
  if (fade <= 0) return out
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength)
  for (let i = 0; i < fade; i += 1) {
    const index = (samples - fade + i) * 2
    const value = view.getInt16(index, true)
    view.setInt16(index, Math.round(value * (i / fade)), true)
  }
  return out
}

function isEmptySpeech(error: unknown): boolean {
  return /No readable text|no_content/i.test(messageOf(error))
}

function abortError(): Error {
  const error = new Error('aborted')
  error.name = 'AbortError'
  return error
}

function waitFor(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve) => {
    if (signal.aborted) {
      resolve()
      return
    }
    const timer = setTimeout(resolve, ms)
    signal.addEventListener('abort', () => {
      clearTimeout(timer)
      resolve()
    }, { once: true })
  })
}

export type StatePublisher = (state: CompanionState) => void

export class CompanionSession {
  private readonly config: CompanionConfig
  private readonly sessionId: string
  private readonly publish: StatePublisher
  private readonly publishPcm: PcmPublisher | undefined
  private phase: CompanionPhase = 'idle'
  private enabled = false
  private mode: CompanionMode = 'vidu'
  private speaking = false
  private thinking = false
  private error: string | null = null
  private billed: number | null = null
  private rtc: CompanionState['rtc'] = null
  private stream: ViduStream | undefined
  private liveId: string | undefined
  private connectPromise: Promise<ViduStream> | undefined
  private connectAbort: AbortController | undefined
  private currentAbort: AbortController | undefined
  private generation = 0
  private pumping = false
  private watchers = 0
  private disposed = false
  private queue: Job[] = []
  private pendingUserText: string | undefined

  constructor(config: CompanionConfig, sessionId: string, publish: StatePublisher, publishPcm?: PcmPublisher) {
    this.config = config
    this.sessionId = sessionId
    this.publish = publish
    this.publishPcm = publishPcm
  }

  get voiceReady(): boolean {
    return hasSpeech(this.config)
  }

  get viduReady(): boolean {
    return hasAvatar(this.config)
  }

  get configured(): boolean {
    return this.voiceReady
  }

  get watcherCount(): number {
    return this.watchers
  }

  setWatchers(count: number): void {
    this.watchers = Math.max(0, count)
    if (this.watchers === 0) {
      this.queue = []
      this.interrupt()
    }
  }

  state(): CompanionState {
    return {
      sessionId: this.sessionId,
      configured: this.voiceReady || this.viduReady,
      voiceReady: this.voiceReady,
      viduReady: this.viduReady,
      mode: this.enabled ? this.mode : null,
      phase: this.phase,
      speaking: this.speaking,
      thinking: this.thinking,
      voiceId: this.config.voiceId,
      rtc: this.rtc,
      billed: this.billed,
      error: this.error,
    }
  }

  /** Republish after a live configuration change. */
  refresh(): void {
    this.publish(this.state())
  }

  enqueue(rawText: string): void {
    if (this.disposed || !this.voiceReady || !this.enabled) return
    const text = truncateForSpeech(sanitizeForSpeech(rawText), this.config.maxSpeakChars)
    if (text === '') {
      if (this.thinking) {
        this.thinking = false
        this.publish(this.state())
      }
      return
    }
    this.error = null
    if (this.speaking || this.queue.length > 0) {
      // A new assistant message supersedes anything still queued/playing. DSH can
      // emit more than one assistant message in a turn; reading old audio after
      // the visible reply has moved on makes the voice look out of sync.
      this.interrupt()
    }
    this.queue.push({ text })
    void this.pump()
  }

  async connect(mode: CompanionMode = 'vidu'): Promise<void> {
    if (this.disposed) {
      this.publish(this.state())
      return
    }
    if (!this.voiceReady) throw new Error('DeepSeek TTS is not configured')
    if (mode === 'vidu' && !this.viduReady) throw new Error('Vidu is not configured')
    this.mode = mode
    this.enabled = true
    this.error = null
    this.billed = null
    this.thinking = false
    if (mode === 'voice') {
      // No Vidu session is created in this mode: only the host TTS stream is used.
      // A Vidu stream left over from another mode must not keep billing.
      if (this.stream !== undefined) {
        const stream = this.stream
        this.stream = undefined
        this.liveId = undefined
        stream.hangup()
      }
      this.rtc = null
      this.phase = 'live'
      this.publish(this.state())
      return
    }
    try {
      await this.ensureLive()
      this.publish(this.state())
    } catch (error) {
      if (isAbort(error)) {
        // A connect timeout aborts ensureLive; without this the UI would stay
        // on "connecting" until the user hangs up manually.
        if (this.phase === 'connecting') {
          this.phase = 'idle'
          this.enabled = false
          this.publish(this.state())
        }
        return
      }
      this.enabled = false
      this.phase = 'idle'
      this.error = messageOf(error).slice(0, 300)
      this.publish(this.state())
    }
  }

  /** The user transcript is held until the reply starts, matching the Vidu
   *  reference flow: type=9 immediately before type=10 + PCM. */
  userSaid(text: string): void {
    const value = text.trim()
    if (value === '') return
    this.pendingUserText = value.slice(0, 2_000)
    this.interrupt()
    if (this.enabled && !this.disposed) {
      this.thinking = true
      this.publish(this.state())
    }
  }

  interrupt(): void {
    this.generation += 1
    this.currentAbort?.abort()
    this.currentAbort = undefined
    this.queue = []
    this.publishPcm?.(null)
    this.thinking = false
    if (this.speaking) {
      this.speaking = false
      this.publish(this.state())
    }
    this.stream?.interrupt()
  }

  async hangup(reason: string): Promise<void> {
    this.generation += 1
    this.currentAbort?.abort()
    this.currentAbort = undefined
    this.connectAbort?.abort()
    this.connectAbort = undefined
    this.queue = []
    this.enabled = false
    this.pendingUserText = undefined
    this.publishPcm?.(null)
    const stream = this.stream
    const liveId = this.liveId
    this.stream = undefined
    this.liveId = undefined
    this.rtc = null
    this.speaking = false
    this.thinking = false
    this.phase = 'idle'
    this.publish(this.state())
    stream?.hangup()
    if (reason !== 'muted' && reason !== 'disposed' && liveId !== undefined && this.viduReady) {
      try {
        const seconds = await readBilling(this.config, liveId, AbortSignal.timeout(5_000))
        if (seconds !== undefined) {
          this.billed = seconds
          this.publish(this.state())
        }
      } catch {
        /* billing is best effort */
      }
    }
  }

  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    this.watchers = 0
    await this.hangup('disposed')
  }

  private async pump(): Promise<void> {
    if (this.pumping || this.disposed) return
    this.pumping = true
    try {
      while (this.queue.length > 0 && !this.disposed) {
        if (!this.enabled) {
          this.queue = []
          break
        }
        const job = this.queue.shift()
        if (job === undefined) break
        const generation = this.generation
        const abort = new AbortController()
        this.currentAbort = abort
        try {
          if (this.mode === 'voice') {
            if (this.publishPcm === undefined) throw new Error('PCM playback is not available')
            await this.speakStream(job.text, abort.signal, generation)
            if (generation !== this.generation) continue
            this.speaking = false
            this.publish(this.state())
            continue
          }
          const live = await this.ensureLive()
          if (generation !== this.generation || !this.enabled) continue
          await this.speakVidu(live, job.text, abort.signal, generation)
          if (generation !== this.generation) continue
          this.speaking = false
          this.publish(this.state())
        } catch (error) {
          if (isAbort(error) || generation !== this.generation) continue
          this.speaking = false
          this.thinking = false
          this.error = messageOf(error).slice(0, 300)
          if (this.mode === 'voice' && this.enabled) {
            // The voice call has no remote session to repair: report the failure
            // and stay connected so the next message can try again.
            this.queue = []
            this.publish(this.state())
            break
          }
          this.phase = this.stream === undefined ? 'idle' : this.phase
          this.publish(this.state())
          await this.hangup('error')
          break
        } finally {
          if (this.currentAbort === abort) this.currentAbort = undefined
        }
      }
    } finally {
      this.pumping = false
    }
  }

  private async ensureLive(): Promise<ViduStream> {
    if (this.stream?.isReady === true) return this.stream
    if (this.connectPromise !== undefined) return this.connectPromise
    const abort = new AbortController()
    this.connectAbort = abort
    const timeout = setTimeout(() => abort.abort(new Error('Vidu connection timed out')), 20_000)
    timeout.unref?.()
    this.phase = 'connecting'
    this.error = null
    this.billed = null
    this.publish(this.state())
    const promise = (async (): Promise<ViduStream> => {
      const live = await createLive(this.config, abort.signal)
      if (abort.signal.aborted) throw abortError()
      this.liveId = live.liveId
      this.rtc = live.rtc ?? null
      this.publish(this.state())
      const stream = new ViduStream(live, this.config.viduApiHost, {
        onLost: (reason) => { this.lost(stream, reason) },
      })
      try {
        await stream.open(abort.signal)
      } catch (error) {
        stream.close()
        throw error
      }
      if (abort.signal.aborted) {
        stream.close()
        throw abortError()
      }
      // The component renderer starts its video after the audio stream opens;
      // a short silent lead also keeps the idle picture live.
      await stream.prime(0.3, abort.signal)
      if (abort.signal.aborted) {
        stream.close()
        throw abortError()
      }
      // prime() is a no-op once the socket closed, so check readiness before
      // claiming a live session.
      if (!stream.isReady) {
        stream.close()
        throw new Error('Vidu stream closed during connect')
      }
      stream.startSilence()
      stream.resetBaseline()
      this.stream = stream
      this.phase = 'live'
      this.publish(this.state())
      return stream
    })()
    this.connectPromise = promise
    try {
      return await promise
    } finally {
      clearTimeout(timeout)
      if (this.connectPromise === promise) this.connectPromise = undefined
      if (this.connectAbort === abort) this.connectAbort = undefined
    }
  }

  private lost(stream: ViduStream, reason: string): void {
    if (this.stream !== stream) return
    this.stream = undefined
    this.liveId = undefined
    this.rtc = null
    this.speaking = false
    this.thinking = false
    this.enabled = false
    this.phase = 'idle'
    this.error = reason
    this.publishPcm?.(null)
    this.currentAbort?.abort()
    this.currentAbort = undefined
    this.publish(this.state())
  }

  /** Voice mode forwards PCM to the browser as it arrives. The browser queues
   *  it with Web Audio, so playback can start before the full reply is
   *  synthesized. Each HTTP request is still sentence-sized, matching the
   *  official read-aloud pacing and avoiding one huge TTS body. */
  private async speakStream(text: string, signal: AbortSignal, generation: number): Promise<void> {
    const chunks = chunkForSpeech(text, VOICE_SEGMENT_CHARS)
    let started = false
    let playbackStart = 0
    let spokenBytes = 0
    for (const chunk of chunks) {
      let tail = new Uint8Array(0)
      const emit = (pcm: Uint8Array): void => {
        if (signal.aborted || generation !== this.generation) return
        if (pcm.byteLength === 0) return
        const remaining = MAX_SPEECH_MS * PCM_BYTES_PER_MS - spokenBytes
        if (remaining <= 0) return
        const capped = pcm.byteLength > remaining ? pcm.subarray(0, remaining) : pcm
        if (capped.byteLength === 0) return
        spokenBytes += capped.byteLength
        if (!started) {
          started = true
          playbackStart = Date.now()
          this.speaking = true
          this.thinking = false
          this.error = null
          this.publish(this.state())
        }
        this.publishPcm?.({ pcm: capped })
      }
      const feed = (pcm: Uint8Array, end: boolean): void => {
        const data = tail.byteLength > 0 ? joinPcm(tail, pcm) : pcm
        tail = new Uint8Array(0)
        if (data.byteLength === 0) return
        if (end) {
          emit(fadeOutPcm(data))
          return
        }
        const keep = Math.min(SEGMENT_FADE_BYTES, data.byteLength)
        const body = data.subarray(0, data.byteLength - keep)
        tail = data.slice(data.byteLength - keep)
        if (body.byteLength > 0) emit(body)
      }
      try {
        await streamSynthesize({
          apiKey: this.config.deepseekApiKey,
          text: chunk,
          voiceId: this.config.voiceId,
          url: this.config.deepseekTtsUrl,
          signal,
        }, (pcm) => { feed(pcm, false) })
        feed(new Uint8Array(0), true)
      } catch (error) {
        if (isEmptySpeech(error)) continue
        throw error
      }
      if (signal.aborted || generation !== this.generation) return
      if (spokenBytes >= MAX_SPEECH_MS * PCM_BYTES_PER_MS) break
    }
    if (!started) throw new Error('DeepSeek TTS produced no audio')
    // Playback starts with the first emitted byte, not when synthesis ends:
    // measure from playbackStart, otherwise the synthesis lead-in is added to
    // the wait and "speaking" lingers after the audio is already gone.
    const durationMs = Math.ceil(spokenBytes / PCM_BYTES_PER_MS) + 300
    await waitFor(Math.max(0, durationMs - (Date.now() - playbackStart)), signal)
  }

  /** Vidu input is streamed: type 9/10 first, then PCM as each TTS chunk
   *  arrives. The stream paces frames at 20 ms and pads the final frame. */
  private async speakVidu(
    stream: ViduStream,
    text: string,
    signal: AbortSignal,
    generation: number,
  ): Promise<void> {
    const userText = this.pendingUserText
    this.pendingUserText = undefined
    this.speaking = true
    this.thinking = false
    this.error = null
    this.publish(this.state())
    await stream.beginSpeech(text, signal, userText)
    let spokenBytes = 0
    for (const chunk of chunkForSpeech(text, VOICE_SEGMENT_CHARS)) {
      try {
        await streamSynthesize({
          apiKey: this.config.deepseekApiKey,
          text: chunk,
          voiceId: this.config.voiceId,
          url: this.config.deepseekTtsUrl,
          signal,
        }, (pcm) => {
          if (signal.aborted || generation !== this.generation) return
          const remaining = MAX_SPEECH_MS * PCM_BYTES_PER_MS - spokenBytes
          if (remaining <= 0 || pcm.byteLength === 0) return
          const capped = pcm.byteLength > remaining ? pcm.subarray(0, remaining) : pcm
          if (capped.byteLength === 0) return
          spokenBytes += capped.byteLength
          stream.pushPcm(capped)
        })
      } catch (error) {
        if (isEmptySpeech(error)) continue
        throw error
      }
      if (signal.aborted || generation !== this.generation) return
      if (spokenBytes >= MAX_SPEECH_MS * PCM_BYTES_PER_MS) break
    }
    if (spokenBytes === 0) {
      stream.interrupt()
      throw new Error('DeepSeek TTS produced no audio')
    }
    await stream.endSpeech(signal)
  }
}
