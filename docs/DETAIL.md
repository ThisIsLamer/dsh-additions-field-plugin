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
  which sends the same command) pins what is ON. Fields are OFF by default:
  nothing is sent to any provider until the chat enables them. The
  stock command executor records `command/run` in the session log before
  the handler runs; a projection folds those events, so the pin survives
  restarts, resume, and compaction, and a fork starts from the default. No
  pin means everything off; `/fields on` (or `all`) pins the `all` token —
  every configured field, including fields configured later; `/fields off`
  pins `[]`; `/fields a,b` pins exactly those names. A subagent
  without its own pin inherits its root chat's pin.

```
composer model menu ──┐
                      ├─ /fields command ─→ session log ─→ projection ─┐
Settings page ──→ Config (fields, endpoints) ───────────────────────────┤
                                                                        ↓
                              fetch tap: POST */chat/completions → merge → provider
```

## Lead tool

`additional_fields` is the model-facing half of the per-chat selection
(registered on the commands fiber's tool layer, mirroring the MCP
availability tool). Writes resolve the target by teammate name or session
id (`agents.get` / `subagents.resolveName`), verify it belongs to the
caller's tree, and replay the stock `/fields` command against the TARGET
agent — so the durable pin, the projection fold, and the localized result
text are the command's own. Only the lead (root) may write or read other
sessions; a teammate may read its own status and is told to ask the lead;
the lead's own chat is user-controlled. A system-prompt section
(`additions-field`, live text) lists the configured fields and explains the
grant, so the model knows both the capability and the exact names.

## Field grammar

| Property | Meaning |
|---|---|
| `name` | The top-level JSON key. `^[A-Za-z_][A-Za-z0-9_.-]*$`, at most 100 chars, and never a key the OpenAI-compatible body already owns (`model`, `messages`, `stream`, … — the merge refuses collisions, the page warns while typing). |
| `value` | JSON text, parsed and shipped verbatim under the key. |
| `models` | Optional case-insensitive substrings matched against the request's `model`; empty targets every model. |
| `endpoints` (global) | Optional URL substrings narrowing the rewrite (e.g. `my-llm.example.com`); empty matches any completions endpoint outside the harness origin. |

Limits: at most 32 fields, 32 model patterns per field, 200 chars per
pattern. Invalid entries are reported and skipped, never saved. Several
entries MAY share one name — at merge time their values STACK: plain
objects deep-merge recursively (a conflicting key takes the later entry's
value), and any non-object value replaces the accumulated one. Two
`vllm_xargs` entries `{"abliterate": 1}` and `{"test": 1}` ship as one
`"vllm_xargs": {"abliterate": 1, "test": 1}`. The model menu shows one row
per distinct name, toggling all of its entries together.

## Command

`/fields` — status. `/fields on` (or `all`) — every field, including
fields configured later (the `all` token). `/fields off` — none. `/fields
name1,name2` — exactly those. Unknown names are rejected with an error and
never destroy an existing pin. The result text follows the harness UI
locale (English fallback).

## What the tap does not touch

- Requests to the harness's own origin (plugin API routes stay intact).
- Any non-POST request, any non-completions path, any non-JSON body.
- Streaming: only the request body is rewritten; the response is consumed
  by the adapter exactly as before.
- Requests without a driving agent (background calls) stay at the default —
  fields off.

## Security notes

- Field values are plain config: do not put secrets in them. The rewrite
  adds body fields only; it never reads or alters credentials.
- The page and the pin never see or store provider responses.

## Package

Host entry `index.js` (fetch tap, command, projection), pure modules
`fields.js` and `projection.js`, browser module `client.js` (Settings page,
Plugins row page, model-menu cell). Tests: `node --test test/` (47 tests;
no network, no harness required).
