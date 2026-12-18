import { test } from 'node:test'
import assert from 'node:assert/strict'
import { apply, sanitizeConfigWrite } from '../index.js'

/**
 * A minimal harness context: enough of cordis for apply() to mount the
 * projection, the fetch tap, the prompt section, and the commands fiber
 * (command + lead tool) without a real Host.
 */
function makeHarness({ selection, childSelection, initiator } = {}) {
  const effects = []
  const lead = { session: { id: 'lead' } }
  const child = { session: { id: 'child' } }
  const stranger = { session: { id: 'stranger' } }
  const agents = new Map([['lead', lead], ['child', child], ['stranger', stranger]])
  let commandDefinition = undefined
  let toolDefinition = undefined
  let promptSection = undefined
  const commandExecutions = []
  const ctx = {
    logger: { info() {}, warn() {} },
    effect(fn) { effects.push(fn); return () => {} },
    inject(names, callback) {
      if (names.includes('commands')) {
        callback({
          commands: {
            register: (definition) => { commandDefinition = definition; return () => {} },
            execute: async (agent, line) => {
              commandExecutions.push({ agent, line })
              return { result: { kind: 'success', text: `ran: ${line}` } }
            },
          },
          tools: { register: (definition) => { toolDefinition = definition; return () => {} } },
        })
      }
      return () => {}
    },
    get: () => undefined,
    sessionProjections: {
      register: async () => ({
        stateOf: (session) => {
          const pin = session?.id === 'child' ? childSelection : selection
          return pin === undefined ? undefined : { selection: pin }
        },
      }),
    },
    agents: { currentInitiator: () => (initiator === 'child' ? child : lead), get: (id) => agents.get(id), list: () => [lead, child] },
    subagents: {
      rootOf: (agent) => (agent === child ? lead : agent),
      resolveName: async (caller, name) => (agents.has(name) ? name : undefined),
    },
    systemPrompt: { section: (section) => { promptSection = section; return () => {} } },
  }
  return {
    ctx, effects,
    lead, child, stranger,
    command: () => commandDefinition,
    tool: () => toolDefinition,
    section: () => promptSection,
    commandExecutions,
    dispose: () => { for (const effect of effects) effect() },
  }
}

const CONFIG = {
  fields: [
    { name: 'vllm_xargs', value: '{"abliterate": 1}', models: ['deepseek'] },
    { name: 'vendor_beta', value: 'true', models: [] },
  ],
  endpoints: [],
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
  const disposer = await apply(harness.ctx, options.config ?? CONFIG)
  return {
    ...harness,
    calls,
    restore: () => {
      disposer()
      globalThis.fetch = previousFetch
    },
  }
}

const completionsUrl = 'http://test-llm.example.com/v1/chat/completions'
const bodyOf = (call) => JSON.parse(call.init?.body ?? '')

test('the tap sends nothing by default — fields are off until pinned on', async () => {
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
    handle.restore()
  }
})

test('the tap adds every matching field once the chat pins all', async () => {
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
    // the original headers survive untouched
    assert.equal(handle.calls[0].init.headers.authorization, 'Bearer test-key')
  } finally {
    handle.restore()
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
    handle.restore()
  }
})

test('the tap honors a pinned per-chat selection', async () => {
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
    handle.restore()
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
    handle.restore()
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
    handle.restore()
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
    handle.restore()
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
    handle.restore()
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
    handle.restore()
  }
})

test('the tap passes through non-JSON and unparseable bodies', async () => {
  const handle = await mounted()
  try {
    await globalThis.fetch(completionsUrl, { method: 'POST', body: 'not json at all' })
    assert.equal(handle.calls[0].init.body, 'not json at all')
    await globalThis.fetch(completionsUrl, { method: 'POST' })
    assert.equal(handle.calls[1].init.body, undefined)
  } finally {
    handle.restore()
  }
})

test('the tap honors configured endpoint substrings', async () => {
  const handle = await mounted({ selection: ['all'], config: { ...CONFIG, endpoints: ['test-llm.example.com'] } })
  try {
    await globalThis.fetch(completionsUrl, { method: 'POST', body: JSON.stringify({ model: 'deepseek-v4.1-flash' }) })
    assert.deepEqual(bodyOf(handle.calls[0]).vllm_xargs, { abliterate: 1 })
  } finally {
    handle.restore()
  }
  const narrowed = await mounted({ selection: ['all'], config: { ...CONFIG, endpoints: ['other-host.example.com'] } })
  try {
    await globalThis.fetch(completionsUrl, { method: 'POST', body: JSON.stringify({ model: 'deepseek-v4.1-flash' }) })
    assert.equal(bodyOf(narrowed.calls[0]).vllm_xargs, undefined)
  } finally {
    narrowed.restore()
  }
})

