import { useEffect, useRef } from 'react'

interface CanvasKeyerProps {
  readonly video: HTMLVideoElement | null
  readonly active: boolean
  readonly onFrame?: () => void
  /** Keying is impossible on this machine (no 2D context, or drawing keeps
   *  failing). Callers may show the raw video instead of the keyed canvas. */
  readonly onUnavailable?: () => void
}

/**
 * A low-resolution Canvas2D chroma keyer used for the live Vidu stream. The
 * live path must keep working on software/RDP GPUs where a second WebGL
 * context is unavailable; the raw RTC video stays underneath as a fallback.
 */
export function CanvasKeyer({ video, active, onFrame, onUnavailable }: CanvasKeyerProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)

  useEffect(() => {
    const canvas = canvasRef.current
    if (canvas === null || video === null) return
    const context = canvas.getContext('2d', { willReadFrequently: true })
    if (context === null) {
      onUnavailable?.()
      return
    }

    const width = 240
    const height = 320
    canvas.width = width
    canvas.height = height
    let disposed = false
    let raf = 0
    let last = 0
    let warned = false
    let failures = 0

    const draw = (): void => {
      if (disposed) return
      const now = performance.now()
      if (now - last < 60) {
        raf = requestAnimationFrame(draw)
        return
      }
      last = now
      if (video.readyState < 2) {
        raf = requestAnimationFrame(draw)
        return
      }
      try {
        context.clearRect(0, 0, width, height)
        context.drawImage(video, 0, 0, width, height)
        const image = context.getImageData(0, 0, width, height)
        const data = image.data
        let hasContent = false
        for (let index = 0; index < data.length; index += 4) {
          const red = data[index] as number
          const green = data[index + 1] as number
          const blue = data[index + 2] as number
          const dominance = green - Math.max(red, blue)
          if (green > 80 && dominance > 28) {
            const alpha = dominance >= 110 ? 0 : 1 - (dominance - 28) / 82
            data[index + 3] = Math.round(255 * alpha)
            if (alpha < 1) data[index + 1] = Math.max(0, green - dominance)
          }
          if ((data[index + 3] as number) > 128 && red + green + blue > 90) hasContent = true
        }
        context.putImageData(image, 0, 0)
        failures = 0
        if (hasContent) onFrame?.()
      } catch (error) {
        failures += 1
        if (!warned) {
          warned = true
          console.warn('[noesia] canvas keyer failed:', error instanceof Error ? error.message : String(error))
        }
        if (failures >= 30) onUnavailable?.()
      }
      raf = requestAnimationFrame(draw)
    }

    if (active) draw()
    return () => {
      disposed = true
      cancelAnimationFrame(raf)
      context.clearRect(0, 0, width, height)
    }
  }, [video, active, onFrame, onUnavailable])

  return (
    <canvas
      ref={canvasRef}
      className="noesia-canvas-keyer"
      aria-hidden="true"
      style={{ display: 'block', width: '100%', height: '100%', objectFit: 'contain' }}
    />
  )
}
