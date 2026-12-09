/**
 * Pure storage usage aggregation and session cleanup filtering.
 *
 * Adapted from TOBYCAI/dsh-sessions-manager's storage stats model, tailored for
 * the Settings cleanup panel (largest sessions, stale sessions, empty sessions).
 */

export const UNGROUPED_KEY = '__ungrouped__'

function isFiniteBytes(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

export function formatBytes(bytes) {
  if (!isFiniteBytes(bytes)) return '0 B'
  if (bytes < 1024) return `${Math.round(bytes)} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let val = bytes / 1024
  let idx = 0
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024
    idx += 1
  }
  return `${val >= 100 ? val.toFixed(0) : val >= 10 ? val.toFixed(1) : val.toFixed(2)} ${units[idx]}`
}

/**
 * Aggregate disk usage across sessions and per workspace.
 */
export function aggregateStorage(items, options = {}) {
  const topN = Number.isInteger(options.topN) && options.topN > 0 ? options.topN : 10
  const staleDays = Number.isInteger(options.staleDays) && options.staleDays > 0 ? options.staleDays : 30
  const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now()
  const staleCutoffMs = nowMs - staleDays * 24 * 60 * 60 * 1000

  const buckets = new Map()
  const sized = []
  let totalBytes = 0
  let totalCount = 0
  let subagentCount = 0
  let emptyCount = 0
  let staleCount = 0
  let archivedCount = 0

  for (const item of items || []) {
    if (!item || !item.sessionId) continue
    totalCount += 1
    if (item.isSubagent) subagentCount += 1
    if (item.isEmpty) emptyCount += 1
    if (item.archived) archivedCount += 1
    const lastActiveMs = Number(item.lastActiveMs || 0)
    if (!item.isSubagent && lastActiveMs > 0 && lastActiveMs < staleCutoffMs) {
      staleCount += 1
    }

    const bytes = isFiniteBytes(item.sizeBytes) ? item.sizeBytes : 0
    totalBytes += bytes

    const wsPath = item.workspacePath ? String(item.workspacePath) : null
    const key = item.workspaceKey || wsPath || UNGROUPED_KEY
    const isUngrouped = key === UNGROUPED_KEY
    let bucket = buckets.get(key)
    if (!bucket) {
      bucket = {
        key,
        path: isUngrouped ? null : wsPath,
        title: isUngrouped ? null : (item.workspaceTitle ? String(item.workspaceTitle) : null),
        bytes: 0,
        sessions: 0,
      }
      buckets.set(key, bucket)
    }
    bucket.bytes += bytes
    bucket.sessions += 1

    if (!item.isSubagent && bytes > 0) {
      sized.push({
        sessionId: String(item.sessionId),
        title: item.title || null,
        workspacePath: wsPath,
        workspaceTitle: bucket.title,
        sizeBytes: bytes,
      })
    }
  }

  const workspaces = [...buckets.values()]
    .sort((a, b) => (b.bytes - a.bytes) || (b.sessions - a.sessions) || a.key.localeCompare(b.key))
    .map((b) => ({ ...b, share: totalBytes > 0 ? b.bytes / totalBytes : 0 }))

  const top = sized
    .sort((a, b) => (b.sizeBytes - a.sizeBytes) || a.sessionId.localeCompare(b.sessionId))
    .slice(0, topN)

  return {
    totalBytes,
    sessionCount: totalCount,
    topLevelCount: totalCount - subagentCount,
    subagentCount,
    emptyCount,
    staleCount,
    archivedCount,
    staleDays,
    workspaces,
    top,
  }
}

/**
 * Filter and sort top-level sessions for the Settings cleanup table.
 */
export function filterCleanupSessions(items, criteria = {}) {
  const {
    filter = 'all', // 'all' | 'stale' | 'empty' | 'archived' | 'large'
    staleDays = 30,
    workspaceKey = 'all',
    search = '',
    sortBy = 'size', // 'size' | 'oldest' | 'newest' | 'title'
    nowMs = Date.now(),
  } = criteria

  const staleCutoffMs = nowMs - staleDays * 24 * 60 * 60 * 1000
  const needle = String(search || '').trim().toLowerCase()

  const filtered = (items || []).filter((item) => {
    if (!item || !item.sessionId || item.isSubagent) return false
    if (workspaceKey !== 'all') {
      const key = item.workspaceKey || item.workspacePath || UNGROUPED_KEY
      if (key !== workspaceKey) return false
    }
    if (filter === 'stale') {
      const ts = Number(item.lastActiveMs || 0)
      if (!(ts > 0 && ts < staleCutoffMs)) return false
    } else if (filter === 'empty') {
      if (!item.isEmpty) return false
    } else if (filter === 'archived') {
      if (!item.archived) return false
    } else if (filter === 'large') {
      if (!isFiniteBytes(item.totalSizeBytes ?? item.sizeBytes) || (item.totalSizeBytes ?? item.sizeBytes) < 1024 * 1024) {
        return false
      }
    }
    if (needle) {
      const hay = `${item.title || ''} ${item.sessionId} ${item.workspaceTitle || ''} ${item.workspacePath || ''}`.toLowerCase()
      if (!hay.includes(needle)) return false
    }
    return true
  })

  filtered.sort((a, b) => {
    if (sortBy === 'oldest') {
      return (Number(a.lastActiveMs || 0) - Number(b.lastActiveMs || 0)) || a.sessionId.localeCompare(b.sessionId)
    }
    if (sortBy === 'newest') {
      return (Number(b.lastActiveMs || 0) - Number(a.lastActiveMs || 0)) || a.sessionId.localeCompare(b.sessionId)
    }
    if (sortBy === 'title') {
      return String(a.title || a.sessionId).localeCompare(String(b.title || b.sessionId))
    }
    // Default: largest disk usage first
    const sa = Number(a.totalSizeBytes ?? a.sizeBytes ?? 0)
    const sb = Number(b.totalSizeBytes ?? b.sizeBytes ?? 0)
    return (sb - sa) || (Number(b.lastActiveMs || 0) - Number(a.lastActiveMs || 0))
  })

  return filtered
}
