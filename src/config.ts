export interface CompanionConfig {
  readonly viduApiKey: string
  readonly deepseekApiKey: string
  readonly voiceId: string
  readonly maxSpeakChars: number
  readonly viduModel: string
  readonly viduApiHost: string
  readonly deepseekTtsUrl: string
}

const DEFAULT_VIDU_HOST = 'https://api.vidu.cn'
const DEFAULT_TTS_URL = 'https://api.deepseek.com/v1/tools/tts'

/** Read one value whether the loader passed a plain value or a volatile ref. */
function liveValue(value: unknown): unknown {
  if (value !== null && typeof value === 'object' && typeof (value as { get?: unknown }).get === 'function') {
    try {
      return (value as { get: () => unknown }).get()
    } catch {
      return undefined
    }
  }
  return value
}

function textOf(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : fallback
}

function integerOf(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : Number.NaN
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(max, Math.max(min, Math.round(parsed)))
}

/**
 * Build a live view over the loader config. Volatile fields are references:
 * reading a property each time picks up edits made on the plugin page without
 * restarting the plugin.
 */
export function normalizeConfig(raw: unknown): CompanionConfig {
  const source = raw !== null && typeof raw === 'object' ? raw as Record<string, unknown> : {}
  const read = (key: string): unknown => liveValue(source[key])
  return {
    get viduApiKey(): string {
      return textOf(read('viduApiKey'), '')
    },
    get deepseekApiKey(): string {
      return textOf(read('deepseekApiKey'), '')
    },
    get voiceId(): string {
      return textOf(read('voiceId'), 'stella')
    },
    get maxSpeakChars(): number {
      return integerOf(read('maxSpeakChars'), 4_000, 200, 8_000)
    },
    get viduModel(): string {
      return textOf(read('viduModel'), 'vidu-s2')
    },
    get viduApiHost(): string {
      const host = textOf(read('viduApiHost'), DEFAULT_VIDU_HOST).replace(/\/+$/, '')
      return /^https?:\/\//.test(host) ? host : DEFAULT_VIDU_HOST
    },
    get deepseekTtsUrl(): string {
      return textOf(read('deepseekTtsUrl'), DEFAULT_TTS_URL)
    },
  }
}

/** DeepSeek TTS is the one capability every call mode needs. */
export function hasSpeech(config: CompanionConfig): boolean {
  return config.deepseekApiKey !== ''
}

/** The avatar mode additionally needs a Vidu key. */
export function hasAvatar(config: CompanionConfig): boolean {
  return hasSpeech(config) && config.viduApiKey !== ''
}
