/**
 * Session lineage graph (subagents vs independent forks) and empty-session detection.
 *
 * Adapted from TOBYCAI/dsh-sessions-manager's lineage invariants:
 *   - Subagents (`origin === 'subagent'` with `parentSession`) belong to their parent's
 *     lifecycle and should be cleaned up together to prevent orphan directories on disk.
 *   - Forked branches (`isSeeded === true` with `origin !== 'subagent'`) are independent
 *     user conversations and are NEVER cascade-deleted when deleting the source session.
 */

const LIFECYCLE_NOISE_TYPES = new Set([
  'session',
  'session/header',
  'session/title',
  'session/cwd',
  'session/mode',
  'session/permissions',
  'agent-preset/selected',
  'model/selected',
  'model-selection/updated',
  'permission/preset',
  'permission/updated',
  'workspace/attached',
  'subagent/descriptor',
  'system/context',
  'system/instructions',
])

/**
 * Determine whether a persisted session header represents a subagent session.
 */
export function isSubagentHeader(header) {
  if (!header || typeof header !== 'object') return false
  if (header.origin === 'subagent') return true
  if (header.origin || header.isSeeded === true) return false
  if (Number.isInteger(header.delegationDepth) && header.delegationDepth > 0) return true
  return false
}

/**
 * Determine whether a persisted session header represents an independent fork branch.
 */
export function isForkHeader(header) {
  if (!header || typeof header !== 'object') return false
  if (isSubagentHeader(header)) return false
  return Boolean(header.parentSession && (header.isSeeded === true || header.origin === 'fork'))
}

/**
 * Build a map from parentSessionId -> direct subagent child sessionIds.
 */
export function buildSubagentChildrenMap(entries) {
  const childrenByParent = new Map()
  for (const entry of entries || []) {
    const header = entry?.header || entry
    if (!header || !header.id) continue
    if (!isSubagentHeader(header)) continue
    const parentId = typeof header.parentSession === 'string' && header.parentSession.trim()
      ? header.parentSession.trim()
      : null
    if (!parentId || parentId === String(header.id)) continue
    let list = childrenByParent.get(parentId)
    if (!list) {
      list = []
      childrenByParent.set(parentId, list)
    }
    list.push(String(header.id))
  }
  return childrenByParent
}

/**
 * Collect all descendant subagent session IDs spawned by `rootIds` (BFS, cycle-safe).
 * Returns IDs in child-first (bottom-up) deletion order, excluding `rootIds` themselves.
 */
export function collectDescendantSubagents(rootIds, entries, limit = Infinity) {
  const childrenMap = entries instanceof Map ? entries : buildSubagentChildrenMap(entries)
  const rootSet = new Set((rootIds || []).map(String))
  const visited = new Set(rootSet)
  const queue = [...rootSet]
  const descendants = []

  for (let i = 0; i < queue.length && descendants.length < limit; i++) {
    const current = queue[i]
    const kids = childrenMap.get(current)
    if (!kids) continue
    for (const childId of kids) {
      if (visited.has(childId)) continue
      visited.add(childId)
      descendants.push(childId)
      if (descendants.length >= limit) break
      queue.push(childId)
    }
  }

  // Deepest subagents first so parents are always deleted after their children.
  return descendants.reverse()
}

function isInjectedInboxMessage(msg) {
  if (!msg || typeof msg !== 'object') return false
  if (msg.role === 'system') return true
  if (msg.synthetic === true || msg.injected === true) return true
  return false
}

/**
 * Conservative noise-event predicate: when unsure, treat an event as real content
 * so we never misclassify a meaningful session as empty.
 */
export function isNoiseEvent(event) {
  const type = typeof event === 'string'
    ? event
    : event && typeof event === 'object' ? event.type : null
  if (typeof type !== 'string') return false
  if (LIFECYCLE_NOISE_TYPES.has(type)) return true
  if (type !== 'agent/inbox/spliced') return false
  const data = event && typeof event === 'object' ? event.data : null
  if (!data || typeof data !== 'object') return false
  const removed = Number(data.removedCount)
  if (Number.isFinite(removed) && removed > 0) return false
  if (!Array.isArray(data.inserted)) return false
  if (data.inserted.length === 0) return true
  return data.inserted.every(isInjectedInboxMessage)
}

/**
 * Determine if a session's event list has zero substantive user/assistant content.
 */
export function isEmptySessionEvents(events) {
  if (!Array.isArray(events)) return false
  for (const ev of events) {
    if (!isNoiseEvent(ev)) return false
  }
  return true
}

/**
 * Fast conservative heuristic using snapshot metadata before full event inspection:
 * - eventCount === 0 => definitely empty
 * - eventCount === 1 and not seeded => likely empty (only header/setup), eligible for inspection
 */
export function isLikelyEmptySnapshot(entry) {
  if (!entry || typeof entry !== 'object') return false
  const header = entry.header || {}
  if (header.isSeeded === true) return false
  const count = entry.eventCount
  if (Number.isSafeInteger(count)) {
    return count === 0
  }
  return false
}

/**
 * Extract the best human-readable title from header / cached title / events.
 */
export function extractTitle(header, events) {
  if (Array.isArray(events)) {
    for (let i = events.length - 1; i >= 0; i -= 1) {
      const ev = events[i]
      if (ev?.type === 'session/title') {
        const title = ev.data?.title ?? ev.title
        if (typeof title === 'string' && title.trim()) return title.trim()
      }
    }
  }
  if (typeof header?.title === 'string' && header.title.trim()) {
    return header.title.trim()
  }
  return null
}
