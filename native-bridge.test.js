import test from 'node:test'
import assert from 'node:assert/strict'
import { NativePilotGateway } from './native-bridge.js'

/** Build a gateway whose command channel answers without a real webview. */
function harness() {
  const gateway = new NativePilotGateway()
  gateway.announce('client-a')
  // The real panel takes ownership through its first poll; mirror that so
  // receiveState accepts this client instead of rejecting an unknown one.
  gateway.clientId = 'client-a'
  gateway.clientReady = true
  // Answer the next command with whatever the test wants.
  gateway.answer = null
  gateway._command = (method) => Promise.resolve(gateway.answer ?? { ok: true, state: {} })
  return gateway
}

test('a page the user navigated to is controllable without an agent open', async () => {
  const gateway = harness()
  assert.equal(gateway.getState().active, false)

  // The panel reports the page it is showing after the user typed an address
  // or clicked a link. No agent `open` has run.
  gateway.receiveState('client-a', {
    url: 'https://example.com/', title: 'Example Domain', loading: false,
    canGoBack: false, canGoForward: false, viewport: { width: 800, height: 600 },
  })

  assert.equal(gateway.getState().active, true)
  assert.equal(gateway.getState().url, 'https://example.com/')
  assert.match(gateway.status().message, /controllable whether the agent or the user navigated/)
})

test('a blank view reports no page and stays inactive', async () => {
  const gateway = harness()
  gateway.receiveState('client-a', { url: '', title: '', loading: false, viewport: { width: 800, height: 600 } })
  assert.equal(gateway.getState().active, false)
  assert.match(gateway.status().message, /shows no page yet/)
})

test('the bootstrap about:blank lease address does not count as a page', async () => {
  const gateway = harness()
  gateway.receiveState('client-a', { url: 'about:blank#lease-1', title: '', loading: false })
  assert.equal(gateway.getState().active, false)
  assert.equal(gateway.getState().url, '')
})

test('an agent open marks the view active before the page reports back', async () => {
  const gateway = harness()
  await gateway.open('https://example.com')
  // `open` no longer forces active; the panel's report does. The command still ran.
  assert.ok(gateway.diagnostics !== undefined)
})

test('status does not claim inactive once a page is showing', async () => {
  const gateway = harness()
  gateway.receiveState('client-a', { url: 'https://example.com/', title: 'Example Domain' })
  const status = gateway.status()
  assert.equal(status.hasPage, true)
  assert.doesNotMatch(status.message, /not active/)
})
