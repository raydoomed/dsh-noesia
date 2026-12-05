import test from 'node:test'
import assert from 'node:assert/strict'

import { chunkForSpeech, sanitizeForSpeech, truncateForSpeech } from '../src/tts.ts'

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
