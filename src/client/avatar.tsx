import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import type { CompanionState } from '../state.ts'
import { CanvasKeyer } from './canvas-keyer.tsx'
import { useViduRtc } from './rtc.ts'
import { PcmPlayer } from './pcm-player.ts'
import type { LocaleKey } from './locales.ts'

export type Translate = (key: LocaleKey, params?: Record<string, string | number>) => string

export interface AvatarLayerProps {
  readonly hero: boolean
  readonly children: ReactNode
  readonly t: Translate
}

const EVENTS_PATH = '/noesia/events'
const STATE_PATH = '/noesia/state'
const CONTROL_PATH = '/noesia/control'
const MODE_KEY = 'noesia-call-mode'

type LinkState = 'opening' | 'open' | 'reconnecting' | 'closed'
type CallMode = 'vidu' | 'voice'
type Presence = 'idle' | 'connecting' | 'listening' | 'thinking' | 'speaking' | 'error'

interface PcmCue {
  readonly stop: boolean
  readonly pcm?: string
}

function readMode(): CallMode {
  try {
    return window.localStorage.getItem(MODE_KEY) === 'voice' ? 'voice' : 'vidu'
  } catch {
    return 'vidu'
  }
}

function writeMode(mode: CallMode): void {
  try {
    window.localStorage.setItem(MODE_KEY, mode)
  } catch {
    /* preference is optional */
  }
}

interface ChatRect {
  readonly top: number
  readonly left: number
  readonly width: number
}

interface CompanionFeed {
  readonly state: CompanionState | null
  readonly link: LinkState
}

function useCompanion(
  sessionId: string | undefined,
  onPcmCue?: (cue: PcmCue) => void,
): CompanionFeed {
  const [state, setState] = useState<CompanionState | null>(null)
  const [link, setLink] = useState<LinkState>('opening')

  useEffect(() => {
    setState(null)
    if (sessionId === undefined || sessionId === '') {
      setLink('closed')
      return
    }
    const source = new EventSource(`${EVENTS_PATH}?session=${encodeURIComponent(sessionId)}`)
    const onState = (event: MessageEvent): void => {
      if (typeof event.data !== 'string') return
      try {
        setState(JSON.parse(event.data) as CompanionState)
        setLink('open')
      } catch {
        /* ignore malformed frame */
      }
    }
    const onPcm = (event: MessageEvent): void => {
      if (typeof event.data !== 'string' || onPcmCue === undefined) return
      try {
        const body = JSON.parse(event.data) as {
          stop?: boolean
          pcm?: string
        }
        onPcmCue({
          stop: body.stop === true,
          pcm: typeof body.pcm === 'string' ? body.pcm : undefined,
        })
      } catch {
        /* ignore malformed frame */
      }
    }
    source.addEventListener('state', onState as EventListener)
    source.addEventListener('pcm', onPcm as EventListener)
    source.addEventListener('open', () => { setLink('open') })
    source.addEventListener('error', () => {
      setLink(source.readyState === EventSource.CONNECTING ? 'reconnecting' : 'closed')
    })
    return () => {
      source.removeEventListener('state', onState as EventListener)
      source.removeEventListener('pcm', onPcm as EventListener)
      source.close()
    }
  }, [sessionId, onPcmCue])

  useEffect(() => {
    if (sessionId === undefined || sessionId === '' || link === 'open') return
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const poll = async (): Promise<void> => {
      try {
        const response = await fetch(`${STATE_PATH}?session=${encodeURIComponent(sessionId)}`, { cache: 'no-store' })
        if (!response.ok || stopped) return
        const body = await response.json() as {
          configured?: boolean
          voiceReady?: boolean
          viduReady?: boolean
          voiceId?: string
          state?: CompanionState | null
        }
        if (stopped) return
        if (body.state !== null && body.state !== undefined) {
          setState(body.state)
        } else if (body.configured !== undefined) {
          const voiceReady = body.voiceReady ?? body.configured === true
          const viduReady = body.viduReady ?? false
          setState((previous) => previous ?? {
            sessionId,
            configured: voiceReady || viduReady,
            voiceReady,
            viduReady,
            mode: null,
            phase: 'idle',
            speaking: false,
            thinking: false,
            voiceId: body.voiceId ?? 'stella',
            rtc: null,
            billed: null,
            error: null,
          })
        }
      } catch {
        /* the SSE stream is the primary channel */
      } finally {
        if (!stopped) timer = setTimeout(() => { void poll() }, 2_000)
      }
    }
    void poll()
    return () => {
      stopped = true
      if (timer !== undefined) clearTimeout(timer)
    }
  }, [sessionId, link])

  return { state, link }
}

