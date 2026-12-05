import { useEffect, useState } from 'react'
import type { CompanionState } from '../state.ts'
import type { LocaleKey } from './locales.ts'

export type Translate = (key: LocaleKey, params?: Record<string, string | number>) => string

const EVENTS_PATH = '/noesia/events'
const STATE_PATH = '/noesia/state'
const CONTROL_PATH = '/noesia/control'
const MODE_KEY = 'noesia-call-mode'

export type LinkState = 'opening' | 'open' | 'reconnecting' | 'closed'
export type CallMode = 'vidu' | 'voice'

export interface PcmCue {
  readonly stop: boolean
  readonly pcm?: string
}

export function readMode(): CallMode {
  try {
    return window.localStorage.getItem(MODE_KEY) === 'voice' ? 'voice' : 'vidu'
  } catch {
    return 'vidu'
  }
}

export function writeMode(mode: CallMode): void {
  try {
    window.localStorage.setItem(MODE_KEY, mode)
  } catch {
    /* preference is optional */
  }
}

export interface ChatRect {
  readonly top: number
  readonly left: number
  readonly width: number
}

export interface CompanionFeed {
  readonly state: CompanionState | null
  readonly link: LinkState
}

export function useCompanion(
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

export function useSessionId(anchorElement: HTMLSpanElement | null): string | undefined {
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

export function useChatRect(anchor: HTMLSpanElement | null, hidden: boolean): ChatRect | null {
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
export function useReservedSpace(anchor: HTMLSpanElement | null, height: number): void {
  useEffect(() => {
    const content = anchor?.closest<HTMLElement>('[data-conversation-content]')
    if (content === null || content === undefined) return
    const previous = content.style.paddingTop
    content.style.paddingTop = height > 0 ? `${height}px` : ''
    return () => { content.style.paddingTop = previous }
  }, [anchor, height])
}

export async function control(sessionId: string, action: string, mode?: CallMode): Promise<void> {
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

export function statusText(state: CompanionState | null, link: LinkState, t: Translate): string {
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
