import { mock, test } from 'node:test'
import assert from 'node:assert/strict'

import { normalizeConfig } from '../src/config.ts'
import { CompanionSession } from '../src/session.ts'

test('a connect timeout returns the companion to idle instead of staying connecting', async () => {
  const originalFetch = globalThis.fetch
  // Resolve the Vidu create call only once the connect timeout aborts, so the
  // abort lands exactly on the post-create check.
  globalThis.fetch = ((_input: RequestInfo | URL, init?: RequestInit) => {
    return new Promise<Response>((resolve) => {
      const respond = (): void => {
        resolve(new Response(JSON.stringify({ live: { id: 'live-1' }, client_secret: 'secret' }), { status: 200 }))
      }
      if (init?.signal?.aborted === true) respond()
      else init?.signal?.addEventListener('abort', respond, { once: true })
    })
  }) as typeof fetch
  mock.timers.enable({ apis: ['setTimeout'] })
  try {
    const session = new CompanionSession(
      normalizeConfig({ deepseekApiKey: 'sk-test', viduApiKey: 'vda-test' }),
      'session-1',
      () => {},
    )
    const connecting = session.connect('vidu')
    mock.timers.tick(20_000)
    await connecting
    assert.equal(session.state().phase, 'idle')
    assert.equal(session.state().error, null)
    assert.equal(session.state().mode, null)
  } finally {
    mock.timers.reset()
    globalThis.fetch = originalFetch
  }
})
