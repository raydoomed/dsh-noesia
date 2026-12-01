import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type {} from '@deepseek-ai/dsh-client-connection'
import Schema from '@deepseek-ai/schemastery'
import { hasAvatar, hasSpeech, normalizeConfig } from './config.ts'
import { CompanionSession } from './session.ts'
import type { VoiceClip } from './session.ts'
import { serveFile } from './media.ts'
import type { CompanionMode, CompanionState } from './state.ts'

export const name = 'noesia'

export const Config = Schema.object({
  viduApiKey: Schema.string().default('').description('Vidu API key, for the component avatar session.').volatile(),
  deepseekApiKey: Schema.string().default('').description('DeepSeek API key, used only for TTS.').volatile(),
  voiceId: Schema.string().default('stella').description('DeepSeek TTS voice: stella or tide.').volatile(),
  maxSpeakChars: Schema.number().default(4_000).min(200).max(8_000)
    .description('Maximum characters read from one assistant reply.').volatile(),
  viduModel: Schema.string().default('vidu-s2').description('Vidu component model.').volatile(),
  viduApiHost: Schema.string().default('https://api.vidu.cn').description('Vidu API host.').volatile(),
  deepseekTtsUrl: Schema.string().default('https://api.deepseek.com/v1/tools/tts')
    .description('DeepSeek TTS endpoint.').volatile(),
})

export const inject = ['webServer', 'connection']

const BASE = '/noesia'
const EVENTS_PATH = `${BASE}/events`
const CONTROL_PATH = `${BASE}/control`
const STATE_PATH = `${BASE}/state`
const MEDIA_PREFIX = `${BASE}/media`
const AUDIO_PREFIX = `${BASE}/audio`
const EMPTY_WATCH_GRACE_MS = 10_000

const IDLE_VIDEO = fileURLToPath(new URL('../assets/idle_video.mp4', import.meta.url))
const AVATAR_PNG = fileURLToPath(new URL('../assets/transparent/noesia_transparent.png', import.meta.url))

type Rejection = 401 | 403 | undefined

function rejectionOf(ctx: Context, req: IncomingMessage): Rejection {
  const admission = ctx.connection.admit({ headers: req.headers })
  return 'rejection' in admission ? admission.rejection : undefined
}

function writeJson(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(text),
  })
  res.end(text)
}

function writeRejected(res: ServerResponse, status: 401 | 403): void {
  res.writeHead(status, {
    'content-type': 'text/plain; charset=utf-8',
    'cache-control': 'no-store',
  })
  res.end(status === 401 ? 'unauthorized\n' : 'forbidden\n')
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function readBody(req: IncomingMessage, limit = 16 * 1024): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > limit) {
        reject(new Error('request body too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => { resolve(Buffer.concat(chunks).toString('utf8')) })
    req.on('error', reject)
  })
}

interface AssistantEvent {
  readonly type?: string
  readonly data?: {
    readonly interrupted?: boolean
    readonly message?: {
      readonly content?: readonly unknown[]
    }
  }
}

function textOfEvent(event: AssistantEvent): string {
  if (event.data?.interrupted === true) return ''
  // assistant/message nests the model message; user/message *is* the message
  // and carries `content` directly.
  const direct = (event.data as { content?: unknown } | undefined)?.content
  if (typeof direct === 'string') return direct.trim()
  const blocks = Array.isArray(direct)
    ? direct
    : event.data?.message?.content
  if (!Array.isArray(blocks)) return ''
  const parts: string[] = []
  for (const raw of blocks) {
    if (raw === null || typeof raw !== 'object') continue
    const block = raw as Record<string, unknown>
    const kind = typeof block.type === 'string' ? block.type : typeof block.kind === 'string' ? block.kind : ''
    if (kind !== 'text') continue
    const text = block.text
    if (typeof text === 'string' && text.trim() !== '') parts.push(text)
  }
  return parts.join('\n').trim()
}

