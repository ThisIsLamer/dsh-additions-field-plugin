# dsh-additions-field

Additional JSON fields for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) LLM requests: managed on a Settings page, added to outgoing `chat/completions` bodies by the Host, and toggled per chat from the model menu.

[English](README.md) | [Русский](README.ru.md)

Some inference servers read extra top-level fields from the request body — for example a vLLM deployment consuming a `vllm_xargs` object — and stock harness model settings have no place to put them. This plugin adds that place:

```jsonc
// what the Host now sends
{
  "model": "test-flash",
  "messages": [ /* … */ ],
  "vllm_xargs": { "test_mode": 1 },   // ← your additional field
  "vendor_beta": true                  // ← another one, scoped to chosen models
}
```

![Interface example (test data)](docs/interface-example.svg)

## What you get

- **Settings → Additional fields** (and the same page on the plugin's Plugins row): a normal editor for the field list — a name (the top-level JSON key), a JSON value, optional model targeting, optional endpoint URL substrings. Live validation warns about invalid JSON and reserved key names (`model`, `messages`, …) before you save. Several entries may share one name: their JSON objects stack (deep-merge) into a single request value.
- **A per-chat toggle in the composer's model menu**: click the model name, and the row **Additional fields ▸** opens a checklist of every configured field. Fields are OFF by default — nothing is sent to any provider until you enable them for the chat. `/fields on` pins every field, including fields configured later. The selection is recorded through the `/fields` command into the session log, so it survives restarts, resume, and forks.
- **A Host-side rewrite that stays out of the way**: only matching `POST …/chat/completions` (or `…/completions`) requests outside the harness origin are touched. Headers, authorization, and streaming responses are never modified; a field never overrides a key the body already owns; any failure leaves the request exactly as it was.

## Install

```sh
npx -p @deepseek-ai/dsh dsh plugin --profile <profile> add github:ThisIsLamer/dsh-additions-field-plugin
```

or install a local checkout: **Plugins → Add plugin** and pick this directory.

## Configure

Fields are edited on the Settings page; the same values can be spelled by hand in the profile patch:

```yaml
- id: additions-field
  name: 'dsh-additions-field'
  config:
    fields:
      - name: vllm_xargs          # top-level JSON key
        value: '{"test_mode": 1}' # JSON value shipped verbatim
        models: [test-flash]      # optional substrings; empty = every model
      - name: vendor_beta
        value: 'true'
        models: []
    endpoints: []                 # optional URL substrings; empty = any
                                 # completions endpoint outside the harness origin
```

## Per-chat control

Fields are OFF by default; the pin is what turns them on:

```text
/fields          → status
/fields on       → every field, including fields configured later
/fields off      → none (the default for new chats)
/fields a,b      → exactly those fields
```

Unknown names are rejected and never destroy an existing pin. The model-menu checklist sends the same command, so the CLI and the UI stay in sync.

## Subagents

The model can grant fields to the subagents it spawns. A system-prompt section lists the configured fields (kept current with the Settings page), and the `additional_fields` tool writes a teammate's pin:

```jsonc
// the lead calls the tool after spawning a teammate
{ "session": "agent-1", "allow": ["vllm_xargs"] }   // or ["all"], or [] to disable
```

- Only the lead may write; a teammate may read its own status and asks the lead for changes.
- The lead chat's own fields stay user-controlled (the model menu or `/fields`).
- The pin is the same durable session-log record the model menu writes: it survives restarts and resume, and a teammate's own choice overrides the inherited lead value.

## What the resulting request looks like

With `vllm_xargs` enabled for the chat, the Host sends your provider its normal request plus the field — nothing else changes (headers and authorization are untouched):

```bash
curl https://test-llm.example.com/v1/chat/completions \
  -H "Authorization: Bearer <the provider's configured key>" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "test-flash",
    "messages": [ /* the harness conversation, as usual */ ],
    "tools": [ /* the agent tool schemas, as usual */ ],
    "stream": true,
    "vllm_xargs": { "test_mode": 1 }
  }'
```

## Notes and limits

- Field values are plain configuration — do not put secrets in them. The rewrite adds body fields only; it never reads or alters credentials.
- Model targeting is a case-insensitive substring match on the request's `model` (e.g. `deepseek` matches `deepseek-v4.1-flash`).
- Same-named entries stack in list order; on a conflicting key the later entry wins, and a non-object value replaces the accumulated one.
- At most 32 fields; 32 model patterns per field.
- Requests without a driving agent (background calls) stay at the default — fields off.
- English and Russian UI; the command result text follows the harness UI locale.

Architecture, the exact matching rules, and the package layout: [docs/DETAIL.md](docs/DETAIL.md). Tests: `node --test test/` (47 tests, no network and no harness required).

## License

MIT
