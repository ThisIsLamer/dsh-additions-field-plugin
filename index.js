/**
 * dsh-additions-field Host half.
 *
 * Adds configured extra top-level JSON fields (for example a vLLM
 * `vllm_xargs` object) to outgoing OpenAI-compatible chat/completions
 * request bodies:
 *
 * - FIELDS are managed on the plugin's Settings page (Settings → Additional
 *   fields) or its Plugins row page, stored in this row's Config, and
 *   validated before they ship: a JSON value, an optional list of model-id
 *   substrings the field targets, and a name that does not collide with a
 *   key the request body already owns.
 * - A fetch tap in the Host process rewrites matching requests. Endpoint
 *   matching: any HTTP(S) "chat/completions" (or "completions") URL path
 *   outside the harness's own origin, optionally narrowed by configured URL
 *   substrings. The rewrite is additive: headers, authorization, and the
 *   response path are untouched, and a field whose key already exists in
 *   the body is skipped, never overridden.
 * - PER-CHAT selection lives in a Host-side store (a small JSON file),
 *   COMPLETELY OUTSIDE the session log: the composer's model-menu item
 *   writes it through this plugin's own API routes, so toggling is real
 *   time (the very next request uses the new set), invisible to the
 *   conversation, and free for the model's context — these keys only flip
 *   switches inside the model; they are not dialogue. No entry means the
 *   default: everything off. A pin of `[]` is an explicit off; the literal
 *   `all` enables every configured field, including later ones. A
 *   subagent without its own pin inherits its root chat's pin.
 * - The `additional_fields` tool lets the model grant fields to the
 *   subagents it spawns (lead-only writes), and a system-prompt section
 *   lists the fields so the model knows what it can pass.
 */

import Schemastery from '@deepseek-ai/schemastery'
import { z } from 'zod'
import { join } from 'node:path'
import {
  ALL_TOKEN, normalizeEndpoints, normalizeFields, isCompletionsUrl,
  mergeFieldsIntoBody, resolveSelection,
} from './fields.js'
import { createSessionSelectionStore } from './store.js'

/** Services this plugin requires; without them it stays inactive. */
export const inject = ['agents', 'subagents', 'systemPrompt', 'tools', 'connection']

/** Plugin configuration. Volatile: the Settings page edits reach the running
 * fiber through `loader/volatile-update` without a remount, so the next
 * request uses the new values while the tap stays up. */
export const Config = Schemastery.object({
  fields: Schemastery.array(Schemastery.object({
    name: Schemastery.string().required().description('Top-level JSON key added to the request body.'),
    value: Schemastery.string().required().description('JSON value shipped verbatim under the key.'),
    models: Schemastery.array(Schemastery.string()).default([]).description('Optional model-id substrings this field targets; empty targets every model.'),
  })).default([]).volatile().description('Additional fields injected into matching LLM request bodies.'),
  endpoints: Schemastery.array(Schemastery.string()).default([]).volatile().description('Optional URL substrings narrowing the rewrite; empty matches any completions endpoint outside the harness origin.'),
  storePath: Schemastery.string().default('').description('File the per-chat selections persist in; empty uses <DSH home>/additions-field.json.'),
}).description('Additional request-body fields for LLM calls.')

/**
 * Read one Config value: a volatile field resolves to a ref whose `get()` is
 * the live value, while an ordinary field is the plain value.
 * @param {unknown} value - the resolved Config field.
 * @returns {unknown} the live value.
 */
function liveValue(value) {
  if (value !== null && typeof value === 'object' && typeof value.get === 'function') return value.get()
  return value
}

/** Prefix of this plugin's API routes on the harness origin. */
const ROUTE_PREFIX = '/api/additions-field'

/** One field entry of the config schema, spelled for zod-validated storage. */
const fieldEntrySchema = z.object({
  name: z.string(),
  value: z.string(),
  models: z.array(z.string()).default([]),
}).strict()

