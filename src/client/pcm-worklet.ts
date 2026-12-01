/**
 * AudioWorklet processor source. It runs on the audio thread, so scheduling
 * cannot be delayed by React rendering or SSE handling. A single ring buffer
 * feeds every render quantum; there are no per-chunk AudioBufferSource starts,
 * which were the source of the periodic clicks.
 *
 * The ring is deliberately small. The main thread only posts more PCM after
 * the worklet reports consumed frames, so a fast SSE/TTS producer cannot
 * overwrite audio that has not played yet.
 */
export const PCM_WORKLET_SOURCE = `
const RING_SECONDS = 4
const PREBUFFER_SECONDS = 0.2
const REPORT_FRAMES = 4096

class NoesiaPcmProcessor extends AudioWorkletProcessor {
  constructor() {
    super()
    this.ring = new Float32Array(Math.ceil(sampleRate * RING_SECONDS))
    this.readIndex = 0
    this.writeIndex = 0
    this.available = 0
    this.playing = false
    this.prebuffer = Math.round(sampleRate * PREBUFFER_SECONDS)
    this.token = 0
    this.consumed = 0
    this.port.onmessage = (event) => {
      const data = event.data
      if (data && data.stop) {
        this.token = data.token ?? this.token
        this.readIndex = 0
        this.writeIndex = 0
        this.available = 0
        this.playing = false
        this.consumed = 0
        return
      }
      if (!data || !data.samples) return
      this.token = data.token ?? this.token
      let samples = data.samples
      const ring = this.ring
      if (samples.length >= ring.length) {
        samples = samples.subarray(samples.length - ring.length)
      }
      const free = ring.length - this.available
      if (samples.length > free) {
        this.port.postMessage({ type: 'overflow', dropped: samples.length - free, token: this.token })
        samples = samples.subarray(0, free)
      }
      let write = this.writeIndex
      for (let index = 0; index < samples.length; index += 1) {
        ring[write] = samples[index]
        write = (write + 1) % ring.length
      }
      this.writeIndex = write
      this.available += samples.length
    }
  }

  process(_inputs, outputs) {
    const output = outputs[0] && outputs[0][0]
    if (!output) return true
    output.fill(0)
    if (!this.playing) {
      if (this.available < this.prebuffer) return true
      this.playing = true
    }
    let written = 0
    while (written < output.length && this.available > 0) {
      output[written] = this.ring[this.readIndex]
      written += 1
      this.readIndex = (this.readIndex + 1) % this.ring.length
      this.available -= 1
    }
    if (this.available === 0) this.playing = false
    this.consumed += written
    if (this.consumed >= REPORT_FRAMES) {
      this.port.postMessage({ type: 'consumed', frames: this.consumed, token: this.token })
      this.consumed = 0
    }
    return true
  }
}
registerProcessor('noesia-pcm', NoesiaPcmProcessor)
`
