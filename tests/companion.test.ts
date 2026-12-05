import { test } from 'node:test'
import assert from 'node:assert/strict'
import { statusText } from '../src/client/companion.ts'
import type { Translate } from '../src/client/companion.ts'
import type { CompanionState } from '../src/state.ts'

const t: Translate = (key, params) => params?.seconds === undefined
  ? key
  : `${key}#${String(params.seconds)}`

function state(overrides: Partial<CompanionState> = {}): CompanionState {
  return {
    sessionId: 'session-1',
    configured: true,
    voiceReady: true,
    viduReady: true,
    mode: 'voice',
    phase: 'idle',
    speaking: false,
    thinking: false,
    voiceId: 'stella',
    rtc: null,
    billed: null,
    error: null,
    ...overrides,
  }
}

test('no state: idle, or connecting while the link is retrying', () => {
  assert.equal(statusText(null, 'open', t), 'status.idle')
  assert.equal(statusText(null, 'closed', t), 'status.idle')
  assert.equal(statusText(null, 'reconnecting', t), 'status.connecting')
})

test('unconfigured when neither mode is ready', () => {
  assert.equal(statusText(state({ voiceReady: false, viduReady: false }), 'open', t), 'status.unconfigured')
})

test('error wins unless the companion is already speaking', () => {
  assert.equal(statusText(state({ error: 'boom' }), 'open', t), 'status.error: boom')
  assert.equal(statusText(state({ phase: 'live', speaking: true, error: 'boom' }), 'open', t), 'status.speaking')
})

test('idle phase reports the bill of the last call', () => {
  assert.equal(statusText(state(), 'open', t), 'status.idle')
  assert.equal(statusText(state({ billed: 12.4 }), 'open', t), 'status.billed#12')
  assert.equal(statusText(state({ billed: 0.2 }), 'open', t), 'status.billed#0')
})

test('call phases map to thinking, connecting and live labels', () => {
  assert.equal(statusText(state({ phase: 'live', thinking: true }), 'open', t), 'status.thinking')
  assert.equal(statusText(state({ phase: 'connecting' }), 'open', t), 'status.connecting')
  assert.equal(statusText(state({ phase: 'live', mode: 'voice' }), 'open', t), 'status.voice')
  assert.equal(statusText(state({ phase: 'live', mode: 'vidu' }), 'open', t), 'status.live')
})

test('ended calls still show the bill', () => {
  assert.equal(statusText(state({ phase: 'error', billed: 30 }), 'open', t), 'status.billed#30')
  assert.equal(statusText(state({ phase: 'error' }), 'open', t), 'status.idle')
})
