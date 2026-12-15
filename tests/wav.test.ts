import test from 'node:test'
import assert from 'node:assert/strict'

import { pcmFromAudioResponse } from '../src/wav.ts'
import { wav } from './support.ts'

test('raw PCM passes through unchanged', () => {
  const raw = new Uint8Array([1, 0, 2, 0])
  assert.deepEqual(pcmFromAudioResponse(raw), raw)
})

test('WAV keeps only the data chunk', () => {
  const payload = [0, 1, 2, 3]
  assert.deepEqual(pcmFromAudioResponse(wav(payload)), new Uint8Array(payload))
})

test('truncated RIFF returns no audio instead of garbage', () => {
  const bytes = wav([0, 1]).subarray(0, 40)
  assert.equal(pcmFromAudioResponse(bytes).byteLength, 0)
})
