import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  COMMAND_NAME, PROJECTION_KEY, ALL_TOKEN, parseCommandInput, resolveSelection,
  createAdditionsFieldProjection,
} from '../projection.js'

const commandRun = (seq, args) => ({
  type: 'command/run',
  seq,
  data: { name: COMMAND_NAME, args, commandId: `c${seq}` },
})

test('parseCommandInput: empty is status, on/all pins every field, off empties, lists set', () => {
  assert.deepEqual(parseCommandInput(''), { kind: 'status' })
  assert.deepEqual(parseCommandInput('   '), { kind: 'status' })
  assert.deepEqual(parseCommandInput('on'), { kind: 'set', names: [ALL_TOKEN] })
  assert.deepEqual(parseCommandInput('ALL'), { kind: 'set', names: [ALL_TOKEN] })
  assert.deepEqual(parseCommandInput('off'), { kind: 'set', names: [] })
  assert.deepEqual(parseCommandInput('a,b'), { kind: 'set', names: ['a', 'b'] })
  assert.deepEqual(parseCommandInput(' b , a ,b'), { kind: 'set', names: ['a', 'b'] })
  assert.deepEqual(parseCommandInput('has space'), { kind: 'invalid', argument: 'has space' })
  assert.deepEqual(parseCommandInput('2fast'), { kind: 'invalid', argument: '2fast' })
})

const fold = (state, event) => {
  const unit = createAdditionsFieldProjection({ fields: () => [
    { name: 'vllm_xargs', models: [] },
    { name: 'vendor_beta', models: [] },
  ] })
  return unit.apply(state, event)
}
const initState = () => ({ sessionId: 's1', inheritedEventCount: 0 })

test('the fold pins a comma list and normalizes it', () => {
  let state = initState()
  state = fold(state, commandRun(1, 'vendor_beta, vllm_xargs'))
  assert.deepEqual(state.selection, ['vendor_beta', 'vllm_xargs'])
})

test('the fold pins ["all"] on "on" and [] on "off"', () => {
  let state = initState()
  state = fold(state, commandRun(1, 'on'))
  assert.deepEqual(state.selection, [ALL_TOKEN])
  state = fold(state, commandRun(2, 'off'))
  assert.deepEqual(state.selection, [])
  state = fold(state, commandRun(3, 'vllm_xargs'))
  assert.deepEqual(state.selection, ['vllm_xargs'])
})

test('an unpinned state stays unpinned — fields are off by default', () => {
  const state = initState()
  assert.equal(state.selection, undefined)
})

test('the fold ignores unknown names entirely, so a typo never destroys a pin', () => {
  let state = initState()
  state = fold(state, commandRun(1, 'vllm_xargs'))
  state = fold(state, commandRun(2, 'typo_name'))
  assert.deepEqual(state.selection, ['vllm_xargs'])
  // an all-unknown list leaves an unpinned state unpinned too
  const fresh = fold(initState(), commandRun(1, 'typo_name'))
  assert.equal(fresh.selection, undefined)
})

test('the fold drops names deleted from the configuration but keeps the rest', () => {
  let state = initState()
  state = fold(state, commandRun(1, 'vllm_xargs,vendor_beta'))
  // vendor_beta is removed from the configuration; only it drops from the pin
  const narrowed = createAdditionsFieldProjection({ fields: () => [{ name: 'vllm_xargs', models: [] }] })
  state = narrowed.apply(state, commandRun(2, 'vllm_xargs,vendor_beta'))
  assert.deepEqual(state.selection, ['vllm_xargs'])
})

test('the fold ignores other commands and non-command events', () => {
  let state = initState()
  state = fold(state, { type: 'command/run', seq: 1, data: { name: 'compact', args: '' } })
  state = fold(state, { type: 'user/message', seq: 2, data: {} })
  assert.equal(state.selection, undefined)
})

test('the fold ignores a forked-in prefix below inheritedEventCount', () => {
  const state = { sessionId: 'fork', inheritedEventCount: 5, selection: undefined }
  const after = fold(state, commandRun(3, 'on'))
  assert.equal(after.selection, undefined)
})

test('repeating the same pin allocates nothing new', () => {
  let state = initState()
  state = fold(state, commandRun(1, 'vllm_xargs'))
  const again = fold(state, commandRun(2, 'vllm_xargs'))
  assert.equal(again, state)
})

test('resolveSelection: no pin means nothing on (the default)', () => {
  assert.deepEqual([...resolveSelection(undefined, ['a', 'b'])], [])
})

test('resolveSelection: the all token enables every configured name', () => {
  assert.deepEqual([...resolveSelection([ALL_TOKEN], ['a', 'b'])].sort(), ['a', 'b'])
  // later-configured fields are covered too — the token, not the list, is pinned
  assert.deepEqual([...resolveSelection([ALL_TOKEN], ['a', 'c'])].sort(), ['a', 'c'])
})

test('resolveSelection: a name list intersects the configured names', () => {
  assert.deepEqual([...resolveSelection(['a', 'ghost'], ['a', 'b'])], ['a'])
  assert.deepEqual([...resolveSelection([], ['a', 'b'])], [])
})

test('the wire view carries live configuration and the raw pin', () => {
  const unit = createAdditionsFieldProjection({
    fields: () => [{ name: 'vllm_xargs', models: ['deepseek'] }],
  })
  const unpinned = unit.wire.view({ sessionId: 's1', inheritedEventCount: 0 })
  assert.deepEqual(unpinned.available, [{ name: 'vllm_xargs', models: ['deepseek'] }])
  assert.equal(unpinned.selected, undefined)
  const pinned = unit.wire.view({ sessionId: 's1', inheritedEventCount: 0, selection: [ALL_TOKEN] })
  assert.deepEqual(pinned.selected, [ALL_TOKEN])
  // the view follows configuration changes live
  const reconfigured = createAdditionsFieldProjection({
    fields: () => [{ name: 'other', models: [] }],
  })
  assert.deepEqual(reconfigured.wire.view({ sessionId: 's1', inheritedEventCount: 0 }).available, [{ name: 'other', models: [] }])
})

test('the unit declares the documented key, version, and no summary', () => {
  const unit = createAdditionsFieldProjection({ fields: () => [] })
  assert.equal(unit.key, PROJECTION_KEY)
  assert.equal(unit.stateVersion, 2)
  assert.equal(unit.wire.summary, false)
  const state = unit.init({ id: 's9' }, 3)
  assert.deepEqual(state, { sessionId: 's9', inheritedEventCount: 3 })
})
