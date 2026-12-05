import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import { CanvasKeyer } from './canvas-keyer.tsx'
import { useViduRtc } from './rtc.ts'
import { PcmPlayer } from './pcm-player.ts'
import type { CallMode, PcmCue, Translate } from './companion.ts'
import {
  control,
  readMode,
  statusText,
  useChatRect,
  useCompanion,
  useReservedSpace,
  useSessionId,
  writeMode,
} from './companion.ts'
import { STYLE } from './style.ts'
import { Bubble, ControlRail, PlayAudioButton, StatusPill } from './widgets.tsx'
import type { Presence } from './widgets.tsx'

export type { Translate } from './companion.ts'

export interface AvatarLayerProps {
  readonly hero: boolean
  readonly children: ReactNode
  readonly t: Translate
}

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
  const [liveKeyed, setLiveKeyed] = useState(false)
  const [liveFallback, setLiveFallback] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const liveKeyedRef = useRef(false)
  const liveFrameAt = useRef(0)
  const handleLiveFrame = useCallback(() => {
    liveFrameAt.current = Date.now()
    if (!liveKeyedRef.current) {
      liveKeyedRef.current = true
      setLiveKeyed(true)
    }
  }, [])
  // Only fall back to the raw (green-screen) video when keying genuinely cannot
  // work. A slow first frame must not flip this: the idle avatar covers the wait.
  const handleKeyerUnavailable = useCallback(() => { setLiveFallback(true) }, [])

  const rtc = useViduRtc(state?.mode === 'vidu' ? state.rtc : null)

  useEffect(() => {
    if (idleVideo === null) return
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
    return () => {
      clearInterval(watchdog)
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
  // The host clears `speaking` once it has written the last audio frame, but
  // the Vidu renderer and the RTC decoder trail it. `rtc.audible` follows the
  // SDK's level indication of the remote track, i.e. what is actually heard.
  const speaking = state?.speaking === true || rtc.audible
  const displayState = state !== null && speaking && !state.speaking ? { ...state, speaking } : state
  const status = actionError !== null
    ? actionError
    : videoNote !== null
      ? (speaking ? `${t('status.speaking')} · ${videoNote}` : videoNote)
      : statusText(displayState, feed.link, t)
  const canConnect = state === null || (state.phase === 'idle' && (state.voiceReady || state.viduReady))
  const canHangup = state !== null && (state.phase === 'live' || state.phase === 'connecting' || state.speaking)
  const presence: Presence = actionError !== null || (state !== null && state.error !== null && !speaking)
    ? 'error'
    : state?.phase === 'connecting'
      ? 'connecting'
      : speaking
        ? 'speaking'
        : state?.thinking === true
          ? 'thinking'
          : state?.phase === 'live'
            ? 'listening'
            : 'idle'
  const modeReady = (candidate: CallMode): boolean => state === null
    || (candidate === 'voice' ? state.voiceReady : state.viduReady)
  const errorTone = actionError !== null || (state?.error !== null && state?.error !== undefined)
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
            <Bubble
              t={t}
              style={bubbleStyle}
              speaking={speaking}
              accent={accent}
              onExpand={() => { setManual('open') }}
            />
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
                  {idleVideo !== null && rect !== null && idleVisible ? (
                    <div style={{ position: 'absolute', inset: 0, filter: 'brightness(1.1) saturate(1.03)' }}>
                      <CanvasKeyer video={idleVideo} active={idleActive} />
                    </div>
                  ) : null}
                  {rtc.video !== null && liveJoined ? (
                    <div style={{ position: 'absolute', inset: 0, opacity: liveKeyed ? 1 : 0 }}>
                      <CanvasKeyer
                        video={rtc.video}
                        active={!hidden && !collapsed && liveJoined}
                        onFrame={handleLiveFrame}
                        onUnavailable={handleKeyerUnavailable}
                      />
                    </div>
                  ) : null}
                  {voiceBlocked ? (
                    <PlayAudioButton t={t} onClick={playVoice} />
                  ) : null}
                  {rtc.audioBlocked ? (
                    <PlayAudioButton t={t} onClick={playRtc} />
                  ) : null}
                </div>
                <StatusPill t={t} status={status} presence={presence} errorTitle={errorTitle} error={errorTone} />
              </div>

              <ControlRail
                t={t}
                canConnect={canConnect}
                canHangup={canHangup}
                mode={mode}
                modeMenu={modeMenu}
                modeReady={modeReady}
                onToggleMenu={() => { setModeMenu((open) => !open) }}
                onChooseMode={chooseMode}
                onHangup={() => { void stop() }}
                onCollapse={() => { setManual('closed') }}
              />
            </div>
          ) : null}
        </>
      )}
    </>
  )
}
