/**
 * dsh-additions-field browser module.
 *
 * Two contributions, one storage:
 *
 * - A Settings section (Settings → Additional fields) and the same page on
 *   the Plugins row: manage the extra request-body fields — a name (the
 *   top-level JSON key), a JSON value, and optional model-id substrings the
 *   field targets — plus the optional endpoint URL substrings. Edits go
 *   through the Host-backed config form (revision-fenced writes), so they
 *   reach the running Host fiber without a restart.
 * - A cell in the model/reasoning menu of the composer
 *   (conversation.input.model.options): "Additional fields: <summary> ▸"
 *   opens an anchored multi-select window listing every configured field
 *   with a check row (plus All / Off macros). Row clicks accumulate into a
 *   per-chat pin recorded through the stock `/fields` command, so the pin
 *   is durable in the session log; rows read the `additionsFields`
 *   projection view.
 *
 * Controls are self-contained copies of the host's own patterns, per DSH
 * client plugin practices: no harness Client package is imported as a
 * module; markup and CSS are copied from the host's model-menu cells and
 * the Menu primitive's anchored surface, renamed under this plugin's
 * prefix, and only `--dsw-alias-*` design tokens are referenced (each with
 * a literal fallback, so a renamed token degrades instead of breaking).
 */
window.__ModuleLoader__.load({
  id: 'dsh-additions-field',
  factory(require) {
    const React = require('react')
    const { useState, useEffect, useCallback, useRef } = React
    const h = React.createElement

    const NS = 'additions-field'
    /** npm package name: the prefix of the plugin page's configuration key. */
    const PACKAGE_NAME = 'dsh-additions-field'
    /** Settings namespace of this plugin's row; also the section id. */
    const SETTINGS_NS = 'additions-field'
    const ANCHOR_NAME = '--dsh-af-anchor'

    const dictionaries = {
      en: {
        sectionLabel: 'Additional fields',
        summary: '{count} field(s)',
        hint: 'Extra top-level JSON fields the Host adds to outgoing LLM chat/completions request bodies (for example a vLLM "vllm_xargs" object). They are OFF by default; enable them per chat from the model menu in the composer. Several fields sharing one name stack into a single JSON object.',
        fieldName: 'Field name',
        fieldValue: 'JSON value',
        fieldModels: 'Models (optional)',
        valueHint: 'The request body gets "name": value — e.g. name "vllm_xargs" with {"abliterate": 1} ships "vllm_xargs": {"abliterate": 1}',
        modelsHint: 'Comma-separated substrings matched against the model id; empty targets every model',
        stackingHint: 'Entries with the same name stack: their JSON objects deep-merge into one',
        addField: 'Add field',
        removeField: 'Remove field',
        nameEmpty: 'the name is empty',
        nameInvalid: 'letters, digits, "_", ".", "-"; starts with a letter or "_"',
        nameReserved: 'the request body already owns this key',
        valueInvalid: 'not valid JSON',
        endpointsLabel: 'Endpoints (optional)',
        endpointsHint: 'Comma-separated URL substrings narrowing the rewrite, e.g. my-llm.example.com; empty matches any completions endpoint',
        save: 'Save',
        saving: 'Saving…',
        saved: 'Saved',
        saveFailed: 'Could not save',
        readOnly: 'This configuration is read-only in this build.',
        settingsUnavailable: 'The settings service is not available yet.',
        label: 'Additional fields',
        all: 'All',
        off: 'Off',
        allDetail: 'Every configured field, including later ones',
        offDetail: 'Default: off until enabled',
        anyModel: 'every model',
        modelsDetail: 'models: {models}',
        failed: 'Could not change the additional fields setting. Try again: {message}',
      },
      ru: {
        sectionLabel: 'Дополнительные поля',
        summary: 'полей: {count}',
        hint: 'Дополнительные top-level JSON-поля, которые Host добавляет в исходящие тела запросов LLM к chat/completions (например, объект "vllm_xargs" для vLLM). По умолчанию они ВЫКЛЮЧЕНЫ; включайте их на чат в меню модели в композере. Несколько полей с одним именем стакаются в один JSON-объект.',
        fieldName: 'Имя поля',
        fieldValue: 'JSON-значение',
        fieldModels: 'Модели (необязательно)',
        valueHint: 'В тело запроса уйдёт "имя": значение — например, имя "vllm_xargs" и {"abliterate": 1} дадут "vllm_xargs": {"abliterate": 1}',
        modelsHint: 'Подстроки через запятую для сравнения с id модели; пусто — все модели',
        stackingHint: 'Записи с одним именем стакаются: их JSON-объекты мержатся в один',
        addField: 'Добавить поле',
        removeField: 'Удалить поле',
        nameEmpty: 'имя пустое',
        nameInvalid: 'буквы, цифры, "_", ".", "-"; начинается с буквы или "_"',
        nameReserved: 'такой ключ уже есть в теле запроса',
        valueInvalid: 'не является корректным JSON',
        endpointsLabel: 'Эндпоинты (необязательно)',
        endpointsHint: 'Подстроки URL через запятую, сужающие перезапись, например my-llm.example.com; пусто — любой completions-эндпоинт',
        save: 'Сохранить',
        saving: 'Сохранение…',
        saved: 'Сохранено',
        saveFailed: 'Не удалось сохранить',
        readOnly: 'Эта конфигурация доступна только для чтения.',
        settingsUnavailable: 'Сервис настроек пока недоступен.',
        label: 'Дополнительные поля',
        all: 'Все',
        off: 'Выключены',
        allDetail: 'Все настроенные поля, включая добавленные позже',
        offDetail: 'По умолчанию: выключены, пока не включите',
        anyModel: 'все модели',
        modelsDetail: 'модели: {models}',
        failed: 'Не удалось изменить настройку дополнительных полей. Попробуйте ещё раз: {message}',
      },
    }

    /**
     * Styles copied from the host's model-menu cells, model option rows, the
     * Menu primitive's anchored portal surface, and the settings form axis,
     * renamed under this plugin's prefix; only design tokens are referenced.
     */
    const CSS = `
.dsh-af-cell{box-sizing:border-box;display:flex;align-items:center;gap:6px;width:auto;min-width:100%;height:34px;padding:0 8px;border:none;border-radius:var(--dsw-radius-md);background:transparent;color:var(--dsw-alias-label-primary);font-size:13px;line-height:20px;text-align:left;cursor:pointer;outline:none;anchor-name:${ANCHOR_NAME}}
.dsh-af-cell:focus-visible{background:var(--dsw-alias-interactive-bg-hover)}
@media (hover:hover){.dsh-af-cell:hover{background:var(--dsw-alias-interactive-bg-hover)}}
.dsh-af-cell:disabled{cursor:default;opacity:.5}
.dsh-af-cell-label{flex:0 0 auto;white-space:nowrap}
.dsh-af-cell-value{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-secondary)}
.dsh-af-cell-chevron{flex:0 0 auto;width:12px;height:12px;color:var(--dsw-alias-menu-icon,var(--dsw-alias-label-tertiary))}
.dsh-af-surface{--dsh-af-window-top:max(12px,var(--dsh-frame-overlay-top,12px));position:fixed;position-anchor:${ANCHOR_NAME};top:max(var(--dsh-af-window-top),calc(anchor(bottom) + 4px));bottom:12px;left:max(12px,anchor(left));right:12px;justify-self:start;align-self:start;margin:0;width:max-content;height:fit-content;min-width:min(240px,calc(100vw - 24px));max-width:min(420px,calc(100vw - 24px));max-height:min(360px,calc(100dvh - 96px));z-index:1150;box-sizing:border-box;display:flex;flex-direction:column;padding:4px;border:0;border-radius:var(--dsw-radius-lg);background:var(--dsw-menu-surface-fill);backdrop-filter:var(--dsw-menu-backdrop-filter);--dsw-elevation-stroke-color:var(--dsw-alias-border-l1);box-shadow:var(--dsw-elevation-prominent);--dsh-scrollbar-thumb:var(--dsw-alias-scrollbar-bg-l2);--dsh-scrollbar-thumb-hover:var(--dsw-alias-scrollbar-hover-l2);isolation:isolate}
.dsh-af-surface[data-anchor-side=top]{top:var(--dsh-af-window-top);bottom:max(12px,calc(anchor(top) + 4px));align-self:end}
.dsh-af-pane{display:flex;flex-direction:column;min-height:0;overflow-x:hidden;overflow-y:auto}
.dsh-af-heading{flex:0 0 auto;padding:6px 8px 2px;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}
.dsh-af-option{box-sizing:border-box;display:flex;align-items:center;gap:6px;width:auto;min-width:100%;min-height:34px;padding:5px 7px;border:none;border-radius:var(--dsw-radius-md);outline:none;background:transparent;color:inherit;text-align:left;cursor:pointer}
.dsh-af-option:focus-visible{background:var(--dsw-alias-interactive-bg-hover)}
@media (hover:hover){.dsh-af-option:hover{background:var(--dsw-alias-interactive-bg-hover)}}
.dsh-af-option:disabled{color:var(--dsw-alias-label-dimmed);cursor:default}
.dsh-af-option-copy{display:flex;flex:1;flex-direction:column;min-width:0}
.dsh-af-option-name{overflow:hidden;color:inherit;font-size:13px;line-height:18px;font-weight:400;text-overflow:ellipsis;white-space:nowrap}
.dsh-af-option-detail{overflow:hidden;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:16px;text-overflow:ellipsis;white-space:nowrap}
.dsh-af-check{display:grid;place-items:center;flex:0 0 14px;color:var(--dsw-alias-label-primary)}
@position-try --dsh-af-below{top:max(var(--dsh-af-window-top),calc(anchor(bottom) + 4px));bottom:12px;align-self:start}
@position-try --dsh-af-above{top:var(--dsh-af-window-top);bottom:max(12px,calc(anchor(top) + 4px));align-self:end}
.dsh-af-surface{position-try-fallbacks:--dsh-af-below,--dsh-af-above}
/* Settings page: the shared form axis, one labelled field per row. */
.dsh-af-page{display:flex;flex-direction:column;gap:14px}
.dsh-af-hint{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary,#6b7280)}
.dsh-af-field{box-sizing:border-box;display:flex;flex-direction:column;gap:6px;margin:0}
.dsh-af-field-label{font-size:13px;font-weight:500;line-height:20px;color:var(--dsw-alias-label-primary,#1f2328)}
.dsh-af-input{box-sizing:border-box;flex:1 1 auto;min-width:0;height:32px;padding:0 10px;border:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.25));border-radius:var(--dsw-radius-sm,6px);background:var(--dsw-alias-bg-layer-1,transparent);color:var(--dsw-alias-label-primary,#1f2328);font:inherit;font-size:13px}
.dsh-af-input:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-brand-primary,#247bbf));outline-offset:1px;border-color:transparent}
.dsh-af-input:disabled{opacity:.6}
.dsh-af-input[data-invalid=true]{border-color:var(--dsw-alias-state-error-primary,#c53030)}
.dsh-af-textarea{box-sizing:border-box;flex:1 1 auto;min-width:0;min-height:64px;padding:6px 10px;border:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.25));border-radius:var(--dsw-radius-sm,6px);background:var(--dsw-alias-bg-layer-1,transparent);color:var(--dsw-alias-label-primary,#1f2328);font-family:var(--dsw-font-mono,ui-monospace,SFMono-Regular,Consolas,monospace);font-size:12px;line-height:18px;resize:vertical}
.dsh-af-textarea:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-brand-primary,#247bbf));outline-offset:1px;border-color:transparent}
.dsh-af-textarea:disabled{opacity:.6}
.dsh-af-textarea[data-invalid=true]{border-color:var(--dsw-alias-state-error-primary,#c53030)}
.dsh-af-row{display:flex;align-items:center;gap:8px}
.dsh-af-error{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-state-error-primary,#c53030)}
.dsh-af-card{box-sizing:border-box;display:flex;flex-direction:column;gap:8px;padding:12px;border:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.25));border-radius:var(--dsw-radius-md,8px)}
.dsh-af-card-head{display:flex;align-items:center;gap:8px}
.dsh-af-card-head .dsh-af-input{flex:1 1 auto}
.dsh-af-iconbtn{box-sizing:border-box;flex:0 0 auto;display:grid;place-items:center;width:32px;height:32px;border:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.25));border-radius:var(--dsw-radius-sm,6px);background:transparent;color:var(--dsw-alias-label-secondary,#57606a);cursor:pointer}
.dsh-af-iconbtn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.12));color:var(--dsw-alias-state-error-primary,#c53030)}
.dsh-af-iconbtn:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-brand-primary,#247bbf));outline-offset:2px}
.dsh-af-iconbtn:disabled{cursor:default;opacity:.5}
.dsh-af-add{box-sizing:border-box;height:32px;padding:0 14px;border:1px dashed var(--dsw-alias-border-l1,rgba(127,127,127,.35));border-radius:var(--dsw-radius-sm,6px);background:transparent;color:var(--dsw-alias-label-secondary,#57606a);font:inherit;font-size:13px;cursor:pointer;align-self:flex-start}
.dsh-af-add:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.12))}
.dsh-af-add:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-brand-primary,#247bbf));outline-offset:2px}
.dsh-af-add:disabled{cursor:default;opacity:.5}
.dsh-af-actions{display:flex;align-items:center;gap:10px}
.dsh-af-save{box-sizing:border-box;height:32px;padding:0 16px;border:none;border-radius:var(--dsw-radius-sm,6px);background:var(--dsw-alias-button-info-fill,#1f6feb);color:var(--dsw-alias-label-on-color,#fff);font:inherit;font-size:13px;cursor:pointer;transition:background-color 100ms ease}
@media (hover:hover){.dsh-af-save:hover:not(:disabled){background:var(--dsw-alias-button-info-hover,#1559c0)}}
.dsh-af-save:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-brand-primary,#247bbf));outline-offset:2px}
.dsh-af-save:disabled{opacity:.4;cursor:default}
.dsh-af-note{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary,#6b7280)}
.dsh-af-note[data-ok=true]{color:var(--dsw-alias-state-success-primary,#1a7f37)}
.dsh-af-note[data-error=true]{color:var(--dsw-alias-state-error-primary,#c53030)}
`

    /** Chevron glyph of the host's menu cells. */
    const ChevronRightIcon = (props) =>
      h('svg', { viewBox: '0 0 16 16', width: 14, height: 14, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.5, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', className: props?.className },
        h('path', { d: 'M6 3.5 10.5 8 6 12.5' }))
    /** Check glyph of the host's menu option rows. */
    const CheckIcon = () =>
      h('svg', { viewBox: '0 0 16 16', width: 14, height: 14, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.7, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' },
        h('path', { d: 'm3 8.5 3.2 3L13 4.5' }))
    /** Plus glyph of the add button. */
    const PlusIcon = () =>
      h('svg', { viewBox: '0 0 16 16', width: 14, height: 14, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.5, 'stroke-linecap': 'round', 'aria-hidden': 'true' },
        h('path', { d: 'M8 3.5v9M3.5 8h9' }))
    /** Trash glyph of the remove button. */
    const TrashIcon = () =>
      h('svg', { viewBox: '0 0 16 16', width: 14, height: 14, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.4, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' },
        h('path', { d: 'M2.5 4h11M6 4V2.8a.8.8 0 0 1 .8-.8h2.4a.8.8 0 0 1 .8.8V4M4 4l.6 9a1 1 0 0 0 1 .9h4.8a1 1 0 0 0 1-.9L12 4M6.5 7v4M9.5 7v4' }))

    // Client-side copies of the host's field grammar, so the page validates
    // drafts with the exact rules the Host enforces on the wire.
    const NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_.-]*$/
    const NAME_MAX = 100
    const RESERVED_BODY_KEYS = new Set([
      'model', 'messages', 'tools', 'tool_choice', 'temperature', 'top_p',
      'max_tokens', 'max_completion_tokens', 'stream', 'stream_options', 'stop',
      'presence_penalty', 'frequency_penalty', 'seed', 'user', 'n', 'logprobs',
      'top_logprobs', 'response_format', 'modalities', 'audio', 'prediction',
      'reasoning_effort', 'thinking', 'metadata', 'parallel_tool_calls',
      'service_tier', 'store', 'logit_bias', 'functions', 'function_call',
      'customer', 'enable_thinking', 'chat_template_kwargs',
    ])

    /**
     * @param {object} entry - one draft entry `{ name, value, models }`
     *   (value/models are raw text).
     * @returns {{ nameError?: string, valueError?: string }}
     */
    const draftErrorsOf = (entry) => {
      const out = {}
      const name = entry.name.trim()
      if (name === '') out.nameError = 'nameEmpty'
      else if (name.length > NAME_MAX || !NAME_PATTERN.test(name)) out.nameError = 'nameInvalid'
      else if (RESERVED_BODY_KEYS.has(name)) out.nameError = 'nameReserved'
      if (entry.value.trim() === '') out.valueError = 'valueInvalid'
      else {
        try { JSON.parse(entry.value) } catch { out.valueError = 'valueInvalid' }
      }
      return out
    }

    /** Comma-split helper for the models/endpoints text inputs. */
    const splitList = (text) => String(text ?? '').split(',').map((part) => part.trim()).filter((part) => part !== '')

    /** The plugin's API routes on this page's own origin. */
    const ROUTE_PREFIX = '/api/additions-field'
    /** Read one chat's field state: { available, selected? }. */
    const fetchState = async (sessionId) => {
      const response = await fetch(`${ROUTE_PREFIX}/state?session=${encodeURIComponent(sessionId)}`, {
        method: 'GET',
        credentials: 'same-origin',
      })
      const body = await response.json().catch(() => undefined)
      if (body?.ok !== true) throw new Error(body?.message ?? `HTTP ${response.status}`)
      return body
    }
    /** Write one chat's pin: 'all' | [] | a name list; null resets to the default. */
    const postSelection = async (sessionId, allow) => {
      const response = await fetch(`${ROUTE_PREFIX}/set`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ session: sessionId, allow }),
      })
      const body = await response.json().catch(() => undefined)
      if (body?.ok !== true) throw new Error(body?.message ?? `HTTP ${response.status}`)
      return body
    }

    /**
     * The page's form view across its two owners. The Plugins row passes
     * `PluginConfigViewProps.form` — a `ConfigPageForm` whose `state` is
     * already reactive and whose `mutate` fences the revision the page owner
     * read — while the Settings section passes nothing and this plugin reads
     * the same namespace through the settings service, which needs an
     * explicit subscription.
     */
    function useConfigFormView(pageForm, fallbackForm) {
      const pageState = pageForm?.state
      const [snapshot, setSnapshot] = useState(() => pageState ?? fallbackForm?.getSnapshot())
      useEffect(() => {
        if (pageState !== undefined) {
          setSnapshot(pageState)
          return undefined
        }
        if (fallbackForm === undefined) {
          setSnapshot(undefined)
          return undefined
        }
        const update = () => setSnapshot(fallbackForm.getSnapshot())
        update()
        return fallbackForm.subscribe(update)
      }, [pageState, fallbackForm])
      const mutate = useCallback(
        ops => (pageState === undefined
          ? fallbackForm.mutate(ops, snapshot?.revision)
          : pageForm.mutate(ops)),
        [pageForm, pageState, fallbackForm, snapshot?.revision],
      )
      return { snapshot, mutate }
    }

    /**
     * The management page: the fields list, per-field editors, and the
     * endpoint substrings. Rendered by the Plugins row (with its form) and
     * by the Settings section (form resolved through the settings service).
     */
    function SettingsPage(props) {
      const fallbackForm = props.fallbackForm ?? props.resolveForm?.()
      const { snapshot, mutate } = useConfigFormView(props.form, fallbackForm)
      const [draft, setDraft] = useState(undefined)
      const [pending, setPending] = useState(false)
      const [notice, setNotice] = useState(null)

      // A new accepted revision means the Host took (or replaced) the
      // values: the draft restarts from it, so stale edits are dropped.
      const revision = snapshot?.revision
      useEffect(() => { setDraft(undefined) }, [revision])

      if ((props.view ?? 'page') === 'summary') {
        const stored = Array.isArray(snapshot?.value?.fields) ? snapshot.value.fields.length : 0
        return props.t('summary', { count: stored })
      }

      const value = snapshot?.value ?? {}
      const storedFields = Array.isArray(value.fields) ? value.fields : []
      const storedEndpoints = Array.isArray(value.endpoints) ? value.endpoints : []
      // The draft mirrors storage as editable text; it appears on first
      // touch and survives re-renders (but not a new revision).
      const fields = draft?.fields ?? storedFields.map((entry) => ({
        name: typeof entry?.name === 'string' ? entry.name : '',
        value: typeof entry?.value === 'string' ? entry.value : '',
        models: Array.isArray(entry?.models) ? entry.models.join(', ') : '',
      }))
      const endpointsText = draft?.endpoints ?? storedEndpoints.join(', ')
      const ready = snapshot !== undefined && snapshot.status === 'ready'
      const writable = ready && snapshot.writable === true

      const editFields = (next) => {
        setNotice(null)
        setDraft({ fields: next, endpoints: endpointsText })
      }
      const editEndpoints = (next) => {
        setNotice(null)
        setDraft({ fields, endpoints: next })
      }

      // Live validation: every row must be error-free before Save enables.
      // Same names are allowed — their values stack at merge time.
      const rowErrors = fields.map((entry) => draftErrorsOf(entry))
      const valid = rowErrors.every((errors) => errors.nameError === undefined && errors.valueError === undefined)
      const dirty = draft !== undefined && (
        JSON.stringify(fields) !== JSON.stringify(storedFields.map((entry) => ({
          name: typeof entry?.name === 'string' ? entry.name : '',
          value: typeof entry?.value === 'string' ? entry.value : '',
          models: Array.isArray(entry?.models) ? entry.models.join(', ') : '',
        }))) || endpointsText !== storedEndpoints.join(', ')
      )

      const save = async () => {
        if (pending || !valid || !dirty) return
        const cleanFields = fields.map((entry) => ({
          name: entry.name.trim(),
          value: entry.value,
          models: splitList(entry.models),
        }))
        setPending(true)
        setNotice(null)
        try {
          const accepted = await mutate([
            { op: 'set', path: ['fields'], value: cleanFields },
            { op: 'set', path: ['endpoints'], value: splitList(endpointsText) },
          ])
          setNotice(accepted === true ? { kind: 'saved' } : { kind: 'failed' })
          if (accepted === true) setDraft(undefined)
        } catch {
          setNotice({ kind: 'failed' })
        } finally {
          setPending(false)
        }
      }

      const note = notice === null
        ? null
        : h('span', {
          className: 'dsh-af-note',
          'data-ok': notice.kind === 'saved',
          'data-error': notice.kind === 'failed',
          role: 'status',
          'aria-live': 'polite',
        }, notice.kind === 'saved' ? props.t('saved') : props.t('saveFailed'))

      return h(React.Fragment, null,
        h('style', null, CSS),
        h('div', { className: 'dsh-af-page' },
          h('p', { className: 'dsh-af-hint' }, props.t('hint')),
          fields.length === 0
            ? null
            : fields.map((entry, index) => {
              const errors = rowErrors[index]
              return h('div', { className: 'dsh-af-card', key: index },
                h('div', { className: 'dsh-af-card-head' },
                  h('input', {
                    type: 'text',
                    className: 'dsh-af-input',
                    spellCheck: false,
                    autoComplete: 'off',
                    placeholder: props.t('fieldName'),
                    'aria-label': props.t('fieldName'),
                    'data-invalid': errors.nameError !== undefined,
                    disabled: !writable || pending,
                    value: entry.name,
                    onChange: (event) => editFields(fields.map((candidate, at) => at === index
                      ? { ...candidate, name: event.target.value }
                      : candidate)),
                  }),
                  h('button', {
                    type: 'button',
                    className: 'dsh-af-iconbtn',
                    'aria-label': props.t('removeField'),
                    title: props.t('removeField'),
                    disabled: !writable || pending,
                    onClick: () => editFields(fields.filter((_, at) => at !== index)),
                  }, h(TrashIcon))),
                h('textarea', {
                  className: 'dsh-af-textarea',
                  spellCheck: false,
                  autoComplete: 'off',
                  placeholder: props.t('fieldValue'),
                  'aria-label': props.t('fieldValue'),
                  'data-invalid': errors.valueError !== undefined,
                  disabled: !writable || pending,
                  value: entry.value,
                  onChange: (event) => editFields(fields.map((candidate, at) => at === index
                    ? { ...candidate, value: event.target.value }
                    : candidate)),
                }),
                errors.valueError !== undefined || errors.nameError !== undefined
                  ? h('p', { className: 'dsh-af-error', role: 'alert' },
                    props.t(errors.nameError ?? errors.valueError))
                  : null,
                h('input', {
                  type: 'text',
                  className: 'dsh-af-input',
                  spellCheck: false,
                  autoComplete: 'off',
                  placeholder: props.t('fieldModels'),
                  'aria-label': props.t('fieldModels'),
                  disabled: !writable || pending,
                  value: entry.models,
                  onChange: (event) => editFields(fields.map((candidate, at) => at === index
                    ? { ...candidate, models: event.target.value }
                    : candidate)),
                }),
                h('p', { className: 'dsh-af-hint' }, props.t('modelsHint')))
            }),
          h('button', {
            type: 'button',
            className: 'dsh-af-add',
            disabled: !writable || pending,
            onClick: () => editFields([...fields, { name: '', value: '', models: '' }]),
          }, h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '6px' } }, h(PlusIcon), props.t('addField'))),
          fields.length > 1
            ? h('p', { className: 'dsh-af-hint' }, props.t('stackingHint'))
            : null,
          h('div', { className: 'dsh-af-field' },
            h('label', { className: 'dsh-af-field-label' }, props.t('endpointsLabel')),
            h('input', {
              type: 'text',
              className: 'dsh-af-input',
              spellCheck: false,
              autoComplete: 'off',
              placeholder: 'my-llm.example.com',
              'aria-label': props.t('endpointsLabel'),
              disabled: !writable || pending,
              value: endpointsText,
              onChange: (event) => editEndpoints(event.target.value),
            }),
            h('p', { className: 'dsh-af-hint' }, props.t('endpointsHint'))),
          h('div', { className: 'dsh-af-actions' },
            h('button', {
              type: 'button',
              className: 'dsh-af-save',
              disabled: !writable || !dirty || !valid || pending,
              onClick: save,
            }, pending ? props.t('saving') : props.t('save')),
            note),
          !ready || !snapshot
            ? h('p', { className: 'dsh-af-hint' }, props.t('settingsUnavailable'))
            : (snapshot.writable === true
              ? null
              : h('p', { className: 'dsh-af-hint' }, props.t('readOnly')))))
    }

    /**
     * The model-menu cell. Renders nothing until the projection view arrives
     * and while no field is configured. Clicking the cell opens the anchored
     * multi-select window; row clicks accumulate field names into the pin
     * (All keeps the default: no pin at all).
     */
    function FieldsMenuCell(props) {
      // The per-chat selection lives Host-side, outside the session log:
      // the cell reads it over this plugin's API routes and writes pins the
      // same way, so a toggle is live for the very next request and nothing
      // appears in the conversation.
      const [state, setState] = useState(undefined)
      const [open, setOpen] = useState(false)
      const [pending, setPending] = useState(false)
      const cellRef = useRef(null)
      const surfaceRef = useRef(null)
      const refresh = useCallback(() => {
        void fetchState(props.sessionId).then(setState, () => { /* keep the last good state */ })
      }, [props.sessionId])
      useEffect(() => { refresh() }, [refresh])

      // While the window is open: Escape closes it (contained), a
      // pointerdown outside both the window and the cell closes it. Every
      // hook runs before any conditional return, so the hook count never
      // depends on view arrival.
      useEffect(() => {
        if (!open) return undefined
        const onKey = (event) => {
          if (event.key !== 'Escape') return
          event.stopPropagation()
          setOpen(false)
        }
        const onPointer = (event) => {
          const target = event.target
          if (surfaceRef.current?.contains(target) || cellRef.current?.contains(target)) return
          setOpen(false)
        }
        document.addEventListener('keydown', onKey, true)
        document.addEventListener('pointerdown', onPointer, true)
        return () => {
          document.removeEventListener('keydown', onKey, true)
          document.removeEventListener('pointerdown', onPointer, true)
        }
      }, [open])

      if (state === undefined || state === null || typeof state !== 'object') return null
      const available = Array.isArray(state.available) ? state.available : []
      if (available.length === 0) return null
      const t = props.t
      const disabled = pending || props.locked === true
      const selected = Array.isArray(state.selected) ? state.selected : undefined
      // Fields are OFF by default: only a pin turns them on, and the `all`
      // token (or a pin covering every name) means everything on.
      const isOn = (name) => selected !== undefined && (selected.includes('all') || selected.includes(name))
      const onCount = available.filter((field) => isOn(field.name)).length
      const coversAll = selected !== undefined && (selected.includes('all') || onCount === available.length)

      const run = (arg) => {
        setPending(true)
        const allow = arg === 'on' ? ['all'] : arg === 'off' ? [] : splitList(arg)
        void postSelection(props.sessionId, allow).then((next) => {
          setState(next)
        }, (error) => {
          props.reportFailure(t('failed', { message: error instanceof Error ? error.message : String(error) }))
        }).finally(() => { setPending(false) })
      }

      const summary = coversAll
        ? t('all')
        : onCount === 0 ? t('off') : available.filter((field) => isOn(field.name)).map((field) => field.name).sort().join(', ')

      const sendSet = (next) => {
        if (next.size === 0) return run('off')
        if (available.length > 0 && available.every((field) => next.has(field.name))) return run('on')
        run([...next].sort().join(','))
      }
      const toggleField = (name, turnOn) => {
        const base = new Set(available.filter((field) => isOn(field.name)).map((field) => field.name))
        if (turnOn) base.add(name)
        else base.delete(name)
        sendSet(base)
      }

      const cell = h('button', {
        type: 'button',
        ref: cellRef,
        className: 'dsh-af-cell',
        disabled,
        'aria-haspopup': 'menu',
        'aria-expanded': open,
        onClick: () => { if (open) { setOpen(false) } else { setOpen(true); refresh() } },
      },
        h('span', { className: 'dsh-af-cell-label' }, t('label')),
        h('span', { className: 'dsh-af-cell-value' }, summary),
        h(ChevronRightIcon, { className: 'dsh-af-cell-chevron' }))

      if (!open) {
        return h('div', { className: 'dsh-af-block' }, h('style', null, CSS), cell)
      }

      const rows = []
      rows.push({ key: 'all', label: t('all'), detail: t('allDetail'), state: coversAll ? 'on' : onCount === 0 ? 'off' : 'mixed', toggle: () => run('on') })
      rows.push({ key: 'off', label: t('off'), detail: t('offDetail'), state: onCount === 0 ? 'on' : 'off', toggle: () => run('off') })
      for (const field of available) {
        rows.push({
          key: field.name,
          label: field.name,
          detail: Array.isArray(field.models) && field.models.length > 0
            ? t('modelsDetail', { models: field.models.join(', ') })
            : t('anyModel'),
          state: isOn(field.name) ? 'on' : 'off',
          toggle: () => toggleField(field.name, !isOn(field.name)),
        })
      }
      // The surface renders INSIDE the menu's DOM tree (like the shell's own
      // submenu lists, not a body portal): the parent menu then sees clicks
      // on it as inside itself and stays open, while position:fixed + CSS
      // anchoring still place it as a separate window above the rows.
      const window_ = h('div', { ref: surfaceRef, className: 'dsh-af-surface', role: 'menu', 'aria-label': t('label') },
        h('div', { className: 'dsh-af-pane' },
          rows.map((row) => h('button', {
            type: 'button',
            key: row.key,
            role: 'menuitemcheckbox',
            'aria-checked': row.state === 'on' ? true : row.state === 'mixed' ? 'mixed' : false,
            className: 'dsh-af-option',
            disabled,
            onClick: row.toggle,
          },
            h('span', { className: 'dsh-af-option-copy' },
              h('span', { className: 'dsh-af-option-name' }, row.label),
              row.detail === undefined ? null : h('span', { className: 'dsh-af-option-detail' }, row.detail)),
            row.state === 'on' ? h('span', { className: 'dsh-af-check' }, h(CheckIcon)) : null))))
      return h('div', { className: 'dsh-af-block' }, h('style', null, CSS), cell, window_)
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, dictionaries), 'additions-field: dictionaries')
        // The model-menu cell: reads and writes the per-chat selection over
        // this plugin's API routes (same-origin, the page's credentials) —
        // real time for the next request, invisible to the conversation.
        try {
          ctx.slots.inject('conversation.input.model.options', () => ctx.slots.register({
            name: 'conversation.input.model.options',
            id: 'dsh-additions-field',
            locale: NS,
          }, FieldsMenuCell))
        } catch (error) {
          console.error('dsh-additions-field: model-menu registration failed', error)
        }
        // The row's configuration page in Plugins, keyed `<package>#<row id>`
        // as this bundle's patch declares the row. The page owner supplies
        // the Host-backed form (values plus revision-fenced writes), so the
        // fields list is edited as ordinary Config values.
        try {
          ctx.slots.inject('plugins.row.config', () => ctx.slots.register({
            name: 'plugins.row.config',
            key: `${PACKAGE_NAME}#additions-field`,
            locale: NS,
          }, SettingsPage))
        } catch (error) {
          console.error('dsh-additions-field: row configuration registration failed', error)
        }
        // The same page as a Settings section: `sidebar.settings` declares
        // that slot at boot, so the page stays reachable even on a page that
        // never opened the Plugins tab. This owner passes no form, so the
        // plugin reads its own from the settings service; the service is
        // resolved lazily, so registration never waits for the lazy settings
        // module to load.
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'additions-field',
          order: 26,
          label: () => ctx.locale.bind(NS)('sectionLabel'),
          locale: NS,
          inject: () => ({
            resolveForm: () => {
              const forms = typeof ctx.get === 'function' ? ctx.get('configForms') : undefined
              return typeof forms?.get === 'function' ? forms.get(SETTINGS_NS) : undefined
            },
          }),
        }, SettingsPage))
      },
    }
  },
})
