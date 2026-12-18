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
 * - PER-CHAT selection lives in the session log: `/fields on|off|a,b` (the
 *   model-menu item in the composer sends the same command), folded by a
 *   projection. No pin means every field is on — the "always pass it"
 *   default. A subagent without its own pin inherits its root chat's pin.
 *
 * The tap wraps globalThis.fetch on this Host process only; disposal
 * restores the previous function. Nothing is logged per request: only
 * actual problems (a skipped collision, an unparseable body) warn.
 */

import Schemastery from '@deepseek-ai/schemastery'
import { z } from 'zod'
import { normalizeEndpoints, normalizeFields, isCompletionsUrl, mergeFieldsIntoBody } from './fields.js'
import { COMMAND_NAME, PROJECTION_KEY, ALL_TOKEN, parseCommandInput, resolveSelection, createAdditionsFieldProjection } from './projection.js'

/** Services this plugin requires; without them it stays inactive. */
export const inject = ['sessionProjections', 'agents', 'subagents', 'systemPrompt']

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

/** Localized command result text by primary language subtag; English fallback. */
const COMMAND_TEXT = {
  en: {
    status: (state) => `Additional fields: ${state} (off by default). Use "fields on" (all), "fields off", or "fields name1,name2".`,
    changed: (state) => `Additional fields ${state} for this chat.`,
    all: 'all on', none: 'off',
    unknownFields: (names) => `unknown field: ${names.join(', ')}`,
    unknownArgument: (argument) => `unknown argument "${argument}": use on, off, or a comma-separated field list`,
    noFields: 'no additional fields are configured yet — add them in Settings → Additional fields',
  },
  ru: {
    status: (state) => `Дополнительные поля: ${state} (по умолчанию выключены). Используйте "fields on" (все), "fields off" или "fields имя1,имя2".`,
    changed: (state) => `Дополнительные поля ${state} для этого чата.`,
    all: 'все включены', none: 'выключены',
    unknownFields: (names) => `неизвестное поле: ${names.join(', ')}`,
    unknownArgument: (argument) => `неизвестный аргумент "${argument}": используйте on, off или список полей через запятую`,
    noFields: 'дополнительные поля ещё не настроены — добавьте их в Настройки → Additional fields',
  },
}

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

  /** Ready projection handle; undefined until registration settles. */
  let projectionHandle = undefined
  const stateOf = (session) => {
    if (projectionHandle === undefined || session === undefined) return undefined
    try {
      return projectionHandle.stateOf(session)
    } catch {
      return undefined
    }
  }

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
   * capability and the exact names it may pass. The text is re-evaluated on
   * every assembly, so Settings-page edits reach the next prompt without a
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
        'Fields are OFF by default. When a subagent needs them, call the additional_fields tool with the teammate name and allow: ["all"] or a list of these names; [] disables. Each teammate keeps its own durable choice; the lead chat\'s own fields are user-controlled (the "Additional fields" rows in the model menu).',
      ].join('\n')
    },
  })

  const unregisterProjection = await ctx.sessionProjections.register(createAdditionsFieldProjection({
    // Distinct field names with unioned model patterns: several entries may
    // share a name (their values stack), and the menu toggles the name.
    fields: distinctFields,
  }))
  projectionHandle = unregisterProjection
  ctx.effect(() => () => {
    projectionHandle = undefined
  }, 'additions-field: projection handle')

  /**
   * The raw per-chat pin: the initiator's own pin, else its root chat's pin,
   * else undefined (fields are OFF by default). Requests without an agent
   * context (background calls) also start unpinned.
   * @returns {string[] | undefined} pinned field names, or undefined.
   */
  const selectionOfCurrentChat = () => {
    let agent
    try {
      agent = ctx.agents?.currentInitiator?.()
    } catch {
      agent = undefined
    }
    if (agent === undefined || agent === null) return undefined
    const own = stateOf(agent.session)?.selection
    if (own !== undefined) return own
    try {
      const subagents = typeof ctx.get === 'function' ? ctx.get('subagents') : undefined
      const root = typeof subagents?.rootOf === 'function' ? subagents.rootOf(agent) : agent
      if (root !== undefined && root !== null && root !== agent) {
        return stateOf(root.session)?.selection
      }
    } catch { /* a foreign scope keeps the default */ }
    return undefined
  }

  /**
   * The effective set of enabled field names for the chat that drives the
   * current async chain, resolved from the pin against the live field names
   * (the `all` token enables every configured field, including future ones).
   * No pin means the all-off default.
   * @returns {Set<string>} enabled field names.
   */
  const enabledNames = () => resolveSelection(
    selectionOfCurrentChat(),
    fieldsState().fields.map((field) => field.name),
  )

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

  /** Localized command text, following the harness UI locale preference. */
  const commandTextOf = () => {
    try {
      const settings = typeof ctx.get === 'function' ? ctx.get('settings') : undefined
      const preference = typeof settings?.describe === 'function'
        ? settings.describe().find((row) => row?.ns === 'locale')?.value?.preference
        : undefined
      const primary = typeof preference === 'string' ? preference.split('-')[0]?.toLowerCase() : undefined
      if (primary !== undefined && Object.prototype.hasOwnProperty.call(COMMAND_TEXT, primary)) {
        return COMMAND_TEXT[primary]
      }
    } catch {
      // A missing settings service or an unreadable preference keeps English.
    }
    return COMMAND_TEXT.en
  }

  const commandsFiber = ctx.inject(['commands'], (commandCtx) => {
    const unregisterCommand = commandCtx.commands.register({
      definitionId: 'dsh-additions-field',
      name: COMMAND_NAME,
      description: 'Control the additional request-body fields for this chat: on (all, the default), off, or a comma-separated field list; empty for status',
      input: { hint: '<on|off|field,field,...>' },
      handler: async ({ agent, rawInput }) => {
        const text = commandTextOf()
        const known = new Set(fieldsState().fields.map((field) => field.name))
        const effectiveLine = () => {
          if (known.size === 0) return text.noFields
          const on = [...resolveSelection(stateOf(agent.session)?.selection, known)]
          if (on.length === 0) return text.none
          if (on.length === known.size) return text.all
          return on.sort().join(', ')
        }
        const parsed = parseCommandInput(rawInput)
        if (parsed.kind === 'status') return { kind: 'success', text: text.status(effectiveLine()) }
        if (parsed.kind === 'invalid') return { kind: 'error', text: text.unknownArgument(parsed.argument) }
        if (parsed.kind === 'set') {
          const unknown = parsed.names.filter((name) => name !== ALL_TOKEN && !known.has(name))
          if (unknown.length > 0) return { kind: 'error', text: text.unknownFields(unknown) }
        }
        return { kind: 'success', text: text.changed(effectiveLine()) }
      },
    })

    // Lead tool: the model grants additional request fields to a subagent.
    // Writes reuse the stock `/fields` command against the TARGET agent, so
    // the durable pin, the projection fold, and the localized result text
    // all reuse the host implementation; reads are pure getters that record
    // nothing in the target's log. Only the lead may write; a teammate may
    // read its own status. The lead's OWN chat stays user-controlled (the
    // model menu or /fields), mirroring the MCP availability tool.
    const unregisterTool = commandCtx.tools.register({
      name: 'additional_fields',
      description: 'Read or set the additional LLM request-body fields for teammate (subagent) sessions. Only the lead (root) session may set values or read other sessions; a teammate may call this only for itself, without "allow", to read its own status — and must ask the lead to change it. "allow" is the replacement list of configured field names, or ["all"] for every configured field, or [] to disable. Fields are off by default; each teammate keeps its own durable choice that overrides the inherited lead value, and a set choice survives restarts and session resume.',
      parameters: {
        type: 'object',
        properties: {
          session: { type: 'string', description: 'Teammate name or session id (a teammate must pass its own; the lead may pass any member of its tree except itself).' },
          allow: { type: 'array', items: { type: 'string' }, maxItems: 33, description: 'Replacement list of configured field names, or ["all"] for every field ([] disables). Omit to read the current status. Lead only.' },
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
        const allow = args?.allow
        const allowValid = allow === undefined
          || (Array.isArray(allow) && allow.length <= 33 && allow.every((token) => typeof token === 'string' && token.trim() !== ''))
        if (session === '' || !allowValid) {
          return { ok: false, message: 'invalid arguments: "session" must be a non-empty teammate name or session id, and "allow", when present, must be an array of up to 33 non-empty field names (or the literal "all")' }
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
          const on = resolveSelection(stateOf(agent.session)?.selection, fields.map((field) => field.name))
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
          if (allow !== undefined) {
            return { ok: false, message: 'only the lead can change additional fields.\nTo change them for this session, ask the lead.' }
          }
          return { ok: true, message: listingOf(caller, session) }
        }
        if (target === caller) {
          return { ok: false, message: 'additional fields are user-controlled for this chat. If you need to change them, ask the user (the "Additional fields" rows in the model menu or the "/fields" command); this tool only manages teammates.' }
        }
        if (allow === undefined) {
          return { ok: true, message: listingOf(target, session) }
        }
        const tokens = [...new Set(allow.map((token) => token.trim()))].sort()
        const known = new Set(fieldsState().fields.map((field) => field.name))
        known.add(ALL_TOKEN)
        const unknown = tokens.filter((token) => !known.has(token))
        if (unknown.length > 0) {
          return { ok: false, message: `unknown field: ${unknown.join(', ')}; known: ${[...known].sort().join(', ')}` }
        }
        const line = tokens.length === 0
          ? '/fields off'
          : tokens.length === 1 && tokens[0] === ALL_TOKEN ? '/fields on' : `/fields ${tokens.join(',')}`
        const execution = await commandCtx.commands.execute(target, line, [], exec.signal)
        if (execution === undefined || execution === null) {
          return { ok: false, message: 'the /fields command did not execute' }
        }
        return execution.result?.kind === 'error'
          ? { ok: false, message: execution.result.text }
          : { ok: true, message: execution.result.text }
      },
    })

    return () => {
      unregisterCommand()
      unregisterTool()
    }
  })

  return () => {
    try { commandsFiber?.() } catch { /* the commands fiber may already be gone */ }
    try { unregisterProjection.dispose?.() } catch { /* the handle may already be released */ }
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
