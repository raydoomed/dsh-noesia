import type { CSSProperties } from 'react'
import type { CallMode, Translate } from './companion.ts'

export type Presence = 'idle' | 'connecting' | 'listening' | 'thinking' | 'speaking' | 'error'

export function SpeakerIcon({ off }: { off: boolean }) {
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

export function PhoneIcon({ hangup = false }: { hangup?: boolean }) {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M7.6 10.8c1.4 2.8 3.8 5.1 6.6 6.6l2.2-2.2c.3-.3.7-.4 1-.2 1.1.4 2.3.6 3.6.6.6 0 1 .4 1 1V20c0 .6-.4 1-1 1C10.6 21 3 13.4 3 4c0-.6.4-1 1-1h3.4c.6 0 1 .4 1 1 0 1.2.2 2.4.6 3.6.1.4 0 .7-.2 1l-2.2 2.2z" fill="currentColor" transform={hangup ? 'rotate(135 12 12)' : 'rotate(-45 12 12)'} />
    </svg>
  )
}

export function CollapseIcon({ up }: { up: boolean }) {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" aria-hidden="true">
      <path d={up ? 'M6 14l6-6 6 6' : 'M6 10l6 6 6-6'} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

interface StatusPillProps {
  readonly t: Translate
  readonly status: string
  readonly presence: Presence
  readonly errorTitle: string | undefined
  readonly error: boolean
}

/** Presence pill under the stage: dot, one-line status, speaking/menu motion. */
export function StatusPill({ t, status, presence, errorTitle, error }: StatusPillProps) {
  return (
    <div
      title={errorTitle}
      style={{
        position: 'absolute', left: '50%', bottom: -2, transform: 'translateX(-50%)',
        maxWidth: 250, padding: '2px 9px', borderRadius: 999,
        display: 'flex', alignItems: 'center', gap: 5,
        background: 'color-mix(in srgb, var(--dsw-alias-bg-layer-1) 90%, transparent)',
        border: '1px solid var(--dsw-alias-border-l1)',
        color: error ? 'var(--dsw-alias-state-error-primary)' : 'var(--dsw-alias-label-secondary)',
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
  )
}

interface PlayAudioButtonProps {
  readonly t: Translate
  readonly onClick: () => void
}

/** Shown on the stage when the browser needs a gesture before audio may play. */
export function PlayAudioButton({ t, onClick }: PlayAudioButtonProps) {
  return (
    <button
      type="button"
      className="noesia-btn"
      onClick={onClick}
      title={t('action.play')}
      aria-label={t('action.play')}
      style={{ position: 'absolute', left: '50%', bottom: 12, transform: 'translateX(-50%)' }}
    >
      <SpeakerIcon off={false} />
    </button>
  )
}

interface ControlRailProps {
  readonly t: Translate
  readonly canConnect: boolean
  readonly canHangup: boolean
  readonly mode: CallMode
  readonly modeMenu: boolean
  readonly modeReady: (candidate: CallMode) => boolean
  readonly onToggleMenu: () => void
  readonly onChooseMode: (mode: CallMode) => void
  readonly onHangup: () => void
  readonly onCollapse: () => void
}

/** Right-hand controls: connect (with mode menu), hang up, collapse. */
export function ControlRail({
  t,
  canConnect,
  canHangup,
  mode,
  modeMenu,
  modeReady,
  onToggleMenu,
  onChooseMode,
  onHangup,
  onCollapse,
}: ControlRailProps) {
  return (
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
          onClick={onToggleMenu}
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
              onClick={() => { onChooseMode('vidu') }}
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
              onClick={() => { onChooseMode('voice') }}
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
        onClick={onHangup}
        title={t('action.stop')}
        aria-label={t('action.stop')}
        data-noesia="hangup"
      >
        <PhoneIcon hangup />
      </button>
      <button
        type="button"
        className="noesia-btn"
        onClick={onCollapse}
        title={t('action.collapse')}
        aria-label={t('action.collapse')}
        data-noesia="collapse"
      >
        <CollapseIcon up={false} />
      </button>
    </div>
  )
}

interface BubbleProps {
  readonly t: Translate
  readonly style: CSSProperties
  readonly speaking: boolean
  readonly accent: string
  readonly onExpand: () => void
}

/** Collapsed state: the small avatar button that reopens the layer. */
export function Bubble({ t, style, speaking, accent, onExpand }: BubbleProps) {
  return (
    <button
      type="button"
      className="noesia-bubble noesia-btn"
      style={style}
      title={t('action.expand')}
      aria-label={t('action.expand')}
      onClick={onExpand}
    >
      <img
        src="/noesia/media/avatar.png"
        alt=""
        style={{ width: '100%', height: '100%', objectFit: 'cover', objectPosition: '50% 12%' }}
      />
      {speaking ? (
        <span
          style={{
            position: 'absolute', inset: -2, borderRadius: '50%',
            border: `2px solid ${accent}`, opacity: 0.7,
          }}
          className="noesia-pulse"
        />
      ) : null}
    </button>
  )
}
