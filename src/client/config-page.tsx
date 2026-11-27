import { useEffect, useMemo, useState } from 'react'
import type { Translate } from './avatar.tsx'

type FieldOp = { op: 'set' | 'unset'; path: Array<string | number>; value?: unknown }

export interface ConfigFormSnapshot {
  readonly status: 'loading' | 'ready' | 'unavailable'
  readonly value?: Record<string, unknown>
  readonly revision?: number
  readonly writable: boolean
}

export interface ConfigFormFace {
  getSnapshot(): ConfigFormSnapshot
  subscribe(listener: () => void): () => void
  mutate(ops: FieldOp[], expectedRevision?: number): Promise<boolean>
}

interface DescribeSnapshot {
  readonly status: 'idle' | 'loading' | 'ready' | 'error'
  readonly view?: {
    readonly namespaces?: ReadonlyArray<{ readonly ns: string }>
  }
}

interface DescribeFace {
  getSnapshot(): DescribeSnapshot
  subscribe(listener: () => void): () => void
  ensure(): Promise<unknown>
}

export interface ConfigFormsFace {
  get(entryId: string): ConfigFormFace
  describe(): DescribeFace
}

interface Draft {
  viduApiKey: string
  deepseekApiKey: string
  voiceId: string
  maxSpeakChars: string
  viduModel: string
  viduApiHost: string
  deepseekTtsUrl: string
}

function stringOf(value: unknown): string {
  return typeof value === 'string' ? value : typeof value === 'number' ? String(value) : ''
}

function draftOf(value: Record<string, unknown> | undefined): Draft {
  const source = value ?? {}
  return {
    viduApiKey: stringOf(source.viduApiKey),
    deepseekApiKey: stringOf(source.deepseekApiKey),
    voiceId: stringOf(source.voiceId) || 'stella',
    maxSpeakChars: stringOf(source.maxSpeakChars ?? 4_000),
    viduModel: stringOf(source.viduModel) || 'vidu-s2',
    viduApiHost: stringOf(source.viduApiHost) || 'https://api.vidu.cn',
    deepseekTtsUrl: stringOf(source.deepseekTtsUrl) || 'https://api.deepseek.com/v1/tools/tts',
  }
}

interface ConfigPageProps {
  readonly forms: ConfigFormsFace | undefined
  readonly t: Translate
}

