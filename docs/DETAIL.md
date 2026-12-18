# Additional fields — detail

`dsh-additions-field` adds configured extra top-level JSON fields to
outgoing OpenAI-compatible chat/completions request bodies. The typical use:
a vLLM deployment reading `"vllm_xargs": {"abliterate": 1}` from the request
body, which stock harness model settings cannot express.

## Architecture

Three cooperating halves, one storage:

- **Config** (`fields`, `endpoints`) — the field set, edited on the Settings
  page (Settings → Additional fields) or the plugin's Plugins row page
  through the Host-backed config form (revision-fenced writes; volatile
  fields, so edits reach the running Host fiber without a restart).
- **Fetch tap** — the Host half wraps `globalThis.fetch` on its own process.
  A matching request is a POST whose URL path is `chat/completions` (or
  `completions`), is HTTP(S), is not the harness's own origin, and — when
  `endpoints` substrings are configured — matches one of them. The rewrite
  is additive and fail-open: headers, authorization, signal, and the
  response path are untouched; an unparseable body, a non-string body, or
  any rewrite error leaves the request exactly as it was. Disposal restores
  the previous `fetch`.
- **Per-chat selection** — `/fields` (and the composer's model-menu item,
  which sends the same command) pins the deviation from the default. The
  stock command executor records `command/run` in the session log before
  the handler runs; a projection folds those events, so the pin survives
  restarts, resume, and compaction, and a fork starts from the default. No
  pin (or `/fields on`) means every matching field is on; `/fields off`
  turns everything off; `/fields a,b` pins exactly those names. A subagent
  without its own pin inherits its root chat's pin.

```
composer model menu ──┐
                      ├─ /fields command ─→ session log ─→ projection ─┐
Settings page ──→ Config (fields, endpoints) ───────────────────────────┤
                                                                        ↓
                              fetch tap: POST */chat/completions → merge → provider
```

## Field grammar

| Property | Meaning |
|---|---|
| `name` | The top-level JSON key. `^[A-Za-z_][A-Za-z0-9_.-]*$`, at most 100 chars, and never a key the OpenAI-compatible body already owns (`model`, `messages`, `stream`, … — the merge refuses collisions, the page warns while typing). |
| `value` | JSON text, parsed and shipped verbatim under the key. |
| `models` | Optional case-insensitive substrings matched against the request's `model`; empty targets every model. |
| `endpoints` (global) | Optional URL substrings narrowing the rewrite (e.g. `my-llm.example.com`); empty matches any completions endpoint outside the harness origin. |

Limits: at most 32 fields, 32 model patterns per field, 200 chars per
pattern. Duplicates by name are dropped (first wins); invalid entries are
reported and skipped, never saved.

## Command

`/fields` — status. `/fields on` (or `all`) — every field, the default.
`/fields off` — none. `/fields name1,name2` — exactly those. Unknown names
are rejected with an error and never destroy an existing pin. The result
text follows the harness UI locale (English fallback).

## What the tap does not touch

- Requests to the harness's own origin (plugin API routes stay intact).
- Any non-POST request, any non-completions path, any non-JSON body.
- Streaming: only the request body is rewritten; the response is consumed
  by the adapter exactly as before.
- Requests without a driving agent (background calls) take the default
  selection — every matching field.

## Security notes

- Field values are plain config: do not put secrets in them. The rewrite
  adds body fields only; it never reads or alters credentials.
- The page and the pin never see or store provider responses.

## Package

Host entry `index.js` (fetch tap, command, projection), pure modules
`fields.js` and `projection.js`, browser module `client.js` (Settings page,
Plugins row page, model-menu cell). Tests: `node --test test/` (37 tests;
no network, no harness required).
