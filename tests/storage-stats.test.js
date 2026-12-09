import test from 'node:test'
import assert from 'node:assert/strict'
import { aggregateStorage, filterCleanupSessions, formatBytes, UNGROUPED_KEY } from '../src/storage-stats.js'

test('formatBytes formats bytes cleanly across magnitudes', () => {
  assert.equal(formatBytes(0), '0 B')
  assert.equal(formatBytes(512), '512 B')
  assert.equal(formatBytes(1536), '1.50 KB')
  assert.equal(formatBytes(15 * 1024 * 1024), '15.0 MB')
  assert.equal(formatBytes(2.5 * 1024 * 1024 * 1024), '2.50 GB')
})

test('aggregateStorage rolls up per-workspace bytes, stale, empty, archived, and subagent counts', () => {
  const now = Date.parse('2026-12-03T00:00:00Z')
  const old = now - 45 * 24 * 60 * 60 * 1000
  const recent = now - 2 * 24 * 60 * 60 * 1000

  const items = [
    { sessionId: 'a', title: 'Big Old', workspacePath: 'D:/work/app', workspaceTitle: 'app', sizeBytes: 5_000_000, totalSizeBytes: 6_000_000, lastActiveMs: old, isSubagent: false, isEmpty: false, archived: false },
    { sessionId: 'a-sub', title: null, workspacePath: 'D:/work/app', workspaceTitle: 'app', sizeBytes: 1_000_000, totalSizeBytes: 1_000_000, lastActiveMs: old, isSubagent: true, isEmpty: false, archived: false },
    { sessionId: 'b', title: 'Empty One', workspacePath: null, workspaceTitle: null, sizeBytes: 500, totalSizeBytes: 500, lastActiveMs: recent, isSubagent: false, isEmpty: true, archived: true },
  ]

  const summary = aggregateStorage(items, { staleDays: 30, nowMs: now })
  assert.equal(summary.totalBytes, 6_000_500)
  assert.equal(summary.sessionCount, 3)
  assert.equal(summary.topLevelCount, 2)
  assert.equal(summary.subagentCount, 1)
  assert.equal(summary.staleCount, 1)
  assert.equal(summary.emptyCount, 1)
  assert.equal(summary.archivedCount, 1)
  assert.equal(summary.workspaces[0].path, 'D:/work/app')
  assert.equal(summary.workspaces[1].key, UNGROUPED_KEY)

  const staleOnly = filterCleanupSessions(items, { filter: 'stale', staleDays: 30, nowMs: now })
  assert.deepEqual(staleOnly.map((x) => x.sessionId), ['a'])

  const emptyOnly = filterCleanupSessions(items, { filter: 'empty', nowMs: now })
  assert.deepEqual(emptyOnly.map((x) => x.sessionId), ['b'])

  const largeOnly = filterCleanupSessions(items, { filter: 'large', nowMs: now })
  assert.deepEqual(largeOnly.map((x) => x.sessionId), ['a'])
})
