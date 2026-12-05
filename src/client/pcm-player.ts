import { PCM_WORKLET_SOURCE } from './pcm-worklet.js'

const SAMPLE_RATE = 24_000
/** How much audio may be in the worklet at once. Must stay below the ring size. */
const MAX_IN_FLIGHT_SECONDS = 1.2

function bytesOf(base64: string): Uint8Array {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index)
  }
  return bytes
}

/**
 * Feed raw s16le mono PCM into one AudioWorklet ring buffer.
 *
 * The worklet is the playback clock; the main thread only converts 24 kHz PCM
 * to the device sample rate. It posts more PCM only after the worklet reports
 * consumed frames, so a fast producer cannot overwrite unplayed audio.
 */
export class PcmPlayer {
  private context: AudioContext | null = null
  private node: AudioWorkletNode | null = null
  private ready: Promise<AudioContext> | null = null

  private pending: Float32Array[] = []
  private postedFrames = 0
  private consumedFrames = 0
  private token = 0
  private stopped = true
  private held = false
  private chain: Promise<void> = Promise.resolve()

  private ensure(): Promise<AudioContext> {
    if (this.ready === null) {
      const ready = this.setup()
      this.ready = ready
      ready.catch(() => {
        if (this.ready === ready) this.ready = null
      })
    }
    return this.ready
  }

  private async setup(): Promise<AudioContext> {
    const context = new AudioContext()
    const blob = new Blob([PCM_WORKLET_SOURCE], { type: 'application/javascript' })
    const url = URL.createObjectURL(blob)
    try {
      await context.audioWorklet.addModule(url)
    } finally {
      URL.revokeObjectURL(url)
    }
    const node = new AudioWorkletNode(context, 'noesia-pcm', {
      numberOfInputs: 0,
      numberOfOutputs: 1,
      outputChannelCount: [1],
    })
    node.port.onmessage = (event) => {
      const data = event.data as { type?: string; frames?: number; token?: number } | null
      if (data?.token !== this.token || this.stopped) return
      if (data.type === 'consumed') {
        this.consumedFrames += Math.max(0, data.frames ?? 0)
        this.drain()
        return
      }
      if (data.type === 'overflow') {
        // The ring was full and the worklet dropped samples. Treat the whole
        // ring as in flight so the main thread stops posting until playback
        // catches up, instead of drifting silently past the audio thread.
        const rate = this.context?.sampleRate ?? SAMPLE_RATE
        this.postedFrames = this.consumedFrames + Math.round(rate * MAX_IN_FLIGHT_SECONDS)
      }
    }
    node.connect(context.destination)
    this.context = context
    this.node = node
    return context
  }

  get suspended(): boolean {
    return this.context?.state === 'suspended'
  }

  private decode(base64: string): Float32Array {
    const bytes = bytesOf(base64)
    const samples = Math.floor(bytes.byteLength / 2)
    const channel = new Float32Array(samples)
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    for (let index = 0; index < samples; index += 1) {
      channel[index] = view.getInt16(index * 2, true) / 32768
    }
    return channel
  }

  private resample(input: Float32Array, rate: number): Float32Array {
    if (rate === SAMPLE_RATE || input.length < 2) return input
    const ratio = rate / SAMPLE_RATE
    const length = Math.max(1, Math.round(input.length * ratio))
    const output = new Float32Array(length)
    for (let index = 0; index < length; index += 1) {
      const position = index / ratio
      const left = Math.min(Math.floor(position), input.length - 1)
      const right = Math.min(left + 1, input.length - 1)
      const fraction = position - left
      const a = input[left] ?? 0
      const b = input[right] ?? a
      output[index] = a + (b - a) * fraction
    }
    return output
  }

  private drain(): void {
    const node = this.node
    const rate = this.context?.sampleRate
    if (node === null || rate === undefined || this.stopped) return
    const capacity = Math.round(rate * MAX_IN_FLIGHT_SECONDS)
    while (this.pending.length > 0) {
      const inFlight = Math.max(0, this.postedFrames - this.consumedFrames)
      const free = capacity - inFlight
      if (free <= 0) return
      const chunk = this.pending[0]!
      if (chunk.length <= free) {
        this.pending.shift()
        this.postedFrames += chunk.length
        node.port.postMessage({ samples: chunk, token: this.token }, [chunk.buffer as ArrayBuffer])
        continue
      }
      const head = chunk.slice(0, free)
      this.pending[0] = chunk.slice(free)
      this.postedFrames += free
      node.port.postMessage({ samples: head, token: this.token }, [head.buffer as ArrayBuffer])
      return
    }
  }

  push(base64: string): Promise<void> {
    const task = this.chain.then(() => this.enqueue(base64))
    this.chain = task.catch(() => undefined)
    return task
  }

  private async enqueue(base64: string): Promise<void> {
    const token = this.token
    const context = await this.ensure()
    if (token !== this.token) return
    const node = this.node
    if (node === null) return
    this.stopped = false
    if (context.state === 'suspended' && !this.held) {
      void context.resume().catch(() => undefined)
    }
    const decoded = this.decode(base64)
    if (decoded.length === 0) return
    const samples = this.resample(decoded, context.sampleRate)
    this.pending.push(samples)
    if (!this.held) this.drain()
  }

  async start(): Promise<void> {
    const context = await this.ensure()
    this.stopped = false
    this.held = false
    if (context.state !== 'running') {
      await context.resume()
    }
    this.drain()
  }

  async resume(): Promise<void> {
    this.held = false
    if (this.context !== null && this.context.state !== 'running') {
      await this.context.resume()
    }
    this.stopped = false
    this.drain()
  }

  async suspend(): Promise<void> {
    this.held = true
    if (this.context !== null && this.context.state === 'running') {
      await this.context.suspend()
    }
  }

  stop(): void {
    this.token += 1
    this.stopped = true
    this.held = false
    this.pending = []
    this.postedFrames = 0
    this.consumedFrames = 0
    this.node?.port.postMessage({ stop: true, token: this.token })
  }

  close(): void {
    this.stop()
    this.node?.disconnect()
    this.node = null
    const context = this.context
    this.context = null
    this.ready = null
    if (context !== null) void context.close().catch(() => undefined)
  }
}
