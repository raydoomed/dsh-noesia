import test from 'node:test'
import assert from 'node:assert/strict'

import { chunkForSpeech, sanitizeForSpeech, streamSynthesize, truncateForSpeech } from '../src/tts.ts'
import type { TtsRequest } from '../src/tts.ts'
import { wav } from './support.ts'

const TABLE = [
  '下面是统计结果：',
  '| 名称 | 数量 |',
  '| --- | --- |',
  '| 苹果 | 3 |',
  '| 香蕉 | 5 |',
  '以上。',
].join('\n')

test('sanitize keeps prose that merely contains pipes', () => {
  const text = '价格是 3 | 5 元，按天计。'
  assert.equal(sanitizeForSpeech(text), text)
})

test('sanitize drops a GFM table but keeps the surrounding prose', () => {
  assert.equal(sanitizeForSpeech(TABLE), '下面是统计结果：\n以上。')
})

test('sanitize substitutes a spoken note for a table-only reply', () => {
  const text = ['| a | b |', '| --- | --- |', '| 1 | 2 |'].join('\n')
  assert.equal(sanitizeForSpeech(text), '表格内容在屏幕上，请查看聊天区。')
})

test('sanitize strips fences, links, markers and emphasis', () => {
  const text = [
    '# 标题',
    '- 看 [文档](https://example.com/doc) 第二节',
    '> 引用一句',
    '```js',
    'const x = 1',
    '```',
    '**重点**内容',
  ].join('\n')
  assert.equal(sanitizeForSpeech(text), '标题\n看 文档 第二节\n引用一句\n重点内容')
})

test('sanitize returns empty string for whitespace only', () => {
  assert.equal(sanitizeForSpeech('  \n\n '), '')
})

test('chunk returns a single chunk below the limit', () => {
  assert.deepEqual(chunkForSpeech('你好。', 240), ['你好。'])
  assert.deepEqual(chunkForSpeech('', 240), [])
})

test('chunk cuts at sentence boundaries when there is one', () => {
  assert.deepEqual(chunkForSpeech('你好。今天天气不错。', 6), ['你好。', '今天天气不错', '。'])
})

test('chunk never exceeds maxChars and loses no text', () => {
  const text = '一二三四五六七八九十甲乙丙丁'
  const chunks = chunkForSpeech(text, 4)
  assert.ok(chunks.every((chunk) => chunk.length <= 4))
  assert.equal(chunks.join(''), text)
})

test('truncate keeps short replies untouched', () => {
  assert.equal(truncateForSpeech('你好。', 240), '你好。')
})

test('truncate prefers the last sentence break over a hard cut', () => {
  assert.equal(truncateForSpeech('你好。今天天气不错。', 6), '你好。')
  assert.equal(truncateForSpeech('第一句话。第二句话。第三句话。', 8), '第一句话。')
})

test('truncate hard-cuts only when no sentence break exists', () => {
  assert.equal(truncateForSpeech('一二三四五六七八九十', 6), '一二三四五六')
})

function streamOf(chunks: Uint8Array[]): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk)
      controller.close()
    },
  })
}

function request(): TtsRequest {
  return {
    apiKey: 'sk-test',
    text: '你好',
    voiceId: 'stella',
    url: 'https://example.invalid/tts',
    signal: new AbortController().signal,
  }
}

async function synthesize(chunks: Uint8Array[]): Promise<number[]> {
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async () => new Response(streamOf(chunks), { status: 200 })) as typeof fetch
  try {
    const heard: number[] = []
    await streamSynthesize(request(), (pcm) => { heard.push(...pcm) })
    return heard
  } finally {
    globalThis.fetch = originalFetch
  }
}

test('streaming TTS normalizes a WAV body instead of playing its header', async () => {
  const payload = [0, 1, 2, 3, 4, 5]
  const body = wav(payload)
  // Odd chunk boundaries: format probing and sample carry both see splits.
  const heard = await synthesize([body.subarray(0, 5), body.subarray(5, 17), body.subarray(17)])
  assert.deepEqual(heard, payload)
})

test('streaming TTS keeps raw PCM and carries a half sample', async () => {
  const raw = new Uint8Array([1, 2, 3, 4, 5])
  const heard = await synthesize([raw.subarray(0, 3), raw.subarray(3)])
  assert.deepEqual(heard, [1, 2, 3, 4])
})