test('disposal restores the previous fetch', async () => {
  const handle = await mounted()
  const tapped = globalThis.fetch
  handle.restore()
  assert.equal(globalThis.fetch === tapped, false)
})

test('the /fields command reports status and rejects unknown names', async () => {
  const handle = await mounted()
  try {
    const command = handle.command()
    assert.equal(command.name, 'fields')
    const status = await command.handler({ agent: { session: { id: 's1' } }, rawInput: '' })
    assert.equal(status.kind, 'success')
    assert.match(status.text, /deepseek|all/i)
    const bad = await command.handler({ agent: { session: { id: 's1' } }, rawInput: 'typo_name' })
    assert.equal(bad.kind, 'error')
    assert.match(bad.text, /typo_name/)
    const invalid = await command.handler({ agent: { session: { id: 's1' } }, rawInput: 'not a name' })
    assert.equal(invalid.kind, 'error')
    const set = await command.handler({ agent: { session: { id: 's1' } }, rawInput: 'vllm_xargs' })
    assert.equal(set.kind, 'success')
  } finally {
    handle.restore()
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

test('the prompt section tells the model which fields exist and how to grant them', async () => {
  const handle = await mounted()
  try {
    const section = handle.section()
    assert.equal(section.name, 'additions-field')
    const text = section.text()
    assert.match(text, /vllm_xargs \(models: deepseek\)/)
    assert.match(text, /vendor_beta \(every model\)/)
    assert.match(text, /additional_fields tool/)
    // the text follows configuration live
    const emptied = await mounted({ config: { fields: [], endpoints: [] } })
    try {
      assert.match(emptied.section().text(), /none are configured/)
    } finally {
      emptied.restore()
    }
  } finally {
    handle.restore()
  }
})

test('the lead tool writes a field pin into the teammate session', async () => {
  const handle = await mounted()
  try {
    const tool = handle.tool()
    assert.equal(tool.name, 'additional_fields')
    const result = await tool.execute({ session: 'child', allow: ['vllm_xargs'] }, { agent: handle.lead })
    assert.equal(result.ok, true)
    assert.equal(handle.commandExecutions.length, 1)
    assert.equal(handle.commandExecutions[0].agent, handle.child)
    assert.equal(handle.commandExecutions[0].line, '/fields vllm_xargs')
  } finally {
    handle.restore()
  }
})

test('the lead tool maps ["all"] to /fields on and [] to /fields off', async () => {
  const handle = await mounted()
  try {
    const tool = handle.tool()
    await tool.execute({ session: 'child', allow: ['all'] }, { agent: handle.lead })
    await tool.execute({ session: 'child', allow: [] }, { agent: handle.lead })
    assert.deepEqual(handle.commandExecutions.map((call) => call.line), ['/fields on', '/fields off'])
  } finally {
    handle.restore()
  }
})

test('the lead tool rejects unknown fields and lists the known ones', async () => {
  const handle = await mounted()
  try {
    const tool = handle.tool()
    const result = await tool.execute({ session: 'child', allow: ['typo'] }, { agent: handle.lead })
    assert.equal(result.ok, false)
    assert.match(result.message, /unknown field: typo/)
    assert.match(result.message, /known: all, vendor_beta, vllm_xargs/)
    assert.equal(handle.commandExecutions.length, 0)
  } finally {
    handle.restore()
  }
})

test('the lead tool reads a teammate status without recording anything', async () => {
  const handle = await mounted({ childSelection: ['vendor_beta'] })
  try {
    const tool = handle.tool()
    const result = await tool.execute({ session: 'child' }, { agent: handle.lead })
    assert.equal(result.ok, true)
    assert.match(result.message, /vendor_beta \(every model\): on/)
    assert.match(result.message, /vllm_xargs \(models: deepseek\): off/)
    assert.equal(handle.commandExecutions.length, 0)
  } finally {
    handle.restore()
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
    assert.equal(handle.commandExecutions.length, 0)
  } finally {
    handle.restore()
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
    assert.equal(handle.commandExecutions.length, 0)
  } finally {
    handle.restore()
  }
})

test('a teammate with its own pin stops inheriting the lead value', async () => {
    const handle = await mounted({ childSelection: ['all'], initiator: 'child' })
  try {
    await globalThis.fetch(completionsUrl, {
      method: 'POST',
      body: JSON.stringify({ model: 'deepseek-v4.1-flash', messages: [] }),
    })
    const body = bodyOf(handle.calls[0])
    assert.deepEqual(body.vllm_xargs, { abliterate: 1 })
    assert.equal(body.vendor_beta, true)
  } finally {
    handle.restore()
  }
})
