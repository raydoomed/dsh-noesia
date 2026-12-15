import { useCallback, useEffect, useRef, useState } from 'react'
import type { RtcCredentials } from '../vidu.ts'

/**
 * The SDK reports the remote user's level as 0–100 (mean of 256 frequency
 * bins). A single digit is the track's noise floor rather than speech.
 */
const SILENCE_LEVEL = 10

const ARTC_SRC = 'https://g.alicdn.com/apsara-media-box/imp-web-rtc/7.3.4/aliyun-rtc-sdk.js'

interface AliRtcEngineLike {
  on(event: string, listener: (...args: unknown[]) => void): void
  setChannelProfile?(profile: string): void
  setClientRole?(role: string): void
  setDefaultSubscribeAllRemoteVideoStreams?(enable: boolean): void
  enableAudioVolumeIndication?(interval: number): void
  subscribeAllRemoteVideoStreams?(enable: boolean): void
  joinChannel(first: unknown, second?: unknown): Promise<unknown>
  setRemoteViewConfig(element: HTMLVideoElement | null, userId: string, track: number): unknown
  muteAllRemoteAudioPlaying?(mute: boolean): number
  muteRemoteAudioPlaying?(userId: string, mute: boolean): number
  leaveChannel(): Promise<unknown>
  destroy(): void
  off?(event: string, listener?: (...args: unknown[]) => void): void
}

declare global {
  interface Window {
    AliRtcEngine?: {
      isSupported?(): Promise<{ support: boolean }>
      getInstance(): AliRtcEngineLike
      setLogLevel?(level: number): void
    }
  }
}

let sdkPromise: Promise<void> | undefined

function loadArtiSdk(): Promise<void> {
  if (typeof window === 'undefined') return Promise.reject(new Error('browser only'))
  if (window.AliRtcEngine !== undefined) return Promise.resolve()
  if (sdkPromise !== undefined) return sdkPromise
  sdkPromise = new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>('script[data-noesia-artc]')
    if (existing !== null) {
      // A previous attempt may have left a failed tag behind: without the
      // timeout and cleanup below, retrying would wait for events that never
      // fire again.
      const timer = setTimeout(() => {
        existing.remove()
        reject(new Error('ARTC SDK load timeout'))
      }, 12_000)
      existing.addEventListener('load', () => {
        clearTimeout(timer)
        if (window.AliRtcEngine === undefined) {
          existing.remove()
          reject(new Error('ARTC SDK loaded without window.AliRtcEngine'))
          return
        }
        resolve()
      }, { once: true })
      existing.addEventListener('error', () => {
        clearTimeout(timer)
        existing.remove()
        reject(new Error('ARTC SDK failed to load'))
      }, { once: true })
      return
    }
    const script = document.createElement('script')
    script.src = ARTC_SRC
    script.async = true
    script.dataset.noesiaArtc = '1'
    const timer = setTimeout(() => {
      reject(new Error('ARTC SDK load timeout'))
    }, 12_000)
    script.addEventListener('load', () => {
      clearTimeout(timer)
      if (window.AliRtcEngine === undefined) {
        reject(new Error('ARTC SDK loaded without window.AliRtcEngine'))
        return
      }
      resolve()
    }, { once: true })
    script.addEventListener('error', () => {
      clearTimeout(timer)
      reject(new Error('ARTC SDK failed to load'))
    }, { once: true })
    document.head.append(script)
  })
  sdkPromise.catch(() => { sdkPromise = undefined })
  return sdkPromise
}

export interface RtcResult {
  readonly video: HTMLVideoElement | null
  readonly setVideo: (element: HTMLVideoElement | null) => void
  readonly joined: boolean
  readonly error: string | null
  readonly audioBlocked: boolean
  /** True while the remote track is actually producing sound right now. */
  readonly audible: boolean
  readonly play: () => void
  readonly setAudioMuted: (mute: boolean) => void
}

/**
 * Join the Vidu-managed AliRTC channel and attach the remote character video to
 * our hidden video element. The element is then chroma-keyed by KeyedVideo.
 */
