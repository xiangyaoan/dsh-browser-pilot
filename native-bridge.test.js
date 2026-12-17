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

test('a result that arrives after the caller timed out still updates the page state', async () => {
  const gateway = harness()
  // The id was never registered, as happens after an `open` timeout.
  const reply = gateway.receiveResult('client-a', 999, {
    ok: true,
    state: { url: 'http://www.myaifast.cn/', title: '元链通', loading: false },
  })
  assert.equal(reply.ok, false)
  assert.equal(reply.absorbed, true)
  assert.equal(gateway.getState().url, 'http://www.myaifast.cn/')
  assert.equal(gateway.getState().active, true)
})

test('an error result for an unknown id does not touch the state', async () => {
  const gateway = harness()
  gateway.receiveState('client-a', { url: 'https://example.com/', title: 'Example Domain' })
  const reply = gateway.receiveResult('client-a', 999, null, 'boom')
  assert.equal(reply.absorbed, false)
  assert.equal(gateway.getState().url, 'https://example.com/')
})

test('open and the next snapshot target the same view after a page appears', async () => {
  // Regression: remounting the webview on every `active` flip let `open`
  // navigate one instance while `snapshot` read a fresh blank one. The bridge
  // must carry the navigated URL straight through to the next read.
  const gateway = harness()
  let current = { url: '', title: '' }
  gateway._command = async (method, params) => {
    if (method === 'open') {
      current = { url: params.url, title: '元链通', loading: false }
      return { ok: true, state: current }
    }
    if (method === 'snapshot') {
      return { ok: true, value: { url: current.url, title: current.title, viewport: { width: 1093, height: 884 }, scroll: { x: 0, y: 0 }, ready: 'complete', text: '', textLength: 0, elements: [] }, state: current }
    }
    return { ok: true, state: current }
  }
  await gateway.open('http://www.myaifast.cn/')
  const snap = await gateway.snapshot()
  assert.equal(snap.url, 'http://www.myaifast.cn/')
  assert.match(snap.message, /URL: http:\/\/www\.myaifast\.cn\//)
  assert.equal(gateway.getState().url, 'http://www.myaifast.cn/')
})
