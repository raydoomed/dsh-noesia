import { test } from 'node:test'
import assert from 'node:assert/strict'
import { hasAvatar, hasSpeech, normalizeConfig } from '../src/config.ts'

test('empty config uses documented defaults', () => {
  const config = normalizeConfig(undefined)
  assert.equal(config.viduApiKey, '')
  assert.equal(config.deepseekApiKey, '')
  assert.equal(config.voiceId, 'stella')
  assert.equal(config.maxSpeakChars, 4_000)
  assert.equal(config.viduModel, 'vidu-s2')
  assert.equal(config.viduApiHost, 'https://api.vidu.cn')
  assert.equal(config.deepseekTtsUrl, 'https://api.deepseek.com/v1/tools/tts')
})

test('getters read volatile refs on every access', () => {
  const ref = { value: 'key-1', get(): string { return this.value } }
  const config = normalizeConfig({ deepseekApiKey: ref })
  assert.equal(config.deepseekApiKey, 'key-1')
  ref.value = 'key-2'
  assert.equal(config.deepseekApiKey, 'key-2')
})

test('blank text falls back to defaults', () => {
  const config = normalizeConfig({ voiceId: '   ', deepseekApiKey: '  ' })
  assert.equal(config.voiceId, 'stella')
  assert.equal(config.deepseekApiKey, '')
})

test('api host drops trailing slashes and rejects non-http values', () => {
  assert.equal(normalizeConfig({ viduApiHost: 'https://api.vidu.cn///' }).viduApiHost, 'https://api.vidu.cn')
  assert.equal(normalizeConfig({ viduApiHost: 'http://127.0.0.1:8080/' }).viduApiHost, 'http://127.0.0.1:8080')
  assert.equal(normalizeConfig({ viduApiHost: 'ftp://example.com' }).viduApiHost, 'https://api.vidu.cn')
  assert.equal(normalizeConfig({ viduApiHost: 'api.vidu.cn' }).viduApiHost, 'https://api.vidu.cn')
})

test('maxSpeakChars is clamped to the sensible range', () => {
  assert.equal(normalizeConfig({ maxSpeakChars: 5_000 }).maxSpeakChars, 5_000)
  assert.equal(normalizeConfig({ maxSpeakChars: 10 }).maxSpeakChars, 200)
  assert.equal(normalizeConfig({ maxSpeakChars: 99_999 }).maxSpeakChars, 8_000)
  assert.equal(normalizeConfig({ maxSpeakChars: '2400' }).maxSpeakChars, 2_400)
  assert.equal(normalizeConfig({ maxSpeakChars: 'many' }).maxSpeakChars, 4_000)
})

test('readiness needs the TTS key, and avatar mode also a Vidu key', () => {
  assert.equal(hasSpeech(normalizeConfig({})), false)
  assert.equal(hasSpeech(normalizeConfig({ deepseekApiKey: 'k' })), true)
  assert.equal(hasAvatar(normalizeConfig({ deepseekApiKey: 'k' })), false)
  assert.equal(hasAvatar(normalizeConfig({ deepseekApiKey: 'k', viduApiKey: 'v' })), true)
})
