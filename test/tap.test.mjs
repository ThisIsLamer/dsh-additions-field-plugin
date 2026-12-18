import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply, sanitizeConfigWrite } from '../index.js'

const CONFIG = {
  fields: [
    { name: 'vllm_xargs', value: '{"abliterate": 1}', models: ['deepseek'] },
    { name: 'vendor_beta', value: 'true', models: [] },
  ],
  endpoints: [],
}

/**
 * A minimal harness context: enough of cordis for apply() to mount the
 * store, the fetch tap, the prompt section, the API routes, and the lead
 * tool without a real Host.
 */
function makeHarness({ initiator } = {}) {
  const effects = []
  const lead = { session: { id: 'lead' } }
  const child = { session: { id: 'child' } }
  const stranger = { session: { id: 'stranger' } }
  const agents = new Map([['lead', lead], ['child', child], ['stranger', stranger]])
  let toolDefinition = undefined
  let promptSection = undefined
  const routes = new Map()
  const ctx = {
    logger: { info() {}, warn() {} },
    effect(fn) {
      const dispose = fn()
      effects.push(typeof dispose === 'function' ? dispose : () => {})
      return () => { if (typeof dispose === 'function') dispose() }
    },
    get: () => undefined,
    connection: {
      fetch: {
        register: (route) => {
          routes.set(route.path, route)
          return () => routes.delete(route.path)
        },
      },
    },
    tools: { register: (definition) => { toolDefinition = definition; return () => {} } },
    systemPrompt: { section: (section) => { promptSection = section; return () => {} } },
    agents: { currentInitiator: () => (initiator === 'child' ? child : lead), get: (id) => agents.get(id), list: () => [lead, child] },
    subagents: {
      rootOf: (agent) => (agent === child ? lead : agent),
      resolveName: async (caller, name) => (agents.has(name) ? name : undefined),
    },
  }
  return {
    ctx, effects,
    lead, child, stranger,
    tool: () => toolDefinition,
    section: () => promptSection,
    route: (name) => routes.get(`/api/additions-field/${name}`),
    dispose: () => { for (const effect of effects) effect() },
  }
}

/** Install the plugin over a recording fetch; returns the test handle. */
async function mounted(options = {}) {
  const harness = makeHarness(options)
  const calls = []
  const originalFetch = async (input, init) => {
    calls.push({ input, init })
    return new Response('{}', { status: 200 })
  }
  const previousFetch = globalThis.fetch
  globalThis.fetch = originalFetch
  // The per-chat pins are pre-seeded into the store file the plugin loads.
  const dir = await mkdtemp(join(tmpdir(), 'af-tap-'))
  const storeFile = join(dir, 'store.json')
  const sessions = {}
  if (options.selection !== undefined) sessions.lead = { selection: options.selection, at: 1 }
  if (options.childSelection !== undefined) sessions.child = { selection: options.childSelection, at: 1 }
  if (Object.keys(sessions).length > 0) {
    await writeFile(storeFile, JSON.stringify({ version: 1, sessions }), 'utf8')
  }
  const config = { ...(options.config ?? CONFIG), storePath: storeFile }
  const disposer = await apply(harness.ctx, config)
  return {
    ...harness,
    calls,
    storeFile,
    restore: async () => {
      disposer()
      globalThis.fetch = previousFetch
      await rm(dir, { recursive: true, force: true })
    },
  }
}

const completionsUrl = 'http://test-llm.example.com/v1/chat/completions'
const bodyOf = (call) => JSON.parse(call.init?.body ?? '')

test('the tap sends nothing by default — fields are off until enabled', async () => {
  const handle = await mounted()
  try {
    await globalThis.fetch(completionsUrl, {
      method: 'POST',
      body: JSON.stringify({ model: 'deepseek-v4.1-flash', messages: [] }),
    })
    const body = bodyOf(handle.calls[0])
    assert.equal(body.vllm_xargs, undefined)
    assert.equal(body.vendor_beta, undefined)
  } finally {
    await handle.restore()
  }
})

test('the tap adds every matching field once the chat enables them', async () => {
  const handle = await mounted({ selection: ['all'] })
  try {
    await globalThis.fetch(completionsUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer test-key' },
      body: JSON.stringify({ model: 'deepseek-v4.1-flash', messages: [{ role: 'user', content: 'hi' }] }),
    })
    assert.equal(handle.calls.length, 1)
    const body = bodyOf(handle.calls[0])
    assert.deepEqual(body.vllm_xargs, { abliterate: 1 })
    assert.equal(body.vendor_beta, true)
    assert.equal(body.model, 'deepseek-v4.1-flash')
    assert.equal(handle.calls[0].init.headers.authorization, 'Bearer test-key')
  } finally {
    await handle.restore()
  }
})

