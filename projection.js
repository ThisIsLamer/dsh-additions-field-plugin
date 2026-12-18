/**
 * Pure projection unit for dsh-additions-field: the per-chat selection of
 * additional fields, folded from existing session events only.
 *
 * The unit folds `command/run` events of this plugin's own `/fields`
 * command. The stock command executor records the invocation durably in the
 * session log BEFORE the handler runs, so a pin survives host restarts,
 * session resume, and compaction, and a fork starts from its parent's
 * inherited prefix but ignores it (a forked chat starts at the default).
 *
 * Pin semantics — the pin records the DEVIATION from the default:
 * - no pin: every configured field is on (the "always pass it" default);
 * - `/fields on` (or `all`): the pin is cleared, returning to the default;
 * - `/fields off`: the pin is `[]`, every field off;
 * - `/fields a,b`: the pin is exactly `['a','b']`.
 *
 * Field names unknown at fold time are dropped; an invocation whose names
 * ALL drop is ignored entirely, so deleting a field (or a typo) never
 * destroys an existing pin.
 *
 * The wire view is `{ available, selected? }`:
 * - `available` — the currently configured fields as `{ name, models }`
 *   entries, resolved live at view time, never at fold time.
 * - `selected` — the raw pinned name list, present only when pinned.
 *
 * @module dsh-additions-field/projection
 */

import { z } from 'zod'

/** The `/` command name this plugin registers. */
export const COMMAND_NAME = 'fields'

/** The projection key this unit registers under. */
export const PROJECTION_KEY = 'additionsFields'

const ON = 'on'
const ALL = 'all'
const OFF = 'off'

/** One pin name: same grammar as a field name. */
const NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_.-]*$/

/**
 * Parse one raw `/fields` input.
 * @returns {{ kind: 'status' }} | {{ kind: 'default' }} |
 * {{ kind: 'set', names: string[] }} | {{ kind: 'invalid', argument: string }}
 */
export function parseCommandInput(rawInput) {
  const trimmed = typeof rawInput === 'string' ? rawInput.trim() : ''
  if (trimmed === '') return { kind: 'status' }
  const lower = trimmed.toLowerCase()
  if (lower === ON || lower === ALL) return { kind: 'default' }
  if (lower === OFF) return { kind: 'set', names: [] }
  const names = [...new Set(trimmed.split(',').map((name) => name.trim()).filter((name) => name !== ''))].sort()
  if (names.length === 0 || names.some((name) => !NAME_PATTERN.test(name))) {
    return { kind: 'invalid', argument: trimmed }
  }
  return { kind: 'set', names }
}

const stateSchema = z.object({
  sessionId: z.string().min(1),
  inheritedEventCount: z.number().int().nonnegative(),
  selection: z.array(z.string()).optional(),
}).strict()

const viewSchema = z.object({
  available: z.array(z.object({
    name: z.string(),
    models: z.array(z.string()),
  }).strict()),
  selected: z.array(z.string()).optional(),
}).strict()

/**
 * Build the event fold for one host instance. The fold filters names through
 * `knownNames` (the live configured field names), so the callback must
 * reflect the configuration current at fold time.
 * @param {() => Set<string>} knownNames - field names the fold accepts.
 * @returns the pure, synchronous `apply(state, event)` fold.
 */
export function createSelectionFold(knownNames) {
  return function applySelectionEvent(state, event) {
    if (event.type !== 'command/run') return state
    // A forked-in prefix belongs to the parent chat; the fork starts at the
    // default (all on).
    if (typeof event.seq === 'number' && event.seq < state.inheritedEventCount) return state
    const data = event.data
    if (data?.name !== COMMAND_NAME) return state
    const parsed = parseCommandInput(typeof data.args === 'string' ? data.args : '')
    if (parsed.kind === 'status' || parsed.kind === 'invalid') return state
    if (parsed.kind === 'default') {
      // Re-clearing an absent pin allocates nothing.
      if (state.selection === undefined) return state
      return { ...state, selection: undefined }
    }
    // Unknown names drop; an invocation whose names all drop is ignored
    // entirely, so a typo never destroys an existing pin.
    const next = parsed.names.filter((name) => knownNames().has(name))
    if (next.length === 0 && parsed.names.length > 0) return state
    const sorted = [...new Set(next)].sort()
    // Repeating the same pinned names allocates nothing.
    if (state.selection !== undefined && arraysEqual(state.selection, sorted)) return state
    const updated = { ...state }
    if (sorted.length === 0) updated.selection = []
    else updated.selection = sorted
    return updated
  }
}

function arraysEqual(left, right) {
  if (left.length !== right.length) return false
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false
  }
  return true
}

/**
 * Host callbacks the projection needs; all are live configuration reads.
 * @typedef {object} ProjectionHost
 * @property {() => Array<{ name: string, models: string[] }>} fields - the
 * normalized configured fields, live.
 */

/**
 * Build the projection definition for the host plugin.
 * @param {ProjectionHost} host - live configuration callbacks.
 * @returns the projection definition to pass to `ctx.sessionProjections.register`.
 */
export function createAdditionsFieldProjection(host) {
  const apply = createSelectionFold(() => new Set(host.fields().map((field) => field.name)))
  /** Single-slot view cache: the drive compares views with `Object.is`. */
  let cachedKey = ''
  let cachedView = undefined
  return {
    key: PROJECTION_KEY,
    stateVersion: 1,
    stateSchema,
    init(header, inheritedEventCount = 0) {
      return { sessionId: header.id, inheritedEventCount }
    },
    apply,
    wire: {
      viewSchema,
      // Session-list summaries do not need this value; opened sessions keep it.
      summary: false,
      view(state) {
        const available = host.fields().map((field) => ({ name: field.name, models: [...field.models] }))
        const key = JSON.stringify([available, state.selection ?? null])
        if (key !== cachedKey || cachedView === undefined) {
          cachedView = {
            available,
            ...(state.selection !== undefined ? { selected: state.selection } : {}),
          }
          cachedKey = key
        }
        return cachedView
      },
    },
  }
}