function useSessionId(anchorElement: HTMLSpanElement | null): string | undefined {
  const [sessionId, setSessionId] = useState<string | undefined>(undefined)
  useEffect(() => {
    const anchor = anchorElement
    if (anchor === null) return
    let stopped = false
    const read = (): void => {
      if (stopped) return
      const holder = anchor.closest<HTMLElement>('[data-conversation-session]')
      const value = holder?.getAttribute('data-conversation-session') ?? ''
      setSessionId(value === '' ? undefined : value)
    }
    read()
    // The HOC layer may be attached to the body after this component's first
    // effect; watch the document until the containing conversation appears.
    const observer = new MutationObserver(read)
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['data-conversation-session'],
    })
    const retry = setTimeout(read, 60)
    return () => {
      stopped = true
      clearTimeout(retry)
      observer.disconnect()
    }
  }, [anchorElement])
  return sessionId
}

function useChatRect(anchor: HTMLSpanElement | null, hidden: boolean): ChatRect | null {
  const [rect, setRect] = useState<ChatRect | null>(null)
  useEffect(() => {
    if (hidden) {
      setRect(null)
      return
    }
    if (anchor === null) return
    const content = anchor.closest<HTMLElement>('[data-conversation-content]')
    if (content === null) return
    const all = Array.from(document.querySelectorAll<HTMLElement>('[data-conversation-content]'))
    const largest = all.reduce<HTMLElement | null>((best, candidate) => {
      if (best === null) return candidate
      return candidate.clientWidth * candidate.clientHeight > best.clientWidth * best.clientHeight ? candidate : best
    }, null)
    if (largest !== null && largest !== content) {
      setRect(null)
      return
    }
    let frame = 0
    const measure = (): void => {
      frame = 0
      const box = content.getBoundingClientRect()
      if (box.width <= 0) {
        setRect(null)
        return
      }
      setRect((previous) => {
        const next = { top: box.top, left: box.left, width: box.width }
        if (previous !== null && Math.abs(previous.top - next.top) < 0.5
          && Math.abs(previous.left - next.left) < 0.5
          && Math.abs(previous.width - next.width) < 0.5) return previous
        return next
      })
    }
    const later = (): void => {
      if (frame !== 0) return
      frame = requestAnimationFrame(measure)
    }
    measure()
    const observer = new ResizeObserver(later)
    observer.observe(content)
    window.addEventListener('resize', later)
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
      window.removeEventListener('resize', later)
    }
  }, [anchor, hidden])
  return rect
}

/**
 * Reserve a strip at the top of the conversation body for the companion while
 * she is expanded. The scroll body stays a direct flex child, so its scrolling
 * and composer behavior do not change; the strip sits outside the scrollport
 * and can never cover a chat message.
 */
function useReservedSpace(anchor: HTMLSpanElement | null, height: number): void {
  useEffect(() => {
    const content = anchor?.closest<HTMLElement>('[data-conversation-content]')
    if (content === null || content === undefined) return
    const previous = content.style.paddingTop
    content.style.paddingTop = height > 0 ? `${height}px` : ''
    return () => { content.style.paddingTop = previous }
  }, [anchor, height])
}

async function control(sessionId: string, action: string, mode?: CallMode): Promise<void> {
  const response = await fetch(CONTROL_PATH, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(mode === undefined ? { session: sessionId, action } : { session: sessionId, action, mode }),
  })
  if (!response.ok) {
    const body = await response.text().catch(() => '')
    throw new Error(`control ${action} failed${body === '' ? '' : `: ${body.slice(0, 120)}`}`)
  }
}

