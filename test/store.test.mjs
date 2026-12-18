import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSessionSelectionStore } from '../store.js'

test('an empty store reads undefined for every session (the off default)', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'af-store-'))
  try {
    const store = createSessionSelectionStore({ file: join(dir, 'store.json') })
    await store.load()
    assert.equal(store.read('s1'), undefined)
    assert.equal(store.size, 0)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('write and read round-trip a pin, and undefined clears it', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'af-store-'))
  try {
    const file = join(dir, 'store.json')
    const store = createSessionSelectionStore({ file })
    await store.load()
    await store.write('s1', ['all'])
    assert.deepEqual(store.read('s1'), ['all'])
    await store.write('s1', [])
    assert.deepEqual(store.read('s1'), [])
    await store.write('s1', undefined)
    assert.equal(store.read('s1'), undefined)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('pins persist to the file and reload into a fresh store', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'af-store-'))
  try {
    const file = join(dir, 'store.json')
    const first = createSessionSelectionStore({ file })
    await first.load()
    await first.write('s1', ['vllm_xargs'])
    await first.write('s2', [])
    const raw = JSON.parse(await readFile(file, 'utf8'))
    assert.equal(raw.version, 1)
    assert.deepEqual(raw.sessions.s1.selection, ['vllm_xargs'])
    const second = createSessionSelectionStore({ file })
    await second.load()
    assert.deepEqual(second.read('s1'), ['vllm_xargs'])
    assert.deepEqual(second.read('s2'), [])
    assert.equal(second.read('s3'), undefined)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('a corrupt or missing store file starts empty, never throws', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'af-store-'))
  try {
    const file = join(dir, 'store.json')
    await writeFile(file, '{not json', 'utf8')
    const store = createSessionSelectionStore({ file })
    await store.load()
    assert.equal(store.size, 0)
    await store.write('s1', ['a'])
    assert.deepEqual(store.read('s1'), ['a'])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('malformed entries in the file are dropped on load', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'af-store-'))
  try {
    const file = join(dir, 'store.json')
    await writeFile(file, JSON.stringify({
      version: 1,
      sessions: {
        good: { selection: ['a'], at: 1 },
        badShape: { selection: 'not an array' },
        badNames: { selection: ['a', 4] },
        '': { selection: ['a'] },
      },
    }), 'utf8')
    const store = createSessionSelectionStore({ file })
    await store.load()
    assert.equal(store.size, 1)
    assert.deepEqual(store.read('good'), ['a'])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('the store prunes to its session cap, keeping the most recently written', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'af-store-'))
  try {
    const file = join(dir, 'store.json')
    const store = createSessionSelectionStore({ file, maxSessions: 3 })
    await store.load()
    await store.write('s1', ['a'])
    await store.write('s2', ['a'])
    await store.write('s3', ['a'])
    await store.write('s4', ['a'])
    await store.write('s1', ['b'])
    const fresh = createSessionSelectionStore({ file })
    await fresh.load()
    assert.equal(fresh.size, 3)
    assert.deepEqual(fresh.read('s1'), ['b'])
    assert.deepEqual(fresh.read('s4'), ['a'])
    assert.equal(fresh.read('s2'), undefined)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
