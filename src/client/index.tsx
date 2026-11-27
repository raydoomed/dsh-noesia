import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { ReactNode } from 'react'
import { AvatarLayer } from './avatar.tsx'
import type { Translate } from './avatar.tsx'
import { ConfigPage } from './config-page.tsx'
import type { ConfigFormsFace } from './config-page.tsx'
import { en, zh } from './locales.ts'
import type { LocaleKey } from './locales.ts'

export const inject = ['slots', 'locale']

const NS = 'noesiaCompanion'

interface LocaleFace {
  register(ns: string, dicts: Record<string, Record<string, string>>): () => void
  bind(ns: string): (key: string) => string
}

interface HeroFrameProps {
  readonly hero: boolean
  readonly children: ReactNode
}

export function apply(ctx: Context): void {
  const locale = (ctx as unknown as { locale: LocaleFace }).locale
  const bound = locale.bind(NS)
  const t: Translate = (key: LocaleKey, params?: Record<string, string | number>): string => {
    let text = bound(key)
    if (params !== undefined) {
      for (const [name, value] of Object.entries(params)) {
        text = text.replaceAll(`{${name}}`, String(value))
      }
    }
    return text
  }

  ctx.effect(() => locale.register(NS, { en, zh }))

  const configForms = (ctx as unknown as { get(name: string): unknown }).get('configForms') as ConfigFormsFace | undefined
  // The plugin-manager slots are declared by a package this bundle does not
  // depend on at build time; the runtime slot registry still accepts them.
  const rawSlots = ctx.slots as unknown as {
    inject(key: string, callback: () => () => void): () => void
    register(options: Record<string, unknown>, component: () => ReactNode): () => void
  }
  // The avatar must work even in profiles that do not mount Settings. The
  // config page is an optional child that appears only when configForms lives.
  ctx.inject(['configForms'], (configCtx) => {
    const forms = (configCtx as unknown as { configForms: ConfigFormsFace }).configForms
    configCtx.effect(() => rawSlots.inject('plugins.bundle.config', () => rawSlots.register({
      name: 'plugins.bundle.config',
      key: '@noesia/companion',
      locale: NS,
    }, () => <ConfigPage forms={forms ?? configForms} t={t} />)))
  })

  ctx.effect(() => ctx.slots.inject('conversation.hero.frame', () => ctx.slots.register({
    name: 'conversation.hero.frame',
    id: 'noesia-avatar',
    order: 10,
  }, (props) => {
    const owner = props as unknown as HeroFrameProps
    return (
      <AvatarLayer hero={owner.hero} t={t}>
        {owner.children}
      </AvatarLayer>
    )
  })))
}