export function apply(ctx: Context, rawConfig: unknown): void {
  const config = normalizeConfig(rawConfig)
  if (!hasSpeech(config)) {
    console.warn('[noesia] DeepSeek API key 未配置：数字人保持待机，不建立会话、不出声')
  } else if (!hasAvatar(config)) {
    console.warn('[noesia] Vidu API key 未配置：数字人不可用，仍可使用语音模式')
  }

  const sessions = new Map<string, CompanionSession>()
  const watchers = new Map<string, Set<ServerResponse>>()
  const disposeTimers = new Map<string, ReturnType<typeof setTimeout>>()
  const audioClips = new Map<string, { readonly wav: Uint8Array; readonly sessionId: string }>()

  const sendEvent = (sessionId: string, event: string, payload: unknown): void => {
    const peers = watchers.get(sessionId)
    if (peers === undefined || peers.size === 0) return
    const frame = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`
    for (const peer of [...peers]) {
      try {
        peer.write(frame)
      } catch {
        peers.delete(peer)
      }
    }
  }

  const broadcast = (sessionId: string, state: CompanionState): void => {
    sendEvent(sessionId, 'state', state)
  }

  const clearAudio = (sessionId: string): void => {
    for (const [id, clip] of audioClips) {
      if (clip.sessionId === sessionId) audioClips.delete(id)
    }
  }

  const publishAudio = (sessionId: string, clip: VoiceClip | null): void => {
    if (clip === null) {
      clearAudio(sessionId)
      sendEvent(sessionId, 'audio', { stop: true })
      return
    }
    clearAudio(sessionId)
    const id = randomUUID()
    audioClips.set(id, { wav: clip.wav, sessionId })
    sendEvent(sessionId, 'audio', { id, url: `${AUDIO_PREFIX}/${id}.wav` })
  }

  const createSession = (sessionId: string): CompanionSession => {
    const existing = sessions.get(sessionId)
    if (existing !== undefined) return existing
    const created = new CompanionSession(
      config,
      sessionId,
      (state) => { broadcast(sessionId, state) },
      (clip) => { publishAudio(sessionId, clip) },
    )
    sessions.set(sessionId, created)
    const timer = disposeTimers.get(sessionId)
    if (timer !== undefined) {
      clearTimeout(timer)
      disposeTimers.delete(sessionId)
    }
    return created
  }

  const watch = (sessionId: string, res: ServerResponse): (() => void) => {
    const session = createSession(sessionId)
    let peers = watchers.get(sessionId)
    if (peers === undefined) {
      peers = new Set()
      watchers.set(sessionId, peers)
    }
    peers.add(res)
    session.setWatchers(peers.size)
    const timer = disposeTimers.get(sessionId)
    if (timer !== undefined) {
      clearTimeout(timer)
      disposeTimers.delete(sessionId)
    }
    return () => {
      peers?.delete(res)
      session.setWatchers(peers?.size ?? 0)
      if ((peers?.size ?? 0) === 0) {
        const pending = setTimeout(() => {
          disposeTimers.delete(sessionId)
          if ((watchers.get(sessionId)?.size ?? 0) > 0) return
          void session.dispose()
          watchers.delete(sessionId)
          sessions.delete(sessionId)
        }, EMPTY_WATCH_GRACE_MS)
        pending.unref?.()
        disposeTimers.set(sessionId, pending)
      }
    }
  }

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: EVENTS_PATH,
    handler: (req, res) => {
      const rejection = rejectionOf(ctx, req)
      if (rejection !== undefined) {
        writeRejected(res, rejection)
        return
      }
      if (req.method !== 'GET') {
        writeJson(res, 405, { error: 'method not allowed' })
        return
      }
      const sessionId = new URL(req.url ?? EVENTS_PATH, 'http://localhost').searchParams.get('session') ?? ''
      if (sessionId === '') {
        writeJson(res, 400, { error: 'session is required' })
        return
      }
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-store',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
      })
      res.write('retry: 3000\n\n')
      const detach = watch(sessionId, res)
      const session = sessions.get(sessionId)
      if (session !== undefined) {
        res.write(`event: state\ndata: ${JSON.stringify(session.state())}\n\n`)
      }
      const keepAlive = setInterval(() => {
        try {
          res.write(': ping\n\n')
        } catch {
          /* closed */
        }
      }, 15_000)
      keepAlive.unref?.()
      let closed = false
      const close = (): void => {
        if (closed) return
        closed = true
        clearInterval(keepAlive)
        detach()
      }
      req.on('close', close)
      res.on('close', close)
      res.on('error', close)
    },
  }))

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: CONTROL_PATH,
    handler: (req, res) => {
      const rejection = rejectionOf(ctx, req)
      if (rejection !== undefined) {
        writeRejected(res, rejection)
        return
      }
      if (req.method !== 'POST') {
        writeJson(res, 405, { error: 'method not allowed' })
        return
      }
      void (async () => {
        let body: Record<string, unknown>
        try {
          const raw = await readBody(req)
          const parsed = JSON.parse(raw) as unknown
          body = parsed !== null && typeof parsed === 'object' ? parsed as Record<string, unknown> : {}
        } catch (error) {
          writeJson(res, 400, { error: messageOf(error) })
          return
        }
        const sessionId = typeof body.session === 'string' ? body.session : ''
        const action = typeof body.action === 'string' ? body.action : ''
        const requestedMode = body.mode
        if (sessionId === '') {
          writeJson(res, 400, { error: 'session is required' })
          return
        }
        if (requestedMode !== undefined && requestedMode !== 'vidu' && requestedMode !== 'voice') {
          writeJson(res, 400, { error: 'mode must be vidu or voice' })
          return
        }
        const mode: CompanionMode = requestedMode === 'voice' ? 'voice' : 'vidu'
        const session = createSession(sessionId)
        try {
          switch (action) {
            case 'connect':
              await session.connect(mode)
              break
            case 'stop':
            case 'hangup':
              await session.hangup(action)
              break
            case 'interrupt':
              session.interrupt()
              break
            case 'state':
              break
            default:
              writeJson(res, 400, { error: `unknown action: ${action}` })
              return
          }
          writeJson(res, 200, { ok: true, state: session.state() })
        } catch (error) {
          writeJson(res, 500, { ok: false, error: messageOf(error), state: session.state() })
        }
      })()
    },
  }))

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: STATE_PATH,
    handler: (req, res) => {
      const rejection = rejectionOf(ctx, req)
      if (rejection !== undefined) {
        writeRejected(res, rejection)
        return
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        writeJson(res, 405, { error: 'method not allowed' })
        return
      }
      const sessionId = new URL(req.url ?? STATE_PATH, 'http://localhost').searchParams.get('session') ?? ''
      const session = sessionId === '' ? undefined : sessions.get(sessionId)
      writeJson(res, 200, {
        configured: hasSpeech(config),
        voiceReady: hasSpeech(config),
        viduReady: hasAvatar(config),
        voiceId: config.voiceId,
        state: session?.state() ?? null,
      })
    },
  }))

  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: AUDIO_PREFIX,
    handler: (req, res) => {
      const rejection = rejectionOf(ctx, req)
      if (rejection !== undefined) {
        writeRejected(res, rejection)
        return
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        writeJson(res, 405, { error: 'method not allowed' })
        return
      }
      const pathname = new URL(req.url ?? '/', 'http://localhost').pathname
      const match = /^\/noesia\/audio\/([0-9a-f-]+)\.wav$/.exec(pathname)
      if (match === null) {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
        res.end('not found\n')
        return
      }
      const clip = audioClips.get(match[1] as string)
      if (clip === undefined) {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
        res.end('not found\n')
        return
      }
      res.writeHead(200, {
        'content-type': 'audio/wav',
        'content-length': clip.wav.byteLength,
        'cache-control': 'no-store',
      })
      if (req.method === 'HEAD') res.end()
      else res.end(Buffer.from(clip.wav))
    },
  }))

  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: MEDIA_PREFIX,
    handler: (req, res) => {
      const rejection = rejectionOf(ctx, req)
      if (rejection !== undefined) {
        writeRejected(res, rejection)
        return
      }
      const url = new URL(req.url ?? '/', 'http://localhost')
      if (url.pathname === `${MEDIA_PREFIX}/idle.mp4`) {
        void serveFile(req, res, {
          'content-type': 'video/mp4',
          'cache-control': 'public, max-age=3600',
        }, async () => ({ path: IDLE_VIDEO, size: 0 }))
        return
      }
      if (url.pathname === `${MEDIA_PREFIX}/avatar.png`) {
        void serveFile(req, res, {
          'content-type': 'image/png',
          'cache-control': 'public, max-age=3600',
        }, async () => ({ path: AVATAR_PNG, size: 0 }))
        return
      }
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('not found\n')
    },
  }))

  const on = ctx.on as unknown as (
    name: string,
    listener: (session: { id: string }, event: AssistantEvent) => void,
  ) => () => void
  const offEvent = on('session/event', (session, event) => {
    if (event.type === 'user/message') {
      const text = textOfEvent(event)
      const current = sessions.get(session.id)
      if (text !== '') current?.userSaid(text)
      else current?.interrupt()
      return
    }
    if (event.type !== 'assistant/message') return
    const text = textOfEvent(event)
    if (text === '') return
    sessions.get(session.id)?.enqueue(text)
  })
  ctx.effect(() => offEvent)

  const onSettings = ctx.on as unknown as (
    name: string,
    listener: (namespace: string, revision: number) => void,
  ) => () => void
  const offSettings = onSettings('settings/document-updated', (namespace) => {
    if (!namespace.includes('noesia')) return
    for (const session of sessions.values()) session.refresh()
  })
  ctx.effect(() => offSettings)

  ctx.effect(() => () => {
    for (const timer of disposeTimers.values()) clearTimeout(timer)
    disposeTimers.clear()
    for (const peers of watchers.values()) {
      for (const peer of peers) {
        try {
          peer.end()
        } catch {
          /* closed */
        }
      }
    }
    watchers.clear()
    audioClips.clear()
    for (const session of sessions.values()) void session.dispose()
    sessions.clear()
  })
}
