import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'

export type RequireFile = () => Promise<{ path: string; size: number } | undefined>

interface CachedFile {
  readonly path: string
  readonly size: number
}

const fileCache = new Map<string, CachedFile>()

async function resolveFile(url: URL, requireFile: RequireFile): Promise<CachedFile | undefined> {
  const cached = fileCache.get(url.href)
  if (cached !== undefined) return cached
  const resolved = await requireFile()
  if (resolved === undefined) return undefined
  const info = await stat(resolved.path)
  if (!info.isFile()) return undefined
  const entry = { path: resolved.path, size: info.size }
  fileCache.set(url.href, entry)
  return entry
}

function parseRange(header: string | undefined, size: number): { start: number; end: number } | undefined {
  if (header === undefined) return undefined
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (match === null) return undefined
  const startText = match[1] ?? ''
  const endText = match[2] ?? ''
  if (startText === '' && endText === '') return undefined
  if (startText === '') {
    const suffix = Number(endText)
    if (!Number.isFinite(suffix) || suffix <= 0) return undefined
    return { start: Math.max(0, size - suffix), end: size - 1 }
  }
  const start = Number(startText)
  if (!Number.isFinite(start) || start < 0 || start >= size) return undefined
  const end = endText === '' ? size - 1 : Math.min(size - 1, Number(endText))
  if (!Number.isFinite(end) || end < start) return undefined
  return { start, end }
}

export async function serveFile(
  req: IncomingMessage,
  res: ServerResponse,
  headers: Record<string, string>,
  requireFile: RequireFile,
): Promise<void> {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { allow: 'GET, HEAD', 'content-type': 'text/plain; charset=utf-8' })
    res.end('method not allowed\n')
    return
  }
  const url = new URL(req.url ?? '/', 'http://localhost')
  const file = await resolveFile(url, requireFile)
  if (file === undefined) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
    res.end('not found\n')
    return
  }
  const range = parseRange(req.headers.range, file.size)
  if (range === undefined) {
    res.writeHead(200, {
      ...headers,
      'content-length': String(file.size),
      'accept-ranges': 'bytes',
    })
    if (req.method === 'HEAD') {
      res.end()
      return
    }
    createReadStream(file.path).on('error', () => { res.destroy() }).pipe(res)
    return
  }
  const length = range.end - range.start + 1
  res.writeHead(206, {
    ...headers,
    'content-range': `bytes ${range.start}-${range.end}/${file.size}`,
    'content-length': String(length),
    'accept-ranges': 'bytes',
  })
  if (req.method === 'HEAD') {
    res.end()
    return
  }
  createReadStream(file.path, { start: range.start, end: range.end })
    .on('error', () => { res.destroy() })
    .pipe(res)
}
