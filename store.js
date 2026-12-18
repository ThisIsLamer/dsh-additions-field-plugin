/**
 * Per-chat field selection store for dsh-additions-field: a small
 * JSON-file-backed map from session id to the pinned field-name list.
 *
 * The store lives ENTIRELY outside the session log: toggling a chat's
 * fields writes this file (and the in-memory map the fetch tap reads),
 * never a session event — so nothing appears in the conversation, the
 * model's context is untouched, and the change is live for the very next
 * request. A pin of `[]` is an explicit "everything off"; a missing entry
 * is the default (also off). The literal `all` inside a pin enables every
 * configured field, including ones configured later.
 *
 * @module dsh-additions-field/store
 */

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

/** Store file format version. */
const STORE_VERSION = 1
/** Upper bound on remembered sessions; the least recently written drop. */
const MAX_SESSIONS = 512

/**
 * Build the store.
 * @param {object} options
 * @param {string} options.file - absolute path of the JSON store file.
 * @param {number} [options.maxSessions] - entry cap (default 512).
 * @returns the store handle.
 */
export function createSessionSelectionStore({ file, maxSessions = MAX_SESSIONS }) {
  /** @type {Map<string, { selection: string[], at: number }>} */
  const sessions = new Map()
  /** Monotonic recency counter; Date.now() alone collides within one millisecond. */
  let clock = 0
  let writeChain = Promise.resolve()

  const persist = () => {
    // Serialize writes through one chain; a failure never breaks the next.
    writeChain = writeChain.then(async () => {
      const entries = [...sessions.entries()]
        .sort((left, right) => right[1].at - left[1].at)
        .slice(0, maxSessions)
      const data = JSON.stringify({ version: STORE_VERSION, sessions: Object.fromEntries(entries) })
      await mkdir(dirname(file), { recursive: true })
      const tmp = `${file}.tmp`
      await writeFile(tmp, data, 'utf8')
      await rename(tmp, file)
    }, () => {})
    return writeChain
  }

  return {
    /** Load the file (or start empty); a missing or corrupt file is not an error. */
    async load() {
      try {
        const raw = await readFile(file, 'utf8')
        const parsed = JSON.parse(raw)
        if (parsed === null || typeof parsed !== 'object') return
        const stored = parsed.sessions
        if (stored === null || typeof stored !== 'object') return
        for (const [sessionId, entry] of Object.entries(stored)) {
          if (typeof sessionId !== 'string' || sessionId === '') continue
          if (entry === null || typeof entry !== 'object') continue
          if (!Array.isArray(entry.selection)) continue
          if (entry.selection.some((name) => typeof name !== 'string')) continue
          const at = Number.isFinite(entry.at) ? entry.at : 0
          if (at > clock) clock = at
          sessions.set(sessionId, { selection: [...entry.selection], at })
        }
      } catch {
        // A missing or unreadable file starts empty.
      }
    },
    /**
     * The pinned field names for one session, or undefined (the default).
     * @param {string} sessionId
     * @returns {string[] | undefined}
     */
    read(sessionId) {
      const entry = sessions.get(sessionId)
      return entry === undefined ? undefined : [...entry.selection]
    },
    /**
     * Pin one session's fields. `undefined` clears the entry (back to the
     * default); any array (including `[]`) is a pin.
     * @param {string} sessionId
     * @param {string[] | undefined} selection
     * @returns {Promise<void>} settles when the file holds the change.
     */
    async write(sessionId, selection) {
      if (selection === undefined) {
        if (!sessions.has(sessionId)) return
        sessions.delete(sessionId)
        return persist()
      }
      clock += 1
      sessions.set(sessionId, { selection: [...selection], at: clock })
      return persist()
    },
    /** The number of remembered sessions (for tests). */
    get size() {
      return sessions.size
    },
  }
}
