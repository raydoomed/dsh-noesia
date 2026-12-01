import type { CompanionConfig } from './config.ts'
import { hasAvatar, hasSpeech } from './config.ts'
import { createLive, readBilling, ViduStream } from './vidu.ts'
import { chunkForSpeech, sanitizeForSpeech, synthesize } from './tts.ts'
import { wavFromPcm } from './wav.ts'
import type { CompanionMode, CompanionPhase, CompanionState } from './state.ts'

const MAX_SPEECH_MS = 120_000
const PCM_BYTES_PER_MS = 48

interface Job {
  readonly text: string
}

export interface VoiceClip {
  readonly wav: Uint8Array
  readonly durationMs: number
}

/** `null` tells the browser to stop whatever voice clip it is playing. */
export type AudioPublisher = (clip: VoiceClip | null) => void

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function isAbort(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError'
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
  private phase: CompanionPhase = 'idle'
  private enabled = false
  private mode: CompanionMode = 'vidu'
  private speaking = false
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

  constructor(
    private readonly config: CompanionConfig,
    private readonly sessionId: string,
    private readonly publish: StatePublisher,
    private readonly publishAudio?: AudioPublisher,
  ) {}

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
    const text = sanitizeForSpeech(rawText).slice(0, this.config.maxSpeakChars)
    if (text === '') return
    this.error = null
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
    if (mode === 'voice') {
      // No Vidu session is created in this mode: only the host TTS stream is used.
      this.rtc = null
      this.phase = 'live'
      this.publish(this.state())
      return
    }
    try {
      await this.ensureLive()
      this.publish(this.state())
    } catch (error) {
      if (isAbort(error)) return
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
  }

  interrupt(): void {
    this.generation += 1
    this.currentAbort?.abort()
    this.currentAbort = undefined
    this.queue = []
    this.publishAudio?.(null)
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
    this.publishAudio?.(null)
    const stream = this.stream
    const liveId = this.liveId
    this.stream = undefined
    this.liveId = undefined
    this.rtc = null
    this.speaking = false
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
          let pcm: Uint8Array
          let stream: ViduStream | undefined
          if (this.mode === 'voice') {
            pcm = await this.synthesize(job.text, abort.signal)
          } else {
            const [live, speech] = await Promise.all([
              this.ensureLive(),
              this.synthesize(job.text, abort.signal),
            ])
            stream = live
            pcm = speech
          }
          if (generation !== this.generation || !this.enabled) continue
          if (pcm.byteLength === 0) continue
          const capped = pcm.byteLength > MAX_SPEECH_MS * PCM_BYTES_PER_MS
            ? pcm.subarray(0, MAX_SPEECH_MS * PCM_BYTES_PER_MS)
            : pcm
          this.speaking = true
          this.error = null
          this.publish(this.state())
          if (this.mode === 'voice') {
            const durationMs = Math.max(1, Math.ceil(capped.byteLength / PCM_BYTES_PER_MS))
            this.publishAudio?.({ wav: wavFromPcm(capped), durationMs })
            await waitFor(durationMs, abort.signal)
          } else {
            if (stream === undefined) throw new Error('Vidu stream is unavailable')
            const userText = this.pendingUserText
            this.pendingUserText = undefined
            await stream.speak(job.text, capped, abort.signal, userText)
          }
          if (generation !== this.generation) continue
          this.speaking = false
          this.publish(this.state())
        } catch (error) {
          if (isAbort(error) || generation !== this.generation) continue
          this.speaking = false
          this.error = messageOf(error).slice(0, 300)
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
    this.enabled = false
    this.phase = 'idle'
    this.error = reason
    this.publishAudio?.(null)
    this.currentAbort?.abort()
    this.currentAbort = undefined
    this.publish(this.state())
  }

  private async synthesize(text: string, signal: AbortSignal): Promise<Uint8Array> {
    const chunks = chunkForSpeech(text, 1_200)
    const parts: Uint8Array[] = []
    let total = 0
    for (const chunk of chunks) {
      const pcm = await synthesize({
        apiKey: this.config.deepseekApiKey,
        text: chunk,
        voiceId: this.config.voiceId,
        url: this.config.deepseekTtsUrl,
        signal,
      })
      if (pcm.byteLength === 0) continue
      parts.push(pcm)
      total += pcm.byteLength
      if (total >= MAX_SPEECH_MS * PCM_BYTES_PER_MS) break
    }
    if (parts.length === 0) throw new Error('DeepSeek TTS produced no audio')
    const joined = new Uint8Array(total)
    let offset = 0
    for (const part of parts) {
      joined.set(part, offset)
      offset += part.byteLength
    }
    return joined
  }
}