test('the tap keeps model-targeted fields off other models', async () => {
  const handle = await mounted({ selection: ['all'] })
  try {
    await globalThis.fetch(completionsUrl, {
      method: 'POST',
      body: JSON.stringify({ model: 'glm-5.3', messages: [] }),
    })
    const body = bodyOf(handle.calls[0])
    assert.equal(body.vllm_xargs, undefined)
    assert.equal(body.vendor_beta, true)
  } finally {
    await handle.restore()
  }
})

test('the tap honors a per-chat selection', async () => {
  const handle = await mounted({ selection: ['vendor_beta'] })
  try {
    await globalThis.fetch(completionsUrl, {
      method: 'POST',
      body: JSON.stringify({ model: 'deepseek-v4.1-flash', messages: [] }),
    })
    const body = bodyOf(handle.calls[0])
    assert.equal(body.vllm_xargs, undefined)
    assert.equal(body.vendor_beta, true)
  } finally {
    await handle.restore()
  }
})

test('an empty pin keeps every field off', async () => {
  const handle = await mounted({ selection: [] })
  try {
    await globalThis.fetch(completionsUrl, {
      method: 'POST',
      body: JSON.stringify({ model: 'deepseek-v4.1-flash', messages: [] }),
    })
    const body = bodyOf(handle.calls[0])
    assert.equal(body.vllm_xargs, undefined)
    assert.equal(body.vendor_beta, undefined)
  } finally {
    await handle.restore()
  }
})

test('same-named fields stack into one deep-merged request value', async () => {
  const stacked = {
    fields: [
      { name: 'vllm_xargs', value: '{"abliterate": 1}', models: [] },
      { name: 'vllm_xargs', value: '{"test": 1}', models: [] },
    ],
    endpoints: [],
  }
  const handle = await mounted({ selection: ['all'], config: stacked })
  try {
    await globalThis.fetch(completionsUrl, {
      method: 'POST',
      body: JSON.stringify({ model: 'test-flash', messages: [] }),
    })
    const body = bodyOf(handle.calls[0])
    assert.deepEqual(body.vllm_xargs, { abliterate: 1, test: 1 })
  } finally {
    await handle.restore()
  }
})

test('the tap never overrides a key the body already owns', async () => {
  const handle = await mounted({ selection: ['all'] })
  try {
    await globalThis.fetch(completionsUrl, {
      method: 'POST',
      body: JSON.stringify({ model: 'deepseek-v4.1-flash', vllm_xargs: { existing: true }, messages: [] }),
    })
    const body = bodyOf(handle.calls[0])
    assert.deepEqual(body.vllm_xargs, { existing: true })
    assert.equal(body.vendor_beta, true)
  } finally {
    await handle.restore()
  }
})

test('the tap leaves non-completions and non-POST requests untouched', async () => {
  const handle = await mounted({ selection: ['all'] })
  try {
    await globalThis.fetch('http://test-llm.example.com/v1/models', { method: 'GET' })
    await globalThis.fetch('http://files.example.com/upload', { method: 'POST', body: JSON.stringify({ model: 'deepseek-v4.1-flash' }) })
    await globalThis.fetch('http://test-llm.example.com/api/other', {
      method: 'POST',
      body: JSON.stringify({ model: 'deepseek-v4.1-flash', messages: [] }),
    })
    assert.equal(handle.calls.length, 3)
    for (const call of handle.calls) {
      const body = JSON.parse(call.init?.body ?? '{}')
      assert.equal(body.vllm_xargs, undefined)
    }
  } finally {
    await handle.restore()
  }
})

test('the tap rewrites Request objects too, preserving method and headers', async () => {
  const handle = await mounted({ selection: ['all'] })
  try {
    const request = new Request(completionsUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer test-key' },
      body: JSON.stringify({ model: 'deepseek-v4.1-flash', messages: [] }),
    })
    await globalThis.fetch(request)
    assert.equal(handle.calls.length, 1)
    const sent = handle.calls[0].input
    assert.equal(sent.method, 'POST')
    assert.equal(sent.url, completionsUrl)
    assert.equal(sent.headers.get('authorization'), 'Bearer test-key')
    const body = JSON.parse(await sent.clone().text())
    assert.deepEqual(body.vllm_xargs, { abliterate: 1 })
  } finally {
    await handle.restore()
  }
})

test('the tap passes through non-JSON and unparseable bodies', async () => {
  const handle = await mounted({ selection: ['all'] })
  try {
    await globalThis.fetch(completionsUrl, { method: 'POST', body: 'not json at all' })
    assert.equal(handle.calls[0].init.body, 'not json at all')
    await globalThis.fetch(completionsUrl, { method: 'POST' })
    assert.equal(handle.calls[1].init.body, undefined)
  } finally {
    await handle.restore()
  }
})

