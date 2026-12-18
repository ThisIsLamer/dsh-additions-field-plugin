/**
 * Pure field-set logic for dsh-additions-field: normalization, validation,
 * request matching, and the merge that injects configured fields into an
 * outgoing chat/completions body. No harness imports — everything here is
 * testable with plain node:test.
 *
 * A FIELD is `{ name, value, models }`:
 * - `name`  — the top-level JSON key added to the request body.
 * - `value` — the JSON value shipped verbatim (parsed from stored text).
 * - `models` — optional case-insensitive substrings matched against the
 *   request's `model`; an empty list targets every model.
 *
 * @module dsh-additions-field/fields
 */

/** One field name: a JSON key the request body can carry. */
export const NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_.-]*$/
export const NAME_MAX = 100
export const MODELS_PER_FIELD_MAX = 32
export const MODEL_PATTERN_MAX = 200
export const FIELDS_MAX = 32

/**
 * Top-level keys the OpenAI-compatible body already owns. A configured field
 * colliding with one of these would silently rewrite request semantics, so
 * the merge refuses it (and the Settings page warns while typing).
 */
export const RESERVED_BODY_KEYS = new Set([
  'model', 'messages', 'tools', 'tool_choice', 'temperature', 'top_p',
  'max_tokens', 'max_completion_tokens', 'stream', 'stream_options', 'stop',
  'presence_penalty', 'frequency_penalty', 'seed', 'user', 'n', 'logprobs',
  'top_logprobs', 'response_format', 'modalities', 'audio', 'prediction',
  'reasoning_effort', 'thinking', 'metadata', 'parallel_tool_calls',
  'service_tier', 'store', 'logit_bias', 'functions', 'function_call',
  'customer', 'enable_thinking', 'chat_template_kwargs',
])

/**
 * Normalize and validate one raw field entry (Config storage or a draft the
 * Settings page is about to save). Returns a failure string when the entry
 * cannot ship; never throws.
 * @param {unknown} raw - one entry as stored.
 * @returns {{ ok: true, field: FieldSpec } | { ok: false, error: string }}
 */
export function normalizeField(raw) {
  if (raw === null || typeof raw !== 'object') return { ok: false, error: 'a field entry must be an object' }
  const name = typeof raw.name === 'string' ? raw.name.trim() : ''
  if (name === '') return { ok: false, error: 'the field name is empty' }
  if (name.length > NAME_MAX) return { ok: false, error: `the field name is longer than ${NAME_MAX} characters` }
  if (!NAME_PATTERN.test(name)) return { ok: false, error: 'the field name must start with a letter or underscore and contain only letters, digits, "_", ".", "-"' }
  if (RESERVED_BODY_KEYS.has(name)) return { ok: false, error: `"${name}" is a key the request body already owns; pick another name` }
  const valueText = typeof raw.value === 'string' ? raw.value : ''
  let value
  try {
    value = JSON.parse(valueText)
  } catch {
    return { ok: false, error: `"${name}": the value is not valid JSON` }
  }
  if (value === undefined) return { ok: false, error: `"${name}": the value is empty` }
  const rawModels = Array.isArray(raw.models) ? raw.models : []
  const models = []
  for (const candidate of rawModels) {
    if (typeof candidate !== 'string') continue
    const pattern = candidate.trim()
    if (pattern === '') continue
    if (pattern.length > MODEL_PATTERN_MAX) return { ok: false, error: `"${name}": one model pattern is longer than ${MODEL_PATTERN_MAX} characters` }
    if (!models.includes(pattern)) models.push(pattern)
  }
  if (models.length > MODELS_PER_FIELD_MAX) return { ok: false, error: `"${name}": at most ${MODELS_PER_FIELD_MAX} model patterns per field` }
  return { ok: true, field: { name, value, models, valueText } }
}

/**
 * Normalize the whole configured field list: valid entries kept in order,
 * duplicates by name dropped (first wins), the rest reported.
 * @param {unknown} raw - the `fields` config value.
 * @returns {{ fields: FieldSpec[], problems: string[] }}
 */
export function normalizeFields(raw) {
  const list = Array.isArray(raw) ? raw : []
  const fields = []
  const problems = []
  const seen = new Set()
  if (list.length > FIELDS_MAX) problems.push(`at most ${FIELDS_MAX} fields are kept; the rest were dropped`)
  for (const entry of list.slice(0, FIELDS_MAX)) {
    const result = normalizeField(entry)
    if (result.ok !== true) {
      problems.push(result.error)
      continue
    }
    if (seen.has(result.field.name)) {
      problems.push(`duplicate field "${result.field.name}" dropped`)
      continue
    }
    seen.add(result.field.name)
    fields.push(result.field)
  }
  return { fields, problems }
}

