import type { CompanionConfig } from './config.ts'
import { isConfigured } from './config.ts'
import { createLive, readBilling, ViduStream } from './vidu.ts'
import { chunkForSpeech, sanitizeForSpeech, synthesize } from './tts.ts'
import type { CompanionPhase, CompanionState } from './state.ts'

const MAX_SPEECH_MS = 120_000

interface Job {
  readonly text: string
}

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

export type StatePublisher = (state: CompanionState) => void

export class CompanionSession {
  private phase: CompanionPhase = 'idle'
  private enabled = false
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
  ) {}

  get configured(): boolean {
    return isConfigured(this.config)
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
      configured: this.configured,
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
    if (this.disposed || !this.configured || !this.enabled) return
    const text = sanitizeForSpeech(rawText).slice(0, this.config.maxSpeakChars)
    if (text === '') return
    this.error = null
    this.queue.push({ text })
    void this.pump()
  }

  async connect(): Promise<void> {
    this.enabled = true
    this.error = null
    if (this.disposed) {
      this.publish(this.state())
      return
    }
    try {
      await this.ensureLive()
      this.publish(this.state())
    } catch (error) {
      if (isAbort(error)) return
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
    const stream = this.stream
    const liveId = this.liveId
    this.stream = undefined
    this.liveId = undefined
    this.rtc = null
    this.speaking = false
    this.phase = 'idle'
    this.publish(this.state())
    stream?.hangup()
    if (reason !== 'muted' && reason !== 'disposed' && liveId !== undefined && this.configured) {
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
          const streamPromise = this.ensureLive()
          const pcmPromise = this.synthesize(job.text, abort.signal)
          const [stream, pcm] = await Promise.all([streamPromise, pcmPromise])
          if (generation !== this.generation || !this.enabled) continue
          if (pcm.byteLength === 0) continue
          const capped = pcm.byteLength > MAX_SPEECH_MS * 48
            ? pcm.subarray(0, MAX_SPEECH_MS * 48)
            : pcm
          this.speaking = true
          this.error = null
          this.publish(this.state())
          const userText = this.pendingUserText
          this.pendingUserText = undefined
          await stream.speak(job.text, capped, abort.signal, userText)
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
      if (total >= MAX_SPEECH_MS * 48) break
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