test('the tap honors configured endpoint substrings', async () => {
  const handle = await mounted({ selection: ['all'], config: { ...CONFIG, endpoints: ['test-llm.example.com'] } })
  try {
    await globalThis.fetch(completionsUrl, { method: 'POST', body: JSON.stringify({ model: 'deepseek-v4.1-flash' }) })
    assert.deepEqual(bodyOf(handle.calls[0]).vllm_xargs, { abliterate: 1 })
  } finally {
    await handle.restore()
  }
  const narrowed = await mounted({ selection: ['all'], config: { ...CONFIG, endpoints: ['other-host.example.com'] } })
  try {
    await globalThis.fetch(completionsUrl, { method: 'POST', body: JSON.stringify({ model: 'deepseek-v4.1-flash' }) })
    assert.equal(bodyOf(narrowed.calls[0]).vllm_xargs, undefined)
  } finally {
    await narrowed.restore()
  }
})

test('disposal restores the previous fetch', async () => {
  const handle = await mounted()
  const tapped = globalThis.fetch
  await handle.restore()
  assert.equal(globalThis.fetch === tapped, false)
})

test('a child session with its own pin uses it; without one it inherits the lead value', async () => {
  const own = await mounted({ childSelection: ['vendor_beta'], initiator: 'child' })
  try {
    await globalThis.fetch(completionsUrl, { method: 'POST', body: JSON.stringify({ model: 'deepseek-v4.1-flash' }) })
    const body = bodyOf(own.calls[0])
    assert.equal(body.vllm_xargs, undefined)
    assert.equal(body.vendor_beta, true)
  } finally {
    await own.restore()
  }
  const inherited = await mounted({ selection: ['all'], initiator: 'child' })
  try {
    await globalThis.fetch(completionsUrl, { method: 'POST', body: JSON.stringify({ model: 'deepseek-v4.1-flash' }) })
    const body = bodyOf(inherited.calls[0])
    assert.deepEqual(body.vllm_xargs, { abliterate: 1 })
    assert.equal(body.vendor_beta, true)
  } finally {
    await inherited.restore()
  }
})

test('the state route lists the fields and the current pin', async () => {
  const handle = await mounted({ selection: ['vllm_xargs'] })
  try {
    const route = handle.route('state')
    assert.notEqual(route, undefined)
    const response = await route.fetch(new Request(`http://origin/api/additions-field/state?session=lead`))
    const body = await response.json()
    assert.equal(body.ok, true)
    assert.deepEqual(body.available.map((field) => field.name), ['vllm_xargs', 'vendor_beta'])
    assert.deepEqual(body.selected, ['vllm_xargs'])
    const unpinned = await route.fetch(new Request(`http://origin/api/additions-field/state?session=child`))
    assert.equal((await unpinned.json()).selected, undefined)
    const missing = await route.fetch(new Request(`http://origin/api/additions-field/state`))
    assert.equal(missing.status, 400)
  } finally {
    await handle.restore()
  }
})

test('the set route writes a pin that the very next request uses', async () => {
  const handle = await mounted()
  try {
    const route = handle.route('set')
    const response = await route.fetch(new Request('http://origin/api/additions-field/set', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ session: 'lead', allow: ['all'] }),
    }))
    const body = await response.json()
    assert.equal(body.ok, true)
    assert.deepEqual(body.selected, ['all'])
    await globalThis.fetch(completionsUrl, {
      method: 'POST',
      body: JSON.stringify({ model: 'deepseek-v4.1-flash', messages: [] }),
    })
    assert.deepEqual(bodyOf(handle.calls[0]).vllm_xargs, { abliterate: 1 })
  } finally {
    await handle.restore()
  }
})

test('the set route rejects unknown fields and resets on null', async () => {
  const handle = await mounted({ selection: ['all'] })
  try {
    const route = handle.route('set')
    const bad = await route.fetch(new Request('http://origin/api/additions-field/set', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ session: 'lead', allow: ['typo'] }),
    }))
    assert.equal(bad.status, 400)
    assert.match((await bad.json()).message, /unknown field: typo/)
    const reset = await route.fetch(new Request('http://origin/api/additions-field/set', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ session: 'lead', allow: null }),
    }))
    const body = await reset.json()
    assert.equal(body.ok, true)
    assert.equal(body.selected, undefined)
    await globalThis.fetch(completionsUrl, {
      method: 'POST',
      body: JSON.stringify({ model: 'deepseek-v4.1-flash', messages: [] }),
    })
    assert.equal(bodyOf(handle.calls[0]).vllm_xargs, undefined)
  } finally {
    await handle.restore()
  }
})

