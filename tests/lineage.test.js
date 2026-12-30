import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildSubagentChildrenMap,
  collectDescendantSubagents,
  extractTitle,
  isEmptySessionEvents,
  isForkHeader,
  isSubagentHeader,
} from '../src/lineage.js'

test('subagent vs fork classification never confuses independent forks with subagents', () => {
  const parent = { id: 'p1', createdAt: '2026-10-01T00:00:00Z' }
  const sub = { id: 's1', origin: 'subagent', parentSession: 'p1', delegationDepth: 1 }
  const nestedSub = { id: 's2', origin: 'subagent', parentSession: 's1', delegationDepth: 2 }
  const fork = { id: 'f1', parentSession: 'p1', isSeeded: true }
  const forkSub = { id: 'fs1', origin: 'subagent', parentSession: 'f1', delegationDepth: 1 }

  assert.equal(isSubagentHeader(parent), false)
  assert.equal(isSubagentHeader(sub), true)
  assert.equal(isSubagentHeader(nestedSub), true)
  assert.equal(isSubagentHeader(fork), false)
  assert.equal(isForkHeader(fork), true)
  assert.equal(isForkHeader(sub), false)

  const entries = [parent, sub, nestedSub, fork, forkSub].map((header) => ({ header }))
  const cascaded = collectDescendantSubagents(['p1'], entries)

  // Deepest child first: s2 before s1; fork f1 and forkSub fs1 are strictly excluded.
  assert.deepEqual(cascaded, ['s2', 's1'])
})

test('collectDescendantSubagents is cycle-safe', () => {
  const entries = [
    { header: { id: 'a', origin: 'subagent', parentSession: 'b' } },
    { header: { id: 'b', origin: 'subagent', parentSession: 'a' } },
  ]
  const result = collectDescendantSubagents(['a'], entries)
  assert.deepEqual(result, ['b'])
})

test('reusable index has no 500-child cutoff and excludes independent side conversations', () => {
  const entries = Array.from({ length: 620 }, (_, i) => ({ id: `s${i}`, origin: 'subagent', parentSession: 'p' }))
  entries.push({ id: 'side', origin: 'side', delegationDepth: 1, parentSession: 'p' })
  const index = buildSubagentChildrenMap(entries)
  const result = collectDescendantSubagents(['p'], index)
  assert.equal(result.length, 620)
  assert.deepEqual(result, collectDescendantSubagents(['p'], entries))
  assert.ok(!result.includes('side'))
})

test('isEmptySessionEvents is conservative and preserves any substantive conversation', () => {
  assert.equal(isEmptySessionEvents([]), true)
  assert.equal(isEmptySessionEvents([
    { type: 'session' },
    { type: 'agent-preset/selected' },
    { type: 'model/selected' },
    { type: 'agent/inbox/spliced', data: { removedCount: 0, inserted: [{ role: 'system', synthetic: true }] } },
  ]), true)

  // Real user message or assistant turn => NOT empty.
  assert.equal(isEmptySessionEvents([
    { type: 'session' },
    { type: 'user/message', data: { text: 'hello' } },
  ]), false)

  // Unknown/malformed event => NOT empty (never risk false positive).
  assert.equal(isEmptySessionEvents([{ type: 'custom/unknown' }]), false)
  assert.equal(isEmptySessionEvents([null]), false)
})

test('extractTitle prefers latest session/title event over header title', () => {
  assert.equal(
    extractTitle({ title: 'Old' }, [
      { type: 'session/title', data: { title: 'First' } },
      { type: 'session/title', data: { title: 'Latest Title' } },
    ]),
    'Latest Title',
  )
  assert.equal(extractTitle({ title: 'Header Only' }, []), 'Header Only')
  assert.equal(extractTitle({}, []), null)
})