export function ConfigPage({ forms, t }: ConfigPageProps) {
  const describe = forms?.describe()
  const [describeSnapshot, setDescribeSnapshot] = useState<DescribeSnapshot>(() => describe?.getSnapshot() ?? { status: 'idle' })
  const [form, setForm] = useState<ConfigFormFace | undefined>(undefined)
  const [snapshot, setSnapshot] = useState<ConfigFormSnapshot>(() => form?.getSnapshot() ?? {
    status: 'unavailable',
    writable: false,
  })
  const [draft, setDraft] = useState<Draft>(() => draftOf(snapshot.value))
  const [notice, setNotice] = useState<'idle' | 'saving' | 'saved' | 'failed' | 'unchanged'>('idle')

  useEffect(() => {
    if (describe === undefined) return
    void describe.ensure()
    const sync = (): void => { setDescribeSnapshot(describe.getSnapshot()) }
    sync()
    return describe.subscribe(sync)
  }, [describe])

  const namespace = useMemo(() => {
    const rows = describeSnapshot.view?.namespaces ?? []
    const exact = rows.find((row) => row.ns === 'include:noesia-companion' || row.ns === 'noesia-companion')
    return exact?.ns ?? rows.find((row) => row.ns.includes('noesia'))?.ns
  }, [describeSnapshot])

  useEffect(() => {
    if (forms === undefined || namespace === undefined) {
      setForm(undefined)
      return
    }
    setForm(forms.get(namespace))
  }, [forms, namespace])

  useEffect(() => {
    if (form === undefined) {
      setSnapshot({ status: 'unavailable', writable: false })
      return
    }
    const sync = (): void => { setSnapshot(form.getSnapshot()) }
    sync()
    return form.subscribe(sync)
  }, [form])

  useEffect(() => {
    if (snapshot.status !== 'ready') return
    setDraft(draftOf(snapshot.value))
    setNotice((current) => (current === 'saved' || current === 'failed' ? current : 'idle'))
  }, [snapshot.status, snapshot.revision])

  const base = useMemo(() => draftOf(snapshot.value), [snapshot.value])
  const dirty = (Object.keys(draft) as Array<keyof Draft>).some((key) => draft[key] !== base[key])
  const editable = snapshot.status === 'ready' && snapshot.writable && notice !== 'saving'

  const set = (key: keyof Draft, value: string): void => {
    setDraft((previous) => ({ ...previous, [key]: value }))
    setNotice('idle')
  }

  const save = async (): Promise<void> => {
    if (form === undefined) return
    const operations: FieldOp[] = []
    for (const key of Object.keys(draft) as Array<keyof Draft>) {
      if (draft[key] === base[key]) continue
      let value: unknown = draft[key].trim()
      if (key === 'maxSpeakChars') {
        const chars = Number(draft.maxSpeakChars)
        if (!Number.isFinite(chars)) {
          setNotice('failed')
          return
        }
        value = Math.min(8_000, Math.max(200, Math.round(chars)))
      }
      operations.push({ op: 'set', path: [key], value })
    }
    if (operations.length === 0) {
      setNotice('unchanged')
      return
    }
    setNotice('saving')
    try {
      const ok = await form.mutate(operations, snapshot.revision)
      setNotice(ok ? 'saved' : 'failed')
    } catch {
      setNotice('failed')
    }
  }

  if (form === undefined && describeSnapshot.status !== 'ready' && describeSnapshot.status !== 'error') {
    return <section className="noesia-config" data-noesia="config"><p>{t('config.loading')}</p></section>
  }
  if (snapshot.status === 'loading') {
    return <section className="noesia-config" data-noesia="config"><p>{t('config.loading')}</p></section>
  }
  if (snapshot.status === 'unavailable') {
    return (
      <section className="noesia-config" data-noesia="config">
        <p>{t('config.unavailable')}</p>
        <p className="noesia-config-hint">{t('config.unavailableHint')}</p>
      </section>
    )
  }

  return (
    <section className="noesia-config" data-noesia="config">
      <style>{`
        .noesia-config { display: flex; flex-direction: column; gap: 12px; padding: 14px 16px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 12px; background: var(--dsw-alias-bg-layer-1); }
        .noesia-config h4 { margin: 0; font-size: 14px; line-height: 22px; color: var(--dsw-alias-label-primary); }
        .noesia-config p { margin: 0; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary); }
        .noesia-config-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px 14px; }
        .noesia-config-field { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
        .noesia-config-field > span { font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary); }
        .noesia-config input, .noesia-config select {
          width: 100%; box-sizing: border-box; height: 32px; padding: 0 9px;
          border: 1px solid var(--dsw-alias-border-l1); border-radius: 8px;
          background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary);
          font: inherit; font-size: 13px; outline: none;
        }
        .noesia-config input:focus, .noesia-config select:focus { border-color: var(--dsw-alias-brand-primary); }
        .noesia-config input:disabled, .noesia-config select:disabled { opacity: .55; }
        .noesia-config details { border-top: 1px dashed var(--dsw-alias-border-l1); padding-top: 10px; }
        .noesia-config summary { cursor: pointer; font-size: 12px; color: var(--dsw-alias-label-secondary); }
        .noesia-config-actions { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
        .noesia-config-status { font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary); }
        .noesia-config-status[data-tone="error"] { color: var(--dsw-alias-state-error-primary); }
        .noesia-config-status[data-tone="done"] { color: var(--dsw-alias-state-success-primary); }
        .noesia-config-save {
          height: 30px; padding: 0 14px; border: none; border-radius: 8px;
          background: var(--dsw-alias-brand-primary); color: #fff;
          font: inherit; font-size: 13px; cursor: pointer;
        }
        .noesia-config-save:disabled { opacity: .45; cursor: default; }
        .noesia-config-hint { font-size: 11px; line-height: 17px; color: var(--dsw-alias-label-secondary); }
        @media (max-width: 620px) { .noesia-config-grid { grid-template-columns: 1fr; } }
      `}</style>
      <div>
        <h4>{t('config.title')}</h4>
        <p>{t('config.description')}</p>
      </div>
      <div className="noesia-config-grid">
        <label className="noesia-config-field">
          <span>{t('config.viduKey')}</span>
          <input
            type="password"
            value={draft.viduApiKey}
            disabled={!editable}
            autoComplete="off"
            spellCheck={false}
            placeholder={t('config.placeholderVidu')}
            onChange={(event) => { set('viduApiKey', event.target.value) }}
          />
        </label>
        <label className="noesia-config-field">
          <span>{t('config.deepseekKey')}</span>
          <input
            type="password"
            value={draft.deepseekApiKey}
            disabled={!editable}
            autoComplete="off"
            spellCheck={false}
            placeholder={t('config.placeholderDeepseek')}
            onChange={(event) => { set('deepseekApiKey', event.target.value) }}
          />
        </label>
        <label className="noesia-config-field">
          <span>{t('config.voice')}</span>
          <select
            value={draft.voiceId}
            disabled={!editable}
            onChange={(event) => { set('voiceId', event.target.value) }}
          >
            <option value="stella">stella</option>
            <option value="tide">tide</option>
          </select>
        </label>
      </div>
      <details>
        <summary>{t('config.advanced')}</summary>
        <div className="noesia-config-grid" style={{ marginTop: 10 }}>
          <label className="noesia-config-field">
            <span>{t('config.viduModel')}</span>
            <input value={draft.viduModel} disabled={!editable} onChange={(event) => { set('viduModel', event.target.value) }} />
          </label>
          <label className="noesia-config-field">
            <span>{t('config.viduHost')}</span>
            <input value={draft.viduApiHost} disabled={!editable} onChange={(event) => { set('viduApiHost', event.target.value) }} />
          </label>
          <label className="noesia-config-field">
            <span>{t('config.ttsUrl')}</span>
            <input value={draft.deepseekTtsUrl} disabled={!editable} onChange={(event) => { set('deepseekTtsUrl', event.target.value) }} />
          </label>
          <label className="noesia-config-field">
            <span>{t('config.maxChars')}</span>
            <input type="number" min={200} max={8000} value={draft.maxSpeakChars} disabled={!editable} onChange={(event) => { set('maxSpeakChars', event.target.value) }} />
          </label>
        </div>
      </details>
      <div className="noesia-config-actions">
        <span className="noesia-config-status" data-tone={notice === 'failed' ? 'error' : notice === 'saved' ? 'done' : undefined} role="status">
          {notice === 'saving' ? t('config.saving')
            : notice === 'saved' ? t('config.saved')
              : notice === 'failed' ? t('config.failed')
                : notice === 'unchanged' ? t('config.noChange')
                  : !snapshot.writable ? t('config.readonly')
                    : t('config.keysHint')}
        </span>
        <button type="button" className="noesia-config-save" disabled={!editable || !dirty} onClick={() => { void save() }}>
          {t('config.save')}
        </button>
      </div>
      <p className="noesia-config-hint">{t('config.restartHint')}</p>
    </section>
  )
}