/**
 * Whether one field targets the request's model: an empty pattern list
 * matches everything; otherwise some pattern is a case-insensitive substring
 * of the model id.
 * @param {FieldSpec} field
 * @param {string} model - the request body's `model`.
 * @returns {boolean}
 */
export function fieldMatchesModel(field, model) {
  if (!Array.isArray(field.models) || field.models.length === 0) return true
  const haystack = typeof model === 'string' ? model.toLowerCase() : ''
  return field.models.some((pattern) => haystack.includes(String(pattern).toLowerCase()))
}

/**
 * Normalize the configured endpoint substrings: trimmed, deduped, non-empty.
 * @param {unknown} raw - the `endpoints` config value.
 * @returns {string[]}
 */
export function normalizeEndpoints(raw) {
  const list = Array.isArray(raw) ? raw : []
  const out = []
  for (const candidate of list) {
    if (typeof candidate !== 'string') continue
    const value = candidate.trim()
    if (value !== '' && !out.includes(value)) out.push(value)
  }
  return out
}

/** Path suffixes an OpenAI-compatible completions endpoint carries. */
const COMPLETIONS_PATH_SUFFIXES = ['chat/completions', 'completions']

/**
 * Whether one outgoing request URL is an LLM completions endpoint this tap
 * may rewrite: HTTP(S), a completions path, not the harness's own origin,
 * and — when endpoint substrings are configured — matching one of them.
 * @param {string} rawUrl - the request URL.
 * @param {string[]} endpoints - configured substrings (empty = any).
 * @param {string|undefined} ownOrigin - the harness web origin to skip.
 * @returns {boolean}
 */
export function isCompletionsUrl(rawUrl, endpoints, ownOrigin) {
  let parsed
  try {
    parsed = new URL(rawUrl)
  } catch {
    return false
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false
  if (ownOrigin !== undefined && ownOrigin !== '') {
    try {
      const own = new URL(ownOrigin)
      if (parsed.origin === own.origin) return false
    } catch { /* an unparseable own origin cannot be excluded */ }
  }
  const path = parsed.pathname.replace(/\/+$/u, '')
  const onCompletionsPath = COMPLETIONS_PATH_SUFFIXES.some((suffix) => path === suffix || path.endsWith('/' + suffix))
  if (!onCompletionsPath) return false
  if (endpoints.length > 0) return endpoints.some((needle) => parsed.href.includes(needle))
  return true
}

/**
 * Compute the fields to inject into one request body.
 *
 * Selection: the effective per-chat set — a pinned list restricts it, and no
 * pin means every configured field (the "always pass it" default). Model
 * targeting then filters per request; a field whose name already exists in
 * the body is skipped rather than overriding request semantics.
 * @param {object} options
 * @param {FieldSpec[]} options.fields - normalized configured fields.
 * @param {string[]|undefined} options.selection - pinned field names, or
 * undefined for the all-on default.
 * @param {string} options.model - the request body's `model`.
 * @param {Record<string, unknown>} options.body - the parsed request body.
 * @returns {{ merged: Record<string, unknown> | undefined, injected: string[], skipped: { name: string, reason: string }[] }}
 * `merged` is undefined when nothing changed.
 */
export function mergeFieldsIntoBody({ fields, selection, model, body }) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    return { merged: undefined, injected: [], skipped: [] }
  }
  const selected = selection === undefined
    ? fields.map((field) => field.name)
    : selection
  const allowed = new Set(selected)
  const additions = {}
  const injected = []
  const skipped = []
  for (const field of fields) {
    if (!allowed.has(field.name)) continue
    if (!fieldMatchesModel(field, model)) {
      skipped.push({ name: field.name, reason: 'model not targeted' })
      continue
    }
    if (Object.hasOwn(body, field.name)) {
      skipped.push({ name: field.name, reason: 'key already in the request body' })
      continue
    }
    additions[field.name] = field.value
    injected.push(field.name)
  }
  if (injected.length === 0) return { merged: undefined, injected, skipped }
  return { merged: { ...body, ...additions }, injected, skipped }
}

/**
 * @typedef {object} FieldSpec
 * @property {string} name - top-level JSON key.
 * @property {unknown} value - parsed JSON value.
 * @property {string} valueText - the stored JSON text (Settings page echo).
 * @property {string[]} models - model-id substrings; empty = every model.
 */