function statusText(state: CompanionState | null, link: LinkState, t: Translate): string {
  if (state === null) return link === 'reconnecting' ? t('status.connecting') : t('status.idle')
  if (!state.voiceReady && !state.viduReady) return t('status.unconfigured')
  if (state.error !== null && !state.speaking) return `${t('status.error')}: ${state.error}`
  if (state.phase === 'idle') {
    if (state.billed !== null) return t('status.billed', { seconds: Math.round(state.billed) })
    return t('status.idle')
  }
  if (state.speaking) return t('status.speaking')
  if (state.thinking) return t('status.thinking')
  if (state.phase === 'connecting') return t('status.connecting')
  if (state.phase === 'live') return state.mode === 'voice' ? t('status.voice') : t('status.live')
  if (state.billed !== null) return t('status.billed', { seconds: Math.round(state.billed) })
  return t('status.idle')
}

function SpeakerIcon({ off }: { off: boolean }) {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M4 9.5h3.2L12 5.6v12.8L7.2 14.5H4z" fill="currentColor" />
      {off ? (
        <path d="M16 9l4 6M20 9l-4 6" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      ) : (
        <path d="M15.5 8.6a4.6 4.6 0 0 1 0 6.8M18.2 6.2a8 8 0 0 1 0 11.6" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      )}
    </svg>
  )
}

function PhoneIcon({ hangup = false }: { hangup?: boolean }) {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M7.6 10.8c1.4 2.8 3.8 5.1 6.6 6.6l2.2-2.2c.3-.3.7-.4 1-.2 1.1.4 2.3.6 3.6.6.6 0 1 .4 1 1V20c0 .6-.4 1-1 1C10.6 21 3 13.4 3 4c0-.6.4-1 1-1h3.4c.6 0 1 .4 1 1 0 1.2.2 2.4.6 3.6.1.4 0 .7-.2 1l-2.2 2.2z" fill="currentColor" transform={hangup ? 'rotate(135 12 12)' : 'rotate(-45 12 12)'} />
    </svg>
  )
}

