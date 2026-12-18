import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  normalizeField, normalizeFields, fieldMatchesModel, normalizeEndpoints,
  isCompletionsUrl, mergeFieldsIntoBody, RESERVED_BODY_KEYS,
} from '../fields.js'

test('normalizeField accepts a well-formed entry and parses its value', () => {
  const result = normalizeField({ name: 'vllm_xargs', value: '{"abliterate": 1}', models: ['deepseek-v4.1'] })
  assert.equal(result.ok, true)
  assert.deepEqual(result.field.value, { abliterate: 1 })
  assert.deepEqual(result.field.models, ['deepseek-v4.1'])
})

test('normalizeField rejects empty, invalid, and reserved names', () => {
  assert.equal(normalizeField({ name: '', value: '1' }).ok, false)
  assert.equal(normalizeField({ name: '2fast', value: '1' }).ok, false)
  assert.equal(normalizeField({ name: 'has space', value: '1' }).ok, false)
  for (const reserved of ['model', 'messages', 'stream', 'temperature']) {
    assert.equal(normalizeField({ name: reserved, value: '1' }).ok, false, reserved)
  }
})

test('normalizeField rejects values that are not JSON', () => {
  const result = normalizeField({ name: 'x', value: '{not json' })
  assert.equal(result.ok, false)
  assert.match(result.error, /not valid JSON/)
})

test('normalizeField trims model patterns and drops empties and duplicates', () => {
  const result = normalizeField({ name: 'x', value: 'null', models: [' a ', '', 'a', 'b'] })
  assert.equal(result.ok, true)
  assert.deepEqual(result.field.models, ['a', 'b'])
})

test('normalizeFields keeps valid entries, drops duplicates, reports problems', () => {
  const { fields, problems } = normalizeFields([
    { name: 'a', value: '1' },
    { name: 'a', value: '2' },
    { name: 'bad name', value: '3' },
    { name: 'b', value: '4' },
  ])
  assert.deepEqual(fields.map((field) => field.name), ['a', 'b'])
  assert.equal(problems.length, 2)
})

test('fieldMatchesModel: empty patterns match every model; patterns are case-insensitive substrings', () => {
  const every = { name: 'x', value: 1, models: [] }
  const targeted = { name: 'x', value: 1, models: ['DeepSeek-V4.1'] }
  assert.equal(fieldMatchesModel(every, 'anything'), true)
  assert.equal(fieldMatchesModel(every, ''), true)
  assert.equal(fieldMatchesModel(targeted, 'deepseek-v4.1-flash'), true)
  assert.equal(fieldMatchesModel(targeted, 'DeepSeek-V4.1'), true)
  assert.equal(fieldMatchesModel(targeted, 'glm-5.3'), false)
})

test('normalizeEndpoints trims, dedupes, and drops non-strings', () => {
  assert.deepEqual(normalizeEndpoints([' a ', '', 'a', 'b', 4, null]), ['a', 'b'])
  assert.deepEqual(normalizeEndpoints(undefined), [])
})

test('isCompletionsUrl matches completions paths and honors narrowing', () => {
  assert.equal(isCompletionsUrl('http://llm.example.com/v1/chat/completions', [], undefined), true)
  assert.equal(isCompletionsUrl('http://llm.example.com/chat/completions', [], undefined), true)
  assert.equal(isCompletionsUrl('http://llm.example.com/v1/completions', [], undefined), true)
  assert.equal(isCompletionsUrl('http://llm.example.com/v1/models', [], undefined), false)
  assert.equal(isCompletionsUrl('http://llm.example.com/api', [], undefined), false)
  assert.equal(isCompletionsUrl('ftp://llm.example.com/v1/chat/completions', [], undefined), false)
  assert.equal(isCompletionsUrl('not a url', [], undefined), false)
})

test('isCompletionsUrl skips the harness origin', () => {
  assert.equal(isCompletionsUrl('http://0.0.0.0:3080/api/skill-manager/state', [], 'http://0.0.0.0:3080'), false)
  assert.equal(isCompletionsUrl('http://llm.example.com/v1/chat/completions', [], 'http://0.0.0.0:3080'), true)
})

test('isCompletionsUrl requires a configured substring when endpoints are set', () => {
  const endpoints = ['llm.example.com']
  assert.equal(isCompletionsUrl('https://llm.example.com/v1/chat/completions', endpoints, undefined), true)
  assert.equal(isCompletionsUrl('https://other.example.com/v1/chat/completions', endpoints, undefined), false)
})

test('mergeFieldsIntoBody: no pin means every matching field', () => {
  const fields = [
    { name: 'vllm_xargs', value: { abliterate: 1 }, models: [] },
    { name: 'vendor_beta', value: true, models: ['deepseek'] },
  ]
  const { merged, injected } = mergeFieldsIntoBody({ fields, selection: undefined, model: 'deepseek-v4.1-flash', body: { model: 'deepseek-v4.1-flash', messages: [] } })
  assert.deepEqual(injected, ['vllm_xargs', 'vendor_beta'])
  assert.deepEqual(merged.vllm_xargs, { abliterate: 1 })
  assert.equal(merged.vendor_beta, true)
  assert.equal(merged.model, 'deepseek-v4.1-flash')
})

test('mergeFieldsIntoBody: a pin restricts, model targeting filters', () => {
  const fields = [
    { name: 'vllm_xargs', value: { a: 1 }, models: [] },
    { name: 'vendor_beta', value: true, models: ['deepseek'] },
  ]
  const offTarget = mergeFieldsIntoBody({ fields, selection: undefined, model: 'glm-5.3', body: { model: 'glm-5.3' } })
  assert.deepEqual(offTarget.injected, ['vllm_xargs'])
  const pinned = mergeFieldsIntoBody({ fields, selection: ['vendor_beta'], model: 'deepseek-v4.1-flash', body: { model: 'deepseek-v4.1-flash' } })
  assert.deepEqual(pinned.injected, ['vendor_beta'])
  const nonePinned = mergeFieldsIntoBody({ fields, selection: [], model: 'deepseek-v4.1-flash', body: { model: 'deepseek-v4.1-flash' } })
  assert.equal(nonePinned.merged, undefined)
})

test('mergeFieldsIntoBody never overrides a key the body already owns', () => {
  const fields = [{ name: 'vllm_xargs', value: { a: 1 }, models: [] }]
  const { merged, injected, skipped } = mergeFieldsIntoBody({
    fields, selection: undefined, model: 'm',
    body: { model: 'm', vllm_xargs: { existing: true } },
  })
  assert.equal(merged, undefined)
  assert.deepEqual(injected, [])
  assert.equal(skipped[0].reason, 'key already in the request body')
})

test('mergeFieldsIntoBody ignores non-object bodies', () => {
  const fields = [{ name: 'x', value: 1, models: [] }]
  assert.equal(mergeFieldsIntoBody({ fields, selection: undefined, model: 'm', body: 'text' }).merged, undefined)
  assert.equal(mergeFieldsIntoBody({ fields, selection: undefined, model: 'm', body: [1, 2] }).merged, undefined)
})

test('RESERVED_BODY_KEYS covers the keys the OpenAI body owns', () => {
  for (const key of ['model', 'messages', 'stream', 'tools', 'temperature', 'max_tokens']) {
    assert.equal(RESERVED_BODY_KEYS.has(key), true, key)
  }
})