export function useViduRtc(rtc: RtcCredentials | null | undefined): RtcResult {
  const [video, setVideo] = useState<HTMLVideoElement | null>(null)
  const [joined, setJoined] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [audioBlocked, setAudioBlocked] = useState(false)
  const [audible, setAudible] = useState(false)
  const engineRef = useRef<AliRtcEngineLike | null>(null)
  const key = rtc === null || rtc === undefined ? '' : `${rtc.channelId}\u0000${rtc.token}\u0000${rtc.userId}`

  useEffect(() => {
    if (key === '' || video === null) {
      setJoined(false)
      return
    }
    const credentials = rtc as RtcCredentials
    let disposed = false
    let engine: AliRtcEngineLike | undefined
    let remoteUser: string | undefined
    let remoteTrack = 1
    let subscribed = false

    const attach = (userId: string, track = 1): void => {
      if (disposed || engine === undefined) return
      try {
        engine.setRemoteViewConfig(video, userId, track)
        subscribed = true
        remoteUser = userId
        remoteTrack = track
        setJoined(true)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        console.warn('[noesia] ARTC attach failed:', message)
        setError(message)
        return
      }
      // The RTC audio is the audio track of the same stream that drives the
      // lips, so use it instead of a separately timed local audio track.
      try {
        video.muted = false
      } catch {
        /* element already disposed */
      }
    }

    const onVideoMeta = (): void => {
      console.info('[noesia] RTC video', video.videoWidth, video.videoHeight, 'ready', video.readyState, 'paused', video.paused)
    }
    const resume = (): void => {
      if (disposed) return
      const attempt = (muted: boolean): void => {
        video.muted = muted
        const playing = video.play()
        if (playing === undefined) return
        playing.then(() => {
          setAudioBlocked(muted)
        }).catch((error: unknown) => {
          if (!muted) {
            // Autoplay with sound can be blocked until a gesture; keep the
            // video running silently rather than leaving a frozen frame.
            attempt(true)
            return
          }
          setAudioBlocked(false)
          console.warn('[noesia] RTC video play blocked:', error instanceof Error ? error.message : String(error))
        })
      }
      attempt(false)
    }
    video.addEventListener('loadedmetadata', onVideoMeta)
    video.addEventListener('loadedmetadata', resume)
    video.addEventListener('canplay', resume)
    video.addEventListener('playing', onVideoMeta)
    video.addEventListener('resize', onVideoMeta)
    const watchdog = setInterval(() => {
      if (disposed || !subscribed) return
      if (video.paused) {
        console.warn('[noesia] RTC video paused; resuming')
        resume()
      }
    }, 3_000)
    watchdog.unref?.()
    const run = async (): Promise<void> => {
      try {
        await loadArtiSdk()
        if (disposed) return
        const sdk = window.AliRtcEngine
        if (sdk === undefined) throw new Error('ARTC SDK unavailable')
        sdk.setLogLevel?.(0)
        engine = sdk.getInstance()
        engineRef.current = engine
        // The SDK starts a per-user level monitor only when the remote track
        // arrives after this setting is on, so enable it before joining.
        try {
          engine.enableAudioVolumeIndication?.(100)
        } catch {
          /* older SDKs */
        }
        try {
          engine.setDefaultSubscribeAllRemoteVideoStreams?.(true)
        } catch {
          /* older SDKs */
        }
        engine.on('videoSubscribeStateChanged', (...args: unknown[]) => {
          const userId = String(args[0] ?? '')
          const next = Number(args[2])
          if (userId === '' || disposed) return
          console.info('[noesia] RTC video state', userId, next)
          if (next === 3) attach(userId, 1)
          else if (next === 1 && remoteUser === userId) {
            try {
              engine?.setRemoteViewConfig(null, userId, remoteTrack)
            } catch {
              /* already detached */
            }
            remoteUser = undefined
            subscribed = false
            setJoined(false)
          }
        })
        const onScreenState = (...args: unknown[]): void => {
          const userId = String(args[0] ?? '')
          const next = Number(args[2])
          if (userId === '' || disposed) return
          console.info('[noesia] RTC screen state', userId, next)
          if (next === 3) attach(userId, 2)
        }
        engine.on('screenShareSubscribeStateChanged', onScreenState)
        engine.on('screenSubscribeStateChanged', onScreenState)
        engine.on('remoteUserOnLineNotify', (...args: unknown[]) => {
          const userId = String(args[0] ?? '')
          if (userId !== '') attach(userId)
        })
        engine.on('remoteUserOffLineNotify', (...args: unknown[]) => {
          if (String(args[0] ?? '') !== remoteUser) return
          setJoined(false)
          remoteUser = undefined
          subscribed = false
        })
        engine.on('bye', (...args: unknown[]) => {
          if (disposed) return
          console.warn('[noesia] ARTC bye:', args[0])
          setJoined(false)
          setError(`RTC closed${args[0] === undefined ? '' : ` (${String(args[0])})`}`)
        })
        try {
          engine.setChannelProfile?.('interactive_live')
          engine.setClientRole?.('live')
        } catch {
          /* older SDKs default to communication */
        }
        try {
          await engine.joinChannel(credentials.token, credentials.userId)
        } catch {
          await engine.joinChannel({
            channelId: credentials.channelId,
            userId: credentials.userId,
            appId: credentials.appId,
            token: credentials.token,
          }, credentials.userId)
        }
        if (disposed) return
        try {
          engine.subscribeAllRemoteVideoStreams?.(true)
        } catch (error) {
          console.warn('[noesia] RTC video subscribe failed:', error instanceof Error ? error.message : String(error))
        }
        setError(null)
      } catch (failure) {
        if (disposed) return
        const message = failure instanceof Error ? failure.message : String(failure)
        console.warn('[noesia] ARTC join failed:', message)
        setJoined(false)
        setError(message)
      }
    }

    void run()
    return () => {
      disposed = true
      setJoined(false)
      setError(null)
      setAudioBlocked(false)
      video.removeEventListener('loadedmetadata', onVideoMeta)
      video.removeEventListener('loadedmetadata', resume)
      video.removeEventListener('canplay', resume)
      video.removeEventListener('playing', onVideoMeta)
      video.removeEventListener('resize', onVideoMeta)
      clearInterval(watchdog)
      if (engine !== undefined) {
        try {
          if (subscribed && remoteUser !== undefined) engine.setRemoteViewConfig(null, remoteUser, remoteTrack)
        } catch {
          /* already detached */
        }
        void engine.leaveChannel().catch(() => undefined)
        try {
          engine.destroy()
        } catch {
          /* already destroyed */
        }
      }
      engine = undefined
      engineRef.current = null
    }
  }, [key, video])

  // Vidu's remote audio is played by an <audio> element the ARTC SDK owns
  // internally, so sampling our own <video> element cannot observe it. The
  // SDK's per-user level indication is the one signal that reflects what the
  // listener actually hears; it is enabled before joining (see run()), which
  // the SDK requires for the monitor to start when the remote track arrives.
  useEffect(() => {
    const engine = engineRef.current
    if (engine === null || !joined) {
      setAudible(false)
      return
    }
    const onVolume = (...args: unknown[]): void => {
      const levels = args[0]
      if (!Array.isArray(levels)) return
      let level = 0
      for (const entry of levels) {
        if (entry === null || typeof entry !== 'object') continue
        const record = entry as { userId?: unknown; volume?: unknown }
        if (record.userId === '' || record.userId === undefined) continue
        level = Math.max(level, Number(record.volume) || 0)
      }
      setAudible(level > SILENCE_LEVEL)
    }
    try {
      engine.on('audioVolume', onVolume)
    } catch (error) {
      console.warn('[noesia] audio level indication unavailable:', error instanceof Error ? error.message : String(error))
    }
    return () => {
      try {
        engine.off?.('audioVolume', onVolume)
      } catch {
        /* already gone */
      }
      setAudible(false)
    }
  }, [joined])

  const setAudioMuted = useCallback((mute: boolean): void => {
    const engine = engineRef.current
    try {
      engine?.muteAllRemoteAudioPlaying?.(mute)
    } catch {
      /* older SDK */
    }
  }, [])


  const play = (): void => {
    if (video === null) return
    video.muted = false
    const playing = video.play()
    if (playing !== undefined) {
      playing.then(() => { setAudioBlocked(false) }).catch(() => {
        video.muted = true
        void video.play().catch(() => undefined)
        setAudioBlocked(true)
      })
    }
  }

  return { video, setVideo, joined, error, audioBlocked, audible, play, setAudioMuted }
}