/** Storage shape the Settings page writes through the config form. */
const fieldsConfigSchema = z.object({
  fields: z.array(fieldEntrySchema).default([]),
  endpoints: z.array(z.string()).default([]),
}).strict()

/**
 * Normalize a raw config-form write payload: keep only entries the strict
 * schema accepts, so a malformed row never reaches storage.
 * @param {unknown} raw
 * @returns {{ fields: unknown[], endpoints: string[] } | undefined}
 */
export function sanitizeConfigWrite(raw) {
  const parsed = fieldsConfigSchema.safeParse(raw)
  if (!parsed.success) return undefined
  return parsed.data
}

/**
 * Mount the plugin.
 * @param {import('@deepseek-ai/cordis').Context} ctx - plugin context.
 * @param {object} config - live settings.
 * @returns {Promise<() => void>} the plugin unload disposer.
 */
export async function apply(ctx, config = {}) {
  /** Live normalized field set: re-read on every request, so volatile
   * Settings-page edits reach the next request without a remount. */
  const fieldsState = () => normalizeFields(liveValue(config.fields))
  const endpointsState = () => normalizeEndpoints(liveValue(config.endpoints))
  const ownOrigin = () => {
    try {
      const webServer = typeof ctx.get === 'function' ? ctx.get('webServer') : undefined
      return typeof webServer?.getOrigin === 'function' ? webServer.getOrigin() : undefined
    } catch {
      return undefined
    }
  }

  const initial = fieldsState()
  for (const problem of initial.problems) ctx.logger.warn(`additions-field: ${problem}`)
  ctx.logger.info(`additions-field: host half active (${initial.fields.length} field${initial.fields.length === 1 ? '' : 's'}, tap on chat/completions requests)`)

  /** The per-chat selection store: outside the session log by design. */
  const configuredStorePath = String(liveValue(config.storePath) ?? '').trim()
  const store = createSessionSelectionStore({
    file: configuredStorePath !== ''
      ? configuredStorePath
      : join(process.env.DSH_HOME ?? '.', 'additions-field.json'),
  })
  await store.load()

  /** The root agent of one agent's tree, or the agent itself when the
   * subagents service is unavailable or the scope is foreign. */
  const rootOfAgent = (agent) => {
    try {
      return typeof ctx.subagents?.rootOf === 'function' ? ctx.subagents.rootOf(agent) : agent
    } catch {
      return agent
    }
  }

  /** Distinct configured field names with unioned model patterns. */
  const distinctFields = () => {
    const byName = new Map()
    for (const field of fieldsState().fields) {
      const entry = byName.get(field.name)
      if (entry === undefined) byName.set(field.name, { name: field.name, models: [...field.models] })
      else for (const pattern of field.models) if (!entry.models.includes(pattern)) entry.models.push(pattern)
    }
    return [...byName.values()]
  }

  /**
   * A prompt section telling every agent which additional request fields
   * exist and how to grant them to a subagent: the model learns both the
   * capability and the exact names. The text is re-evaluated on every
   * assembly, so Settings-page edits reach the next prompt without a
   * re-registration.
   */
  ctx.systemPrompt.section({
    name: 'additions-field',
    order: 95,
    text: () => {
      const fields = distinctFields()
      if (fields.length === 0) return 'Additional LLM request fields: none are configured.'
      const lines = fields.map((field) =>
        `- ${field.name}${field.models.length > 0 ? ` (models: ${field.models.join(', ')})` : ' (every model)'}`)
      return [
        'Additional LLM request fields the Host can add to outgoing LLM request bodies:',
        ...lines,
        'Fields are OFF by default. When a subagent needs them, call the additional_fields tool with the teammate name and allow: ["all"] or a list of these names; [] disables. Each teammate keeps its own choice; the lead chat\'s own fields are user-controlled (the "Additional fields" rows in the model menu).',
      ].join('\n')
    },
  })

  /**
   * The raw per-chat pin for one session: its own entry, else its root
   * chat's entry, else undefined (the all-off default).
   */
  const pinOf = (session) => {
    const id = session?.id
    if (typeof id !== 'string' || id === '') return undefined
    const own = store.read(id)
    if (own !== undefined) return own
    return undefined
  }
  const pinOfAgent = (agent) => {
    const own = pinOf(agent?.session)
    if (own !== undefined) return own
    try {
      const root = rootOfAgent(agent)
      if (root !== undefined && root !== null && root !== agent) return pinOf(root.session)
    } catch { /* a foreign scope keeps the default */ }
    return undefined
  }

  /**
   * The effective set of enabled field names for the chat that drives the
   * current async chain (the initiator's pin, else its root's, else the
   * all-off default). Requests without an agent context (background calls)
   * also start unpinned.
   * @returns {Set<string>} enabled field names.
   */
  const enabledNames = () => {
    let agent
    try {
      agent = ctx.agents?.currentInitiator?.()
    } catch {
      agent = undefined
    }
    if (agent === undefined || agent === null) return new Set()
    return resolveSelection(pinOfAgent(agent), fieldsState().fields.map((field) => field.name))
  }

  /**
   * Rewrite one fetch argument pair when it carries a matching completions
   * body. Returns the replacement arguments, or undefined to pass through.
   */
  const rewriteFetch = async (input, init) => {
    const isRequest = typeof Request === 'function' && input instanceof Request
    const url = isRequest ? input.url : String(input ?? '')
    const method = isRequest ? input.method : (init?.method ?? 'GET')
    if (String(method).toUpperCase() !== 'POST') return undefined
    if (!isCompletionsUrl(url, endpointsState(), ownOrigin())) return undefined
    const rawBody = isRequest ? await input.clone().text() : init?.body
    if (typeof rawBody !== 'string' || rawBody === '') return undefined
    let body
    try {
      body = JSON.parse(rawBody)
    } catch {
      return undefined
    }
    if (body === null || typeof body !== 'object' || Array.isArray(body)) return undefined
    const model = typeof body.model === 'string' ? body.model : ''
    const { fields } = fieldsState()
    if (fields.length === 0) return undefined
    const { merged, skipped } = mergeFieldsIntoBody({ fields, allowed: enabledNames(), model, body })
    for (const entry of skipped) {
      if (entry.reason === 'key already in the request body') {
        ctx.logger.warn(`additions-field: field "${entry.name}" skipped on ${safeHost(url)}: ${entry.reason}`)
      }
    }
    if (merged === undefined) return undefined
    const text = JSON.stringify(merged)
    if (isRequest) {
      const replacement = new Request(input.url, {
        method: input.method,
        headers: input.headers,
        body: text,
        ...(input.signal === null ? {} : { signal: input.signal }),
      })
      return { input: replacement, init: undefined }
    }
    return { input, init: { ...init, body: text } }
  }

  /** The installed tap; undefined while unwrapped. */
  let tapActive = false
  const originalFetch = globalThis.fetch
  if (typeof originalFetch === 'function') {
    const tappedFetch = async (input, init) => {
      if (tapActive) {
        try {
          const rewritten = await rewriteFetch(input, init)
          if (rewritten !== undefined) return await originalFetch(rewritten.input, rewritten.init)
        } catch (error) {
          ctx.logger.warn(`additions-field: the rewrite failed, the request left unchanged: ${error instanceof Error ? error.message : String(error)}`)
        }
      }
      return originalFetch(input, init)
    }
    try {
      Object.defineProperties(tappedFetch, Object.getOwnPropertyDescriptors(originalFetch))
    } catch { /* static fetch properties are optional */ }
    globalThis.fetch = tappedFetch
    tapActive = true
    ctx.effect(() => () => {
      tapActive = false
      if (globalThis.fetch === tappedFetch) globalThis.fetch = originalFetch
    }, 'additions-field: fetch tap')
  } else {
    ctx.logger.warn('additions-field: globalThis.fetch is missing; no request is rewritten')
  }

  /**
   * Validate one "allow" write (from the API route or the lead tool):
   * `undefined`/`null` clears to the default, an array is the pin.
   * @returns {{ kind: 'clear' } | { kind: 'set', tokens: string[] } | { kind: 'invalid', reason: string }}
   */
  const normalizeAllow = (allow) => {
    if (allow === undefined || allow === null) return { kind: 'clear' }
    if (!Array.isArray(allow) || allow.length > 33 || allow.some((token) => typeof token !== 'string' || token.trim() === '')) {
      return { kind: 'invalid', reason: '"allow" must be an array of up to 33 non-empty field names (or the literal "all"), or null to reset' }
    }
    const tokens = [...new Set(allow.map((token) => token.trim()))].sort()
    const known = new Set(fieldsState().fields.map((field) => field.name))
    known.add(ALL_TOKEN)
    const unknown = tokens.filter((token) => !known.has(token))
    if (unknown.length > 0) {
      return { kind: 'invalid', reason: `unknown field: ${unknown.join(', ')}; known: ${[...known].sort().join(', ')}` }
    }
    return { kind: 'set', tokens }
  }

  /** The state payload one chat's menu reads. */
  const stateOfSession = (sessionId) => ({
    ok: true,
    available: distinctFields(),
    ...(store.read(sessionId) !== undefined ? { selected: store.read(sessionId) } : {}),
  })

  /**
   * Apply one "allow" write to the store and answer with the new pin.
   */
  const applyAllow = async (sessionId, allow) => {
    const normalized = normalizeAllow(allow)
    if (normalized.kind === 'invalid') return { ok: false, error: 'invalid', message: normalized.reason }
    if (normalized.kind === 'clear') {
      await store.write(sessionId, undefined)
      return stateOfSession(sessionId)
    }
    await store.write(sessionId, normalized.tokens)
    return stateOfSession(sessionId)
  }

  // The plugin's API routes on the harness origin: the composer's model-menu
  // item reads and writes the per-chat selection here. Same-origin with the
  // page's own credentials — exactly the trust level of every other harness
  // API route. Nothing here touches any session log.
  const readJsonBody = async (request) => {
    try {
      return await request.json()
    } catch {
      return undefined
    }
  }
  const routes = [
    ['state', 'GET', async (request) => {
      const session = new URL(request.url).searchParams.get('session') ?? ''
      if (session === '') return Response.json({ ok: false, error: 'invalid', message: 'a session id is required' }, { status: 400 })
      return Response.json(stateOfSession(session))
    }],
    ['set', 'POST', async (request) => {
      const body = await readJsonBody(request)
      const session = typeof body?.session === 'string' ? body.session.trim() : ''
      if (session === '') return Response.json({ ok: false, error: 'invalid', message: 'a session id is required' }, { status: 400 })
      const result = await applyAllow(session, body?.allow)
      if (result.ok !== true) return Response.json(result, { status: 400 })
      return Response.json(result)
    }],
  ]
  for (const [endpoint, method, handle] of routes) {
    const path = `${ROUTE_PREFIX}/${endpoint}`
    ctx.effect(() => ctx.connection.fetch.register({
      path,
      methods: [method],
      requestBody: 'buffered',
      fetch: (request) => handle(request),
    }), `additions-field: ${path}`)
  }

  // The model-facing tool: grants fields to teammates. Writes go to the
  // same store the model menu uses — durable across restarts, invisible to
  // every conversation. Only the lead may write; a teammate may read its
  // own status; the lead's OWN chat stays user-controlled (the model menu).
  const unregisterTool = ctx.tools.register({
    name: 'additional_fields',
    description: 'Read or set the additional LLM request-body fields for teammate (subagent) sessions. Only the lead (root) session may set values or read other sessions; a teammate may call this only for itself, without "allow", to read its own status — and must ask the lead to change it. "allow" is the replacement list of configured field names, or ["all"] for every configured field, or [] to disable, or null to reset to the default. Fields are off by default; each teammate keeps its own durable choice that overrides the inherited lead value.',
    parameters: {
      type: 'object',
      properties: {
        session: { type: 'string', description: 'Teammate name or session id (a teammate must pass its own; the lead may pass any member of its tree except itself).' },
        allow: { type: 'array', items: { type: 'string' }, maxItems: 33, description: 'Replacement list of configured field names, or ["all"] for every field ([] disables, null resets). Omit to read the current status. Lead only.' },
      },
      required: ['session'],
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' },
          message: { type: 'string' },
        },
        required: ['ok', 'message'],
        additionalProperties: false,
      },
      render: (args, value) => [{ type: 'text', text: String(value?.message ?? '') }],
    },
    execute: async (args, exec) => {
      const caller = exec.agent
      const callerRoot = rootOfAgent(caller)
      const callerIsLead = callerRoot === caller
      const session = typeof args?.session === 'string' ? args.session.trim() : ''
      if (session === '') {
        return { ok: false, message: 'invalid arguments: "session" must be a non-empty teammate name or session id' }
      }
      let target = ctx.agents.get(session)
      if (target === undefined) {
        try {
          const id = await ctx.subagents.resolveName(caller, session, exec.signal)
          target = id === undefined ? undefined : ctx.agents.get(id)
        } catch {
          target = undefined
        }
      }
      if (target === undefined) {
        return { ok: false, message: `no live teammate session "${session}" in this tree` }
      }
      if (rootOfAgent(target) !== callerRoot) {
        return { ok: false, message: `session "${session}" is not a member of this tree` }
      }
      const listingOf = (agent, label) => {
        const fields = distinctFields()
        const on = resolveSelection(pinOfAgent(agent), fields.map((field) => field.name))
        const lines = fields.map((field) => {
          const targeted = field.models.length > 0 ? ` (models: ${field.models.join(', ')})` : ' (every model)'
          return `- ${field.name}${targeted}: ${on.has(field.name) ? 'on' : 'off'}`
        })
        return `Additional request fields for "${label}":\n${lines.join('\n')}\nSet with allow: ["all"] or a list of names; [] disables.`
      }
      if (!callerIsLead) {
        if (target !== caller) {
          return { ok: false, message: 'only the lead may read or manage other sessions\' additional fields' }
        }
        if (args?.allow !== undefined) {
          return { ok: false, message: 'only the lead can change additional fields.\nTo change them for this session, ask the lead.' }
        }
        return { ok: true, message: listingOf(caller, session) }
      }
      if (target === caller) {
        return { ok: false, message: 'additional fields are user-controlled for this chat. If you need to change them, ask the user (the "Additional fields" rows in the model menu); this tool only manages teammates.' }
      }
      if (args?.allow === undefined) {
        return { ok: true, message: listingOf(target, session) }
      }
      const targetId = target.session?.id
      if (typeof targetId !== 'string' || targetId === '') {
        return { ok: false, message: 'the target session has no usable id' }
      }
      const result = await applyAllow(targetId, args.allow)
      if (result.ok !== true) return { ok: false, message: result.message }
      const on = resolveSelection(result.selected, distinctFields().map((field) => field.name))
      return { ok: true, message: `Additional fields for "${session}": ${on.size === 0 ? 'off' : [...on].sort().join(', ')}.` }
    },
  })

  return () => {
    try { unregisterTool?.() } catch { /* the tool layer may already be gone */ }
  }
}

/** The host of one URL, for logs; never the full URL with its path. */
function safeHost(url) {
  try {
    return new URL(url).host
  } catch {
    return 'the endpoint'
  }
}