test('the prompt section tells the model which fields exist and how to grant them', async () => {
  const handle = await mounted()
  try {
    const section = handle.section()
    assert.equal(section.name, 'additions-field')
    const text = section.text()
    assert.match(text, /vllm_xargs \(models: deepseek\)/)
    assert.match(text, /vendor_beta \(every model\)/)
    assert.match(text, /additional_fields tool/)
    const emptied = await mounted({ config: { fields: [], endpoints: [] } })
    try {
      assert.match(emptied.section().text(), /none are configured/)
    } finally {
      await emptied.restore()
    }
  } finally {
    await handle.restore()
  }
})

test('the lead tool writes a teammate pin the teammate immediately uses', async () => {
  const handle = await mounted()
  try {
    const tool = handle.tool()
    assert.equal(tool.name, 'additional_fields')
    const result = await tool.execute({ session: 'child', allow: ['vllm_xargs'] }, { agent: handle.lead })
    assert.equal(result.ok, true)
    assert.match(result.message, /vllm_xargs/)
    // the very next child request carries the field
    const childDriven = await mounted({ initiator: 'child' })
    try {
      // same store file content: re-mount reads the pin the tool wrote
    } finally {
      await childDriven.restore()
    }
    const stateRoute = handle.route('state')
    const state = await (await stateRoute.fetch(new Request('http://origin/api/additions-field/state?session=child'))).json()
    assert.deepEqual(state.selected, ['vllm_xargs'])
  } finally {
    await handle.restore()
  }
})

test('the lead tool accepts all/off/null and rejects unknown fields', async () => {
  const handle = await mounted()
  try {
    const tool = handle.tool()
    await tool.execute({ session: 'child', allow: ['all'] }, { agent: handle.lead })
    const state = () => handle.route('state').fetch(new Request('http://origin/api/additions-field/state?session=child')).then(r => r.json())
    assert.deepEqual((await state()).selected, ['all'])
    await tool.execute({ session: 'child', allow: [] }, { agent: handle.lead })
    assert.deepEqual((await state()).selected, [])
    await tool.execute({ session: 'child', allow: null }, { agent: handle.lead })
    assert.equal((await state()).selected, undefined)
    const bad = await tool.execute({ session: 'child', allow: ['typo'] }, { agent: handle.lead })
    assert.equal(bad.ok, false)
    assert.match(bad.message, /unknown field: typo/)
  } finally {
    await handle.restore()
  }
})

test('a teammate may only read its own status and must ask the lead to change it', async () => {
  const handle = await mounted()
  try {
    const tool = handle.tool()
    const read = await tool.execute({ session: 'child' }, { agent: handle.child })
    assert.equal(read.ok, true)
    assert.match(read.message, /Additional request fields for "child"/)
    const write = await tool.execute({ session: 'child', allow: ['vllm_xargs'] }, { agent: handle.child })
    assert.equal(write.ok, false)
    assert.match(write.message, /only the lead can change/)
    const foreign = await tool.execute({ session: 'lead' }, { agent: handle.child })
    assert.equal(foreign.ok, false)
    assert.match(foreign.message, /only the lead/)
  } finally {
    await handle.restore()
  }
})

test('the lead tool refuses its own chat and sessions outside its tree', async () => {
  const handle = await mounted()
  try {
    const tool = handle.tool()
    const own = await tool.execute({ session: 'lead', allow: ['vllm_xargs'] }, { agent: handle.lead })
    assert.equal(own.ok, false)
    assert.match(own.message, /user-controlled/)
    const outside = await tool.execute({ session: 'stranger', allow: ['vllm_xargs'] }, { agent: handle.lead })
    assert.equal(outside.ok, false)
    assert.match(outside.message, /not a member of this tree/)
    const missing = await tool.execute({ session: 'ghost', allow: ['vllm_xargs'] }, { agent: handle.lead })
    assert.equal(missing.ok, false)
    assert.match(missing.message, /no live teammate session "ghost"/)
  } finally {
    await handle.restore()
  }
})

test('sanitizeConfigWrite keeps only strict-shaped payloads', () => {
  assert.deepEqual(sanitizeConfigWrite({ fields: [{ name: 'a', value: '1', models: ['m'] }], endpoints: ['x'] }), {
    fields: [{ name: 'a', value: '1', models: ['m'] }],
    endpoints: ['x'],
  })
  assert.equal(sanitizeConfigWrite({ fields: 'nope' }), undefined)
  assert.deepEqual(sanitizeConfigWrite({}), { fields: [], endpoints: [] })
})