function CollapseIcon({ up }: { up: boolean }) {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" aria-hidden="true">
      <path d={up ? 'M6 14l6-6 6 6' : 'M6 10l6 6 6-6'} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

const STYLE = `
.noesia-layer { font-family: inherit; }
.noesia-btn {
  width: 34px; height: 34px; padding: 0; border-radius: 50%;
  display: flex; align-items: center; justify-content: center;
  border: 1px solid var(--dsw-alias-border-l1);
  background: color-mix(in srgb, var(--dsw-alias-bg-layer-1) 88%, transparent);
  color: var(--dsw-alias-label-secondary);
  box-shadow: 0 4px 14px rgba(15, 18, 25, 0.10);
  cursor: pointer; pointer-events: auto;
  transition: transform 140ms ease, color 140ms ease, opacity 140ms ease;
  backdrop-filter: blur(10px);
}
.noesia-btn:hover { transform: translateY(-1px); color: var(--dsw-alias-label-primary); }
.noesia-btn:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }
.noesia-btn[disabled] { opacity: 0.35; cursor: default; transform: none; }
.noesia-btn-danger { color: var(--dsw-alias-state-error-primary); }
.noesia-menu-item {
  width: 100%; padding: 7px 9px; border: 0; border-radius: 9px;
  display: flex; flex-direction: column; align-items: flex-start; gap: 1px;
  background: transparent; color: var(--dsw-alias-label-primary);
  font: inherit; text-align: left; cursor: pointer;
}
.noesia-menu-item small { color: var(--dsw-alias-label-secondary); font-size: 10px; line-height: 14px; }
.noesia-menu-item:hover:not([disabled]) { background: color-mix(in srgb, var(--dsw-alias-bg-layer-1) 70%, var(--dsw-alias-brand-primary) 30%); }
.noesia-menu-item[data-current="true"] { color: var(--dsw-alias-brand-primary); }
.noesia-menu-item[disabled] { opacity: 0.38; cursor: default; }
.noesia-bubble:hover { transform: scale(1.04); }
.noesia-pulse { animation: noesia-pulse 2.4s ease-in-out infinite; }
.noesia-in { animation: noesia-in 220ms ease-out both; }
.noesia-stage { animation: noesia-breathe 5.2s ease-in-out infinite; transform-origin: 50% 70%; }
.noesia-status-dot { width: 6px; height: 6px; border-radius: 50%; flex: none; background: var(--dsw-alias-label-secondary); opacity: .55; }
.noesia-status-dot[data-presence="listening"] { background: var(--dsw-alias-brand-primary); opacity: .9; animation: noesia-dot 2.6s ease-in-out infinite; }
.noesia-status-dot[data-presence="connecting"] { background: var(--dsw-alias-brand-primary); opacity: .8; animation: noesia-dot 1s ease-in-out infinite; }
.noesia-status-dot[data-presence="thinking"] { background: #d6a347; opacity: 1; animation: noesia-dot 1.1s ease-in-out infinite; }
.noesia-status-dot[data-presence="speaking"] { background: var(--dsw-alias-state-success-primary); opacity: 1; }
.noesia-status-dot[data-presence="error"] { background: var(--dsw-alias-state-error-primary); opacity: 1; }
.noesia-eq { display: inline-flex; align-items: flex-end; gap: 2px; height: 12px; margin-left: 1px; }
.noesia-eq i { display: block; width: 2px; border-radius: 2px; background: currentColor; animation: noesia-eq .8s ease-in-out infinite; }
.noesia-eq i:nth-child(2) { animation-delay: .12s; }
.noesia-eq i:nth-child(3) { animation-delay: .24s; }
.noesia-eq i:nth-child(4) { animation-delay: .36s; }
.noesia-think { display: inline-flex; gap: 2px; margin-left: 1px; }
.noesia-think i { width: 3px; height: 3px; border-radius: 50%; background: currentColor; animation: noesia-think 1.2s ease-in-out infinite; }
.noesia-think i:nth-child(2) { animation-delay: .15s; }
.noesia-think i:nth-child(3) { animation-delay: .3s; }
@keyframes noesia-in { from { opacity: 0; transform: translateY(4px) translateX(-50%) scale(.98); } to { opacity: 1; transform: translateY(0) translateX(-50%) scale(1); } }
@keyframes noesia-pulse { 0%,100% { opacity: .55; transform: scale(.98); } 50% { opacity: .95; transform: scale(1.02); } }
@keyframes noesia-breathe { 0%,100% { transform: scale(1); } 50% { transform: scale(1.008); } }
@keyframes noesia-dot { 0%,100% { opacity: .5; } 50% { opacity: 1; } }
@keyframes noesia-eq { 0%,100% { height: 3px; opacity: .55; } 50% { height: 11px; opacity: 1; } }
@keyframes noesia-think { 0%,100% { opacity: .3; transform: translateY(0); } 50% { opacity: 1; transform: translateY(-2px); } }
@media (prefers-reduced-motion: reduce) {
  .noesia-in, .noesia-pulse, .noesia-stage, .noesia-status-dot, .noesia-eq i, .noesia-think i { animation: none !important; }
  .noesia-btn { transition: none; }
}
`

export function AvatarLayer({ hero, children, t }: AvatarLayerProps) {
  const [anchor, setAnchor] = useState<HTMLSpanElement | null>(null)
  const sessionId = useSessionId(anchor)
  const hidden = hero || sessionId === undefined
  const rect = useChatRect(anchor, hidden)
  const [voiceBlocked, setVoiceBlocked] = useState(false)
  const [dictating, setDictating] = useState(false)
  const dictatingRef = useRef(false)
  const thinkingRef = useRef(false)
  const dictationTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pcmPlayer = useRef<PcmPlayer | null>(null)
  const handlePcm = useCallback((cue: PcmCue): void => {
    if (cue.stop) {
      pcmPlayer.current?.stop()
      return
    }
    const player = pcmPlayer.current ?? new PcmPlayer()
    pcmPlayer.current = player
    if (cue.pcm === undefined) {
      return
    }
    if (dictatingRef.current) {
      void player.suspend()
    }
    void player.push(cue.pcm)
      .then(() => { setVoiceBlocked(player.suspended) })
      .catch(() => { setVoiceBlocked(true) })
  }, [])
  const feed = useCompanion(hidden ? undefined : sessionId, handlePcm)
  const state = feed.state
  const [mode, setMode] = useState<CallMode>(readMode)
  const [modeMenu, setModeMenu] = useState(false)
  const [manual, setManual] = useState<'open' | 'closed' | null>(null)
  const [idleVideo, setIdleVideo] = useState<HTMLVideoElement | null>(null)
  const [idleDrawn, setIdleDrawn] = useState(false)
  const [liveKeyed, setLiveKeyed] = useState(false)
  const [liveFallback, setLiveFallback] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const liveKeyedRef = useRef(false)
  const liveFrameAt = useRef(0)
  const markIdleDrawn = useCallback(() => { setIdleDrawn(true) }, [])
  const handleLiveFrame = useCallback(() => {
    liveFrameAt.current = Date.now()
    if (!liveKeyedRef.current) {
      liveKeyedRef.current = true
      setLiveKeyed(true)
    }
  }, [])

  const rtc = useViduRtc(state?.mode === 'vidu' ? state.rtc : null)

  useEffect(() => {
    if (idleVideo === null) return
    setIdleDrawn(false)
    idleVideo.muted = true
    void idleVideo.play().catch(() => undefined)
  }, [idleVideo])

  useEffect(() => {
    thinkingRef.current = state?.thinking === true
  }, [state?.thinking])

  useEffect(() => {
    const finish = (active: boolean): void => {
      if (dictationTimer.current !== null) {
        clearTimeout(dictationTimer.current)
        dictationTimer.current = null
      }
      if (active) {
        if (!dictatingRef.current) {
          dictatingRef.current = true
          setDictating(true)
          void pcmPlayer.current?.suspend()
        }
        return
      }
      if (!dictatingRef.current) return
      if (mode === 'vidu') {
        dictatingRef.current = false
        setDictating(false)
        return
      }
      dictationTimer.current = setTimeout(() => {
        dictationTimer.current = null
        if (thinkingRef.current) {
          pcmPlayer.current?.stop()
        } else {
          void pcmPlayer.current?.resume()
        }
        dictatingRef.current = false
        setDictating(false)
      }, 900)
    }

    const read = (): void => {
      const marker = document.querySelector<HTMLElement>('[data-voice-activity]')
      const phase = marker?.dataset.voiceActivity ?? 'idle'
      finish(phase === 'recording' || phase === 'transcribing')
    }
    const observer = new MutationObserver(read)
    observer.observe(document.body, {
      attributes: true,
      attributeFilter: ['data-voice-activity'],
      childList: true,
      subtree: true,
    })
    read()
    return () => {
      observer.disconnect()
      if (dictationTimer.current !== null) clearTimeout(dictationTimer.current)
      dictationTimer.current = null
    }
  }, [mode])

  useEffect(() => {
    if (!rtc.joined) return
    rtc.setAudioMuted(dictating)
  }, [rtc.joined, rtc.setAudioMuted, dictating])

  useEffect(() => {
    if (state?.error !== null && state?.error !== undefined) {
      console.error('[noesia] voice error:', state.error)
    }
  }, [state?.error])

  useEffect(() => () => {
    pcmPlayer.current?.close()
    pcmPlayer.current = null
  }, [])

  useEffect(() => {
    if (state?.mode === 'voice' && state.phase !== 'idle') return
    pcmPlayer.current?.stop()
    setVoiceBlocked(false)
  }, [state?.mode, state?.phase])

  const collapsed = manual === 'closed'
  const narrow = rect !== null && rect.width < 560
  const stageHeight = narrow ? 120 : 148
  useReservedSpace(anchor, hidden || collapsed || rect === null ? 0 : stageHeight + 12)
  const accent = 'var(--dsw-alias-brand-primary)'

  const connect = async (selected: CallMode): Promise<void> => {
    if (sessionId === undefined) return
    setActionError(null)
    try {
      await control(sessionId, 'connect', selected)
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error))
    }
  }

  const chooseMode = (next: CallMode): void => {
    setMode(next)
    writeMode(next)
    setModeMenu(false)
    if (next === 'voice') {
      // Unlock the audio context inside the click gesture; later PCM chunks can
      // arrive long after the transient user activation has expired.
      const player = pcmPlayer.current ?? new PcmPlayer()
      pcmPlayer.current = player
      void player.start()
        .then(() => { setVoiceBlocked(false) })
        .catch(() => { setVoiceBlocked(true) })
    }
    void connect(next)
  }

  const stop = async (): Promise<void> => {
    if (sessionId === undefined) return
    setActionError(null)
    setModeMenu(false)
    try {
      await control(sessionId, 'stop')
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error))
    }
  }

  const playVoice = (): void => {
    const player = pcmPlayer.current
    if (player === null) return
    void player.resume().then(() => { setVoiceBlocked(false) }).catch(() => { setVoiceBlocked(true) })
  }

  const playRtc = (): void => {
    rtc.play()
  }

  const liveJoined = rtc.joined && state?.rtc !== null && state?.rtc !== undefined
  const idleVisible = !liveJoined || (!liveKeyed && !liveFallback)
  const idleActive = !hidden && !collapsed && idleVisible
  const avatarWidth = Math.round((stageHeight + 10) * 0.75)
  const rawVideoStyle: CSSProperties = {
    position: 'fixed',
    top: rect === null ? 0 : rect.top + 4,
    left: rect === null ? 0 : rect.left + rect.width / 2 - avatarWidth / 2,
    width: avatarWidth,
    height: stageHeight + 10,
    objectFit: 'cover',
    borderRadius: 30,
    background: '#111014',
    boxShadow: '0 18px 42px rgba(15, 18, 25, 0.22)',
    zIndex: 39,
    pointerEvents: 'none',
    opacity: liveJoined && !liveKeyed && liveFallback && !collapsed && rect !== null ? 1 : 0,
  }

  useEffect(() => {
    if (!liveJoined) {
      liveKeyedRef.current = false
      liveFrameAt.current = 0
      setLiveKeyed(false)
      setLiveFallback(false)
      return
    }
    setLiveFallback(false)
    const watchdog = setInterval(() => {
      if (Date.now() - liveFrameAt.current > 1_500 && liveKeyedRef.current) {
        liveKeyedRef.current = false
        setLiveKeyed(false)
      }
    }, 800)
    const fallback = setTimeout(() => {
      if (!liveKeyedRef.current) setLiveFallback(true)
    }, 2_500)
    return () => {
      clearInterval(watchdog)
      clearTimeout(fallback)
    }
  }, [liveJoined])
  const overlay = useMemo<CSSProperties | null>(() => {
    if (rect === null) return null
    return {
      position: 'fixed',
      top: rect.top + 4,
      left: rect.left + rect.width / 2,
      width: Math.min(420, Math.max(260, rect.width - 24)),
      height: stageHeight + 10,
      transform: 'translateX(-50%)',
      zIndex: 40,
      pointerEvents: 'none',
      display: 'flex',
      alignItems: 'flex-start',
      justifyContent: 'center',
      gap: 8,
    }
  }, [rect, stageHeight])

  const bubbleStyle = useMemo<CSSProperties | null>(() => {
    if (rect === null) return null
    return {
      position: 'fixed',
      top: rect.top + 4,
      left: rect.left + rect.width - 50,
      width: 36,
      height: 36,
      borderRadius: '50%',
      zIndex: 40,
      pointerEvents: 'auto',
      overflow: 'hidden',
      cursor: 'pointer',
      border: '1px solid var(--dsw-alias-border-l1)',
      background: 'var(--dsw-alias-bg-layer-1)',
      boxShadow: '0 4px 14px rgba(15, 18, 25, 0.14)',
      padding: 0,
    }
  }, [rect])

  const videoNote = state?.mode === 'vidu' && state.phase === 'live'
    ? state.rtc === null
      ? t('status.videoUnavailable')
      : rtc.error !== null
        ? t('status.videoError')
        : !liveJoined
          ? t('status.videoWaiting')
          : null
    : null
  const speaking = state?.speaking === true
  const status = actionError !== null
    ? actionError
    : videoNote !== null
      ? (speaking ? `${t('status.speaking')} · ${videoNote}` : videoNote)
      : statusText(state, feed.link, t)
  const canConnect = state === null || (state.phase === 'idle' && (state.voiceReady || state.viduReady))
  const canHangup = state !== null && (state.phase === 'live' || state.phase === 'connecting' || state.speaking)
  const presence: Presence = actionError !== null || (state !== null && state.error !== null && !state.speaking)
    ? 'error'
    : state?.phase === 'connecting'
      ? 'connecting'
      : state?.speaking === true
        ? 'speaking'
        : state?.thinking === true
          ? 'thinking'
          : state?.phase === 'live'
            ? 'listening'
            : 'idle'
  const modeReady = (candidate: CallMode): boolean => state === null
    || (candidate === 'voice' ? state.voiceReady : state.viduReady)
  const errorTitle = actionError ?? ((state?.phase === 'live' && rtc.error !== null
    ? rtc.error
    : state?.phase === 'live' && state.rtc === null
      ? t('status.videoUnavailable')
      : state?.error) ?? undefined)

  return (
    <>
      {children}
      <span
        ref={setAnchor}
        data-noesia="anchor"
        style={{ display: 'none' }}
        aria-hidden="true"
      />
      <style>{STYLE}</style>
      {hidden ? null : (
        <>
          <video
            ref={setIdleVideo}
            src="/noesia/media/idle.mp4"
            autoPlay
            loop
            muted
            playsInline
            preload="auto"
            data-noesia="idle-source"
            style={{ position: 'fixed', width: 360, height: 480, opacity: 0, pointerEvents: 'none', top: 0, left: 0, zIndex: -1 }}
            aria-hidden="true"
          />
          <video
            ref={rtc.setVideo}
            autoPlay
            playsInline
            data-noesia="rtc-source"
            style={rawVideoStyle}
            aria-hidden="true"
          />

          {collapsed && bubbleStyle !== null ? (
            <button
              type="button"
              className="noesia-bubble noesia-btn"
              style={bubbleStyle}
              title={t('action.expand')}
              aria-label={t('action.expand')}
              onClick={() => { setManual('open') }}
            >
              <img
                src="/noesia/media/avatar.png"
                alt=""
                style={{ width: '100%', height: '100%', objectFit: 'cover', objectPosition: '50% 12%' }}
              />
              {state?.speaking === true ? (
                <span
                  style={{
                    position: 'absolute', inset: -2, borderRadius: '50%',
                    border: `2px solid ${accent}`, opacity: 0.7,
                  }}
                  className="noesia-pulse"
                />
              ) : null}
            </button>
          ) : null}

          {!collapsed && overlay !== null ? (
            <div
              className="noesia-layer noesia-in"
              style={overlay}
              role="region"
              aria-label={t('aria.avatar')}
              data-noesia="overlay"
            >
              <div
                className="noesia-stage"
                style={{
                  position: 'relative',
                  height: '100%',
                  aspectRatio: '3 / 4',
                  pointerEvents: 'none',
                }}
              >
                <div
                  style={{
                    position: 'absolute', inset: 0,
                    borderRadius: 30, overflow: 'hidden',
                    background: 'transparent',
                  }}
                >
                  <img
                    src="/noesia/media/avatar.png"
                    alt=""
                    aria-hidden="true"
                    style={{
                      position: 'absolute', inset: 0, width: '100%', height: '100%',
                      objectFit: 'contain', opacity: idleVisible ? (idleDrawn || idleVideo === null ? 1 : 0) : 0,
                      filter: 'brightness(1.1) saturate(1.03)',
                      pointerEvents: 'none',
                    }}
                  />
                  {idleVideo !== null && rect !== null && idleVisible ? (
                    <div style={{ position: 'absolute', inset: 0, filter: 'brightness(1.1) saturate(1.03)' }}>
                      <CanvasKeyer video={idleVideo} active={idleActive} onFrame={markIdleDrawn} />
                    </div>
                  ) : null}
                  {rtc.video !== null && liveJoined ? (
                    <div style={{ position: 'absolute', inset: 0, opacity: liveKeyed ? 1 : 0 }}>
                      <CanvasKeyer
                        video={rtc.video}
                        active={!hidden && !collapsed && liveJoined}
                        onFrame={handleLiveFrame}
                      />
                    </div>
                  ) : null}
                  {voiceBlocked ? (
                    <button
                      type="button"
                      className="noesia-btn"
                      onClick={playVoice}
                      title={t('action.play')}
                      aria-label={t('action.play')}
                      style={{ position: 'absolute', left: '50%', bottom: 12, transform: 'translateX(-50%)' }}
                    >
                      <SpeakerIcon off={false} />
                    </button>
                  ) : null}
                  {rtc.audioBlocked ? (
                    <button
                      type="button"
                      className="noesia-btn"
                      onClick={playRtc}
                      title={t('action.play')}
                      aria-label={t('action.play')}
                      style={{ position: 'absolute', left: '50%', bottom: 12, transform: 'translateX(-50%)' }}
                    >
                      <SpeakerIcon off={false} />
                    </button>
                  ) : null}
                </div>
                <div
                  title={errorTitle}
                  style={{
                    position: 'absolute', left: '50%', bottom: -2, transform: 'translateX(-50%)',
                    maxWidth: 250, padding: '2px 9px', borderRadius: 999,
                    display: 'flex', alignItems: 'center', gap: 5,
                    background: 'color-mix(in srgb, var(--dsw-alias-bg-layer-1) 90%, transparent)',
                    border: '1px solid var(--dsw-alias-border-l1)',
                    color: state?.error !== null && state?.error !== undefined || actionError !== null ? 'var(--dsw-alias-state-error-primary)' : 'var(--dsw-alias-label-secondary)',
                    fontSize: 11, lineHeight: '16px', whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    backdropFilter: 'blur(8px)',
                  }}
                  data-noesia="status"
                  data-presence={presence}
                >
                  <span className="noesia-status-dot" data-presence={presence} aria-hidden="true" />
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{status}</span>
                  {presence === 'speaking' ? (
                    <span className="noesia-eq" aria-hidden="true">
                      <i /><i /><i /><i />
                    </span>
                  ) : null}
                  {presence === 'thinking' ? (
                    <span className="noesia-think" aria-hidden="true">
                      <i /><i /><i />
                    </span>
                  ) : null}
                </div>
              </div>

              <div
                style={{
                  display: 'flex', flexDirection: 'column', gap: 8,
                  alignSelf: 'center', pointerEvents: 'auto',
                }}
              >
                <div style={{ position: 'relative', display: 'flex' }} data-noesia="mode-picker">
                  <button
                    type="button"
                    className="noesia-btn"
                    disabled={!canConnect}
                    onClick={() => { setModeMenu((open) => !open) }}
                    title={t('action.connect')}
                    aria-label={t('action.connect')}
                    aria-expanded={modeMenu}
                    data-noesia="connect"
                  >
                    <SpeakerIcon off={false} />
                  </button>
                  {modeMenu && canConnect ? (
                    <div
                      className="noesia-menu"
                      role="menu"
                      aria-label={t('mode.choose')}
                      data-noesia="mode-menu"
                      style={{
                        position: 'absolute', left: 42, top: 0, width: 172, padding: 6,
                        display: 'flex', flexDirection: 'column', gap: 4, zIndex: 50,
                        borderRadius: 14, border: '1px solid var(--dsw-alias-border-l1)',
                        background: 'var(--dsw-alias-bg-layer-1)',
                        boxShadow: '0 12px 30px rgba(15, 18, 25, 0.18)',
                      }}
                    >
                      <button
                        type="button"
                        className="noesia-menu-item"
                        role="menuitem"
                        data-current={mode === 'vidu' ? 'true' : undefined}
                        disabled={!modeReady('vidu')}
                        onClick={() => { chooseMode('vidu') }}
                      >
                        <span>{t('mode.vidu')}</span>
                        <small>{t('mode.viduHint')}</small>
                      </button>
                      <button
                        type="button"
                        className="noesia-menu-item"
                        role="menuitem"
                        data-current={mode === 'voice' ? 'true' : undefined}
                        disabled={!modeReady('voice')}
                        onClick={() => { chooseMode('voice') }}
                      >
                        <span>{t('mode.voice')}</span>
                        <small>{t('mode.voiceHint')}</small>
                      </button>
                    </div>
                  ) : null}
                </div>
                <button
                  type="button"
                  className="noesia-btn noesia-btn-danger"
                  disabled={!canHangup}
                  onClick={() => { void stop() }}
                  title={t('action.stop')}
                  aria-label={t('action.stop')}
                  data-noesia="hangup"
                >
                  <PhoneIcon hangup />
                </button>
                <button
                  type="button"
                  className="noesia-btn"
                  onClick={() => { setManual('closed') }}
                  title={t('action.collapse')}
                  aria-label={t('action.collapse')}
                  data-noesia="collapse"
                >
                  <CollapseIcon up={false} />
                </button>
              </div>
            </div>
          ) : null}
        </>
      )}
    </>
  )
}
