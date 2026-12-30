/**
 * Safe, orchestrated DSH session inventory, preview, and deletion engine.
 *
 * Deletion guarantees:
 *   1. Never touches workspace project files or Git worktrees.
 *   2. Checks running activity (`workspace/session-activity` + `agents.get(id)`).
 *      Refuses with 409 SESSION_ACTIVE unless caller explicitly asks to stop active work.
 *   3. Holds a native single-ID deletion reservation where supported (legacy hosts
 *      only support probing write ownership).
 *   4. Verifies target paths via the 3-layer `path-guard`.
 *   5. Atomically stages the session directory outside `sessionPersistence.root` first,
 *      then delivers staged artifacts + projection cache to system Recycle Bin (or
 *      permanent rm). On delivery failure, restores the staged directory automatically.
 *   6. Detaches workspace accounting (`detachSession`, `unarchiveSession`, `unpinSession`)
 *      and verifies disappearance via `sessionPersistence.stat(id)`.
 */

import { readFile, rmdir } from 'node:fs/promises'
import { createJobQueue } from './job-queue.js'
import { randomUUID } from 'node:crypto'
import { createRecoveryStore } from './recovery.js'
import {
  buildSubagentChildrenMap,
  collectDescendantSubagents,
  extractTitle,
  isEmptySessionEvents,
  isForkHeader,
  isLikelyEmptySnapshot,
  isSubagentHeader,
} from './lineage.js'
import {
  buildSessionDirIndex,
  isValidSessionId,
  locateProjectionCacheFile,
  locateSessionArtifacts,
  resolveSessionRoot,
} from './path-guard.js'
import { UNGROUPED_KEY, aggregateStorage } from './storage-stats.js'

const DAY_MS = 24 * 60 * 60 * 1000
const MAX_OLDER_THAN_DAYS = 3650
const byRecent = (a, b) => b.lastActiveMs - a.lastActiveMs || a.sessionId.localeCompare(b.sessionId)

function sameLog(dir, item) {
  const log = dir?.logFiles[0]
  return Boolean(log && dir.sessionDir === item.path && log.name === item.logName &&
    log.size === item.logSize && log.mtimeMs === item.logTime)
}

async function mapLimited(items, fn) {
  const results = []
  for (let i = 0; i < items.length; i += 12) {
    results.push(...await Promise.all(items.slice(i, i + 12).map(fn)))
  }
  return results
}

const BUSY_RETRY_DELAYS_MS = [80, 150, 250, 400, 600, 800]
const STOP_POLL_DELAYS_MS = [100, 200, 350, 500, 700, 900]
const LIVE_IDLE_TIMEOUT_MS = 3000
const CORDIS_ROOT_SYMBOL = Symbol.for('cordis.root')
const CORDIS_EFFECT_SYMBOL = Symbol.for('cordis.effect')
const EMPTY_INSPECT_EVENT_CAP = 8
// Empty session logs are tiny (header + a few setup records, typically <2 KB).
// Avoiding decompression on large historical logs keeps inventory fast across 300+ sessions.
const EMPTY_INSPECT_MAX_BYTES = 4096
const EMPTY_INSPECT_MAX_PER_SCAN = 40

export class CleanerError extends Error {
  constructor(status, code, message, details = undefined) {
    super(message)
    this.name = 'CleanerError'
    this.status = status
    this.code = code
    this.details = details
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function yieldEventLoop() {
  return new Promise((resolve) => setImmediate(resolve))
}

function normalizePathForCompare(raw) {
  if (typeof raw !== 'string') return ''
  let normalized = raw.trim().replace(/\\/g, '/')
  while (normalized.length > 1 && normalized.endsWith('/')) {
    if (normalized.length === 3 && /^[a-zA-Z]:\/$/.test(normalized)) break
    normalized = normalized.slice(0, -1)
  }
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized
}

function pathsEqual(a, b) {
  const na = normalizePathForCompare(a)
  const nb = normalizePathForCompare(b)
  return Boolean(na && nb && na === nb)
}

function validateWorkspaceFilter(filter) {
  if (!filter || typeof filter !== 'object') {
    throw new CleanerError(400, 'INVALID_WORKSPACE_FILTER', 'Workspace filter is required')
  }
  const ungrouped = filter.ungrouped === true
  const workspaceId = typeof filter.workspaceId === 'string' && filter.workspaceId.trim()
    ? filter.workspaceId.trim()
    : null
  const workspacePath = typeof filter.workspacePath === 'string' && filter.workspacePath.trim()
    ? filter.workspacePath.trim()
    : null
  if (!ungrouped && !workspaceId && !workspacePath) {
    throw new CleanerError(400, 'INVALID_WORKSPACE_FILTER', 'Specify ungrouped, workspaceId, or workspacePath')
  }

  const rawDays = filter.olderThanDays
  const olderThanDays = typeof rawDays === 'string' && rawDays.trim() ? Number(rawDays) : rawDays
  if (!Number.isInteger(olderThanDays) || olderThanDays < 0 || olderThanDays > MAX_OLDER_THAN_DAYS) {
    throw new CleanerError(400, 'INVALID_AGE_DAYS', `olderThanDays must be between 0 and ${MAX_OLDER_THAN_DAYS}`)
  }

  return {
    ungrouped,
    workspaceId,
    workspacePath,
    workspaceTitle: typeof filter.workspaceTitle === 'string' && filter.workspaceTitle.trim()
      ? filter.workspaceTitle.trim()
      : null,
    olderThanDays,
    skipPinned: filter.skipPinned !== false,
    includeArchived: filter.includeArchived === true,
    keepRecent: Number.isInteger(filter.keepRecent) && filter.keepRecent >= 0 && filter.keepRecent <= 100 ? filter.keepRecent : 3,
    nowMs: Number.isFinite(filter.nowMs) ? Number(filter.nowMs) : null,
  }
}

function buildWorkspaceIndex(registry) {
  const workspaces = []
  const byId = new Map()
  const byPath = new Map()
  const byNormPath = new Map()
  const bySessionId = new Map()
  let hasExplicitMembership = false
  const archivedSet = new Set()
  const pinnedSet = new Set()

  if (registry) {
    try {
      const wsList = typeof registry.list === 'function' ? registry.list() : []
      for (const ws of wsList || []) {
        if (!ws) continue
        const id = ws.id != null ? String(ws.id) : null
        const rawPath = ws.path || ws?.record?.path || (ws.defaultEnvironmentId && registry.environments?.mainDirectory(ws.defaultEnvironmentId))
        const path = rawPath ? String(rawPath) : null
        const title = ws.title || ws?.record?.title || (path ? path.split(/[\\/]/).filter(Boolean).pop() : null)
        const sessionIds = Array.isArray(ws.sessionIds) ? ws.sessionIds.map(String) : null
        if (sessionIds !== null) hasExplicitMembership = true
        const info = { id, path, title, sessionIds }
        workspaces.push(info)
        if (id) byId.set(id, info)
        if (path) {
          byPath.set(path, info)
          const norm = normalizePathForCompare(path)
          if (norm && !byNormPath.has(norm)) byNormPath.set(norm, info)
        }
        if (sessionIds) {
          for (const sid of sessionIds) {
            if (!bySessionId.has(sid)) bySessionId.set(sid, info)
          }
        }
      }
      for (const id of registry.archivedSessionIds || []) archivedSet.add(String(id))
      for (const id of registry.pinnedSessionIds || []) pinnedSet.add(String(id))
    } catch (err) {
      throw new CleanerError(503, 'WORKSPACE_STATE_UNKNOWN', `无法核对工作区保护状态：${err.message}`)
    }
  }

  function findWorkspace(workspaceId, workspacePath) {
    if (workspaceId && byId.has(workspaceId)) return byId.get(workspaceId)
    if (workspacePath) {
      if (byPath.has(workspacePath)) return byPath.get(workspacePath)
      const norm = normalizePathForCompare(workspacePath)
      if (norm && byNormPath.has(norm)) return byNormPath.get(norm)
    }
    return null
  }

  function resolveForSession(sessionId, cwd) {
    if (hasExplicitMembership) {
      return bySessionId.get(String(sessionId)) || null
    }
    if (cwd) {
      if (byPath.has(cwd)) return byPath.get(cwd)
      const norm = normalizePathForCompare(cwd)
      if (norm && byNormPath.has(norm)) return byNormPath.get(norm)
    }
    return null
  }

  return {
    hasRegistry: Boolean(registry),
    workspaces,
    byId,
    byPath,
    byNormPath,
    bySessionId,
    hasExplicitMembership,
    archivedSet,
    pinnedSet,
    findWorkspace,
    resolveForSession,
  }
}

function normalizePersistenceEntry(raw) {
  if (!raw || typeof raw !== 'object') return null
  const header = raw.header && typeof raw.header === 'object' ? raw.header : raw
  if (!header || header.id == null) return null
  const snapshot = raw.header === header ? raw : null
  return {
    id: String(header.id),
    header,
    snapshot,
    sizeBytes: snapshot && Number.isFinite(snapshot.sizeBytes) ? Number(snapshot.sizeBytes) : null,
    eventCount: snapshot && Number.isSafeInteger(snapshot.eventCount) ? snapshot.eventCount : null,
    revision: snapshot && typeof snapshot.revision === 'string' && snapshot.revision ? snapshot.revision : null,
  }
}

function normalizeReadEvents(result) {
  if (result == null) return null
  if (Array.isArray(result)) return result
  if (typeof result === 'object' && Array.isArray(result.events)) return result.events
  return null
}

function parseTimestampMs(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return 0
}

function isWriteBusyError(error) {
  if (!error) return false
  if (error.name === 'SessionAlreadyOwnedError') return true
  const text = `${error.name || ''} ${error.code || ''} ${error.message || ''}`.toLowerCase()
  return (
    text.includes('busy') ||
    text.includes('lock') ||
    text.includes('already open') ||
    text.includes('already owned') ||
    text.includes('active write handle') ||
    text.includes('writer-held') ||
    text.includes('write ownership') ||
    text.includes('sessionalreadyownederror') ||
    text.includes('ebusy') ||
    text.includes('eperm')
  )
}

function isNotFoundError(error) {
  if (!error) return false
  const text = `${error.name || ''} ${error.code || ''} ${error.message || ''}`.toLowerCase()
  return text.includes('not found') || text.includes('enoent') || text.includes('does not exist')
}

function isCorruptLogError(error) {
  if (!error) return false
  if (error.name === 'SessionFormatError') return true
  const text = `${error.name || ''} ${error.code || ''} ${error.message || ''}`.toLowerCase()
  return (
    text.includes('sessionformaterror') ||
    text.includes('stored log is corrupt') ||
    text.includes('corrupt')
  )
}

function extractTitleValue(candidate) {
  if (typeof candidate === 'string' && candidate.trim()) return candidate.trim()
  if (candidate && typeof candidate === 'object') {
    if (typeof candidate.val === 'string' && candidate.val.trim()) return candidate.val.trim()
    if (typeof candidate.val?.title === 'string' && candidate.val.title.trim()) return candidate.val.title.trim()
    if (typeof candidate.title === 'string' && candidate.title.trim()) return candidate.title.trim()
  }
  return null
}

async function readProjCacheMeta(cacheFilePath) {
  if (!cacheFilePath) return null
  try {
    const raw = JSON.parse(await readFile(cacheFilePath, 'utf8'))
    const rows =
      (raw?.record?.rows && typeof raw.record.rows === 'object' ? raw.record.rows : null) ||
      (raw?.rows && typeof raw.rows === 'object' ? raw.rows : null) ||
      raw
    const title =
      extractTitleValue(rows?.title) ??
      extractTitleValue(rows?.sessionTitle) ??
      extractTitleValue(raw?.record?.title) ??
      extractTitleValue(raw?.title) ??
      null
    return { title }
  } catch {
    return null
  }
}

function findLabeledEffectDisposer(fiber, targetLabel) {
  const disposables = fiber?._disposables
  if (!disposables || typeof disposables[Symbol.iterator] !== 'function') return null
  let snapshot
  try {
    snapshot = [...disposables]
  } catch {
    return null
  }
  for (const fn of snapshot) {
    if (typeof fn === 'function' && fn[CORDIS_EFFECT_SYMBOL]?.label === targetLabel) {
      return fn
    }
  }
  return null
}

function findRegistryEffectDisposer(ctx, targetLabel) {
  try {
    // Cordis 4.0.0-rc.12+ treats an unknown string key as a service lookup.
    const root = ctx?.[CORDIS_ROOT_SYMBOL] ?? (ctx && 'root' in ctx ? ctx.root : null)
    const registry = root?.registry ?? ctx?.registry
    if (!registry || typeof registry.values !== 'function') return null
    for (const runtime of registry.values()) {
      const fibers = runtime?.fibers
      if (!fibers || typeof fibers[Symbol.iterator] !== 'function') continue
      for (const fiber of [...fibers]) {
        const match = findLabeledEffectDisposer(fiber, targetLabel)
        if (match) return match
      }
    }
  } catch {
    return null
  }
  return null
}

export function createDeleteService({ ctx, dshHome, configStore, trashDriver, undoMs = 10_000 }) {
  // Revision-keyed caches so repeated Settings refreshes stay fast.
  const emptyCache = new Map() // sessionId -> { revision, isEmpty }
  const titleCache = new Map() // sessionId -> { revision, title }
  const inFlight = new Set()
  const scans = new Map()

  function safeGet(serviceName) {
    try {
      if (ctx && typeof ctx.get === 'function') return ctx.get(serviceName) ?? null
      return ctx?.[serviceName] ?? null
    } catch {
      return null
    }
  }

  function getPersistence() {
    const sp = safeGet('sessionPersistence')
    if (!sp || typeof sp.list !== 'function') {
      throw new CleanerError(503, 'PERSISTENCE_UNAVAILABLE', 'sessionPersistence service is unavailable')
    }
    return sp
  }

  function getWorkspaceRegistry() {
    return safeGet('workspaceRegistry')
  }

  async function scheduledIds() {
    const schedule = safeGet('schedule')
    const tasks = await schedule?.catalog?.() ?? []
    return new Set(tasks.filter(t => t.status !== 'ended' && t.target?.sessionId).map(t => t.target.sessionId))
  }

  function getSessionsStore() {
    return safeGet('sessions')
  }

  function getAgents() {
    return safeGet('agents')
  }

  function getProjectionCache() {
    return safeGet('sessionProjectionCache')
  }

  function getSessionTitleService() {
    return safeGet('sessionTitle')
  }

  function resolveKnownTitle(sessionId, header) {
    const sessionsStore = getSessionsStore()
    const live = sessionsStore && typeof sessionsStore.get === 'function' ? sessionsStore.get(sessionId) : null
    if (live) {
      if (typeof live.title === 'string' && live.title.trim()) return live.title.trim()
      const titleSvc = getSessionTitleService()
      if (titleSvc && typeof titleSvc.get === 'function') {
        try {
          const snap = titleSvc.get(live)
          const t = extractTitleValue(snap)
          if (t) return t
        } catch {
          // ignore
        }
      }
    }
    const projCache = getProjectionCache()
    if (projCache && header && typeof projCache.cachedSnapshot === 'function') {
      try {
        const snap = projCache.cachedSnapshot(header, ['title'])
        const t = extractTitleValue(snap?.values?.title)
        if (t) return t
      } catch {
        // ignore
      }
    }
    return null
  }

  async function drainProjectionCacheWrites() {
    const projCache = getProjectionCache()
    if (!projCache) return
    try {
      const table = typeof projCache.requireTable === 'function'
        ? projCache.requireTable()
        : projCache.table
      if (table?.host && typeof table.host.enqueue === 'function') {
        await table.host.enqueue(() => {})
        return
      }
    } catch {
      // fall back to short tick settle
    }
    await sleep(30)
  }

  async function releaseInProcessLiveSession(sessionId, { stopRunning = false } = {}) {
    const agents = getAgents()
    const sessionsStore = getSessionsStore()
    const liveAgent = agents && typeof agents.get === 'function' ? agents.get(sessionId) : null
    const liveSession = sessionsStore && typeof sessionsStore.get === 'function' ? sessionsStore.get(sessionId) : null
    const lifecycleDisposer = findRegistryEffectDisposer(ctx, `agentLoop.lifecycle(${sessionId})`)
    const scopeDisposer = !lifecycleDisposer && liveAgent?.loopCtx?.fiber
      ? findLabeledEffectDisposer(liveAgent.loopCtx.fiber, `agentLoop.scope(${sessionId})`)
      : null

    if (!liveAgent && !liveSession && !lifecycleDisposer && !scopeDisposer) {
      return false
    }

    // Never tear down a running turn without explicit user confirmation.
    if (liveAgent && liveAgent.status === 'running') {
      if (!stopRunning) {
        throw new CleanerError(
          409,
          'SESSION_ACTIVE',
          '该会话正在运行中，请确认停止后再删除',
          { sessionId, activity: [{ kind: 'agent', status: 'running' }] },
        )
      }
      const stopped = await stopRunningSession(sessionId)
      if (!stopped) {
        throw new CleanerError(
          409,
          'SESSION_STOP_TIMEOUT',
          '无法及时停止运行中的会话，已取消删除以防日志损坏',
          { sessionId },
        )
      }
    }

    if (liveAgent && typeof liveAgent.whenIdle === 'function') {
      await Promise.race([
        Promise.resolve(liveAgent.whenIdle()).catch(() => {}),
        sleep(LIVE_IDLE_TIMEOUT_MS),
      ])
    }

    let released = false
    if (agents && typeof agents.dispose === 'function') {
      await Promise.resolve(agents.dispose(sessionId))
      released = true
    } else if (liveAgent && typeof liveAgent.dispose === 'function') {
      await Promise.resolve(liveAgent.dispose())
      released = true
    } else if (typeof lifecycleDisposer === 'function') {
      await Promise.resolve(lifecycleDisposer())
      released = true
    } else if (typeof scopeDisposer === 'function') {
      await Promise.resolve(scopeDisposer())
      released = true
    }

    if (released) {
      // `session/disposed` queues a final `sessionProjectionCache.flushSoft` write;
      // wait for that serialized write to land before staging/removing the cache file.
      await drainProjectionCacheWrites()
    }
    return released
  }

  async function getSessionActivity(sessionId) {
    const activity = []
    if (typeof ctx.waterfall === 'function') {
      try {
        const reported = await ctx.waterfall('workspace/session-activity', { sessionId }, () => Promise.resolve([]))
        if (!Array.isArray(reported)) throw new Error('Invalid activity response')
        activity.push(...reported)
      } catch (error) {
        throw new CleanerError(503, 'ACTIVITY_UNKNOWN', `无法核对运行状态：${error.message}`)
      }
    }
    const agents = getAgents()
    const agent = agents && typeof agents.get === 'function' ? agents.get(sessionId) : null
    if (agent && agent.status === 'running' && !activity.some((a) => a?.kind === 'agent')) {
      activity.push({ kind: 'agent', status: 'running' })
    }
    return activity
  }

  async function stopRunningSession(sessionId) {
    if (typeof ctx.parallel === 'function') {
      try {
        await ctx.parallel('workspace/session-stop', { sessionIds: [sessionId] })
      } catch {
        // continue to direct cancel fallback
      }
    }
    const agents = getAgents()
    const agent = agents && typeof agents.get === 'function' ? agents.get(sessionId) : null
    if (agent && typeof agent.cancel === 'function') {
      try {
        agent.cancel({ kind: 'user' })
      } catch {
        // ignore
      }
    }

    for (const delay of STOP_POLL_DELAYS_MS) {
      const remaining = await getSessionActivity(sessionId)
      if (remaining.length === 0) return true
      await sleep(delay)
    }
    return (await getSessionActivity(sessionId)).length === 0
  }

  async function waitForWriteHandleAvailability(sp, sessionId, { stopRunning = false } = {}) {
    // Wait for any in-flight persistence retirement promise first.
    try {
      const retirement = sp?.retirements && typeof sp.retirements.get === 'function'
        ? sp.retirements.get(sessionId)
        : undefined
      if (retirement && typeof retirement.then === 'function') {
        await retirement.catch(() => {})
      }
    } catch {
      // ignore
    }

    const native = typeof sp.reserveDeletion === 'function'
    if (!native && typeof sp.open !== 'function') throw new CleanerError(503, 'LOCK_UNAVAILABLE', '无法验证会话写锁')

    let attemptedReleaseOnRetry = false
    for (let i = 0; i <= BUSY_RETRY_DELAYS_MS.length; i += 1) {
      let handle = null
      try {
        if (native) return await sp.reserveDeletion(sessionId)
        handle = await sp.open(sessionId, 'write')
        return null
      } catch (error) {
        if (!native && (isNotFoundError(error) || isCorruptLogError(error))) return null
        if (!isWriteBusyError(error)) throw error
        // If an in-flight resume just published an idle in-process agent, release it cleanly and retry.
        if (!attemptedReleaseOnRetry) {
          const releasedOnRetry = await releaseInProcessLiveSession(sessionId, { stopRunning })
          if (releasedOnRetry) {
            attemptedReleaseOnRetry = true
            if (i < BUSY_RETRY_DELAYS_MS.length) continue
          }
        }
        if (i === BUSY_RETRY_DELAYS_MS.length) {
          throw new CleanerError(
            409,
            'SESSION_BUSY',
            `会话 "${sessionId}" 正被其他 DSH 进程或活跃写入句柄占用，请关闭其他占用实例或稍后重试`,
            { sessionId },
          )
        }
        await sleep(BUSY_RETRY_DELAYS_MS[i])
      } finally {
        if (handle && typeof handle.close === 'function') {
          await handle.close().catch(() => {})
        }
      }
    }
    throw new CleanerError(409, 'SESSION_BUSY', '无法获得会话写锁')
  }

  async function inspectSmallSession(sp, entry, knownBytes, peekBudget) {
    const id = entry.id
    const rev = entry.revision || `${knownBytes ?? entry.sizeBytes ?? ''}:${entry.eventCount ?? ''}`
    const cachedEmpty = emptyCache.get(id)
    const cachedTitle = titleCache.get(id)

    if (cachedEmpty && cachedEmpty.revision === rev && cachedTitle && cachedTitle.revision === rev) {
      return { isEmpty: cachedEmpty.isEmpty, title: cachedTitle.title }
    }

    let isEmpty = isLikelyEmptySnapshot(entry)
    let title = extractTitle(entry.header, null)

    const bytes = Number.isFinite(knownBytes) ? knownBytes : (entry.sizeBytes ?? Infinity)
    const isTinyCandidate =
      entry.eventCount !== null
        ? entry.eventCount <= EMPTY_INSPECT_EVENT_CAP
        : bytes <= EMPTY_INSPECT_MAX_BYTES

    const shouldPeekEvents = typeof sp.open === 'function' && isTinyCandidate && entry.header?.isSeeded !== true
    if (shouldPeekEvents && peekBudget?.remaining <= 0) {
      peekBudget.pending++
      return { isEmpty: false, title }
    }

    if (shouldPeekEvents) {
      if (peekBudget) peekBudget.remaining -= 1
      let handle = null
      try {
        handle = await sp.open(id, 'read')
        const raw = await handle.read(0, EMPTY_INSPECT_EVENT_CAP + 2)
        const events = normalizeReadEvents(raw)
        if (events !== null && events.length >= (entry.eventCount ?? 0)) {
          isEmpty = events.length <= EMPTY_INSPECT_EVENT_CAP && isEmptySessionEvents(events)
          const fromEvents = extractTitle(entry.header, events)
          if (fromEvents) title = fromEvents
        } else return { isEmpty: false, title }
      } catch {
        return { isEmpty: false, title }
      } finally {
        if (handle && typeof handle.close === 'function') {
          await handle.close().catch(() => {})
        }
      }
    }

    emptyCache.set(id, { revision: rev, isEmpty })
    titleCache.set(id, { revision: rev, title })
    return { isEmpty, title }
  }

  async function cleanupWorkspaceAccounting(sessionId) {
    const registry = getWorkspaceRegistry()
    if (!registry) return

    try {
      const workspaces = typeof registry.resolveBySession === 'function'
        ? [registry.resolveBySession(sessionId)] : registry.list?.() || []
      for (const ws of workspaces || []) {
        if (ws && typeof ws.detachSession === 'function') {
          await ws.detachSession(sessionId).catch(() => {})
        }
      }
    } catch {
      // continue to archive/pin cleanup
    }

    if (typeof registry.unarchiveSession === 'function') {
      await registry.unarchiveSession(sessionId).catch(() => {})
    }
    if (typeof registry.unpinSession === 'function') {
      await registry.unpinSession(sessionId).catch(() => {})
    }
  }

  async function cleanupProjectionCacheEntry(sessionId) {
    const projCache = getProjectionCache()
    if (projCache) {
      try {
        const table = typeof projCache.requireTable === 'function'
          ? projCache.requireTable()
          : projCache.table
        if (table && typeof table.delete === 'function') {
          await table.delete(sessionId).catch(() => {})
        } else if (table && typeof table.remove === 'function') {
          await table.remove(sessionId).catch(() => {})
        }
      } catch {
        // file-level deletion handles disk fallback
      }
    }
  }

  async function listInventory() {
    const sp = getPersistence()
    const root = resolveSessionRoot(sp)
    const rawList = await sp.list()
    const entries = (Array.isArray(rawList) ? rawList : []).map(normalizePersistenceEntry).filter(Boolean)

    const registry = getWorkspaceRegistry()
    const wsIndex = buildWorkspaceIndex(registry)
    const { archivedSet, pinnedSet } = wsIndex
    const scheduled = await scheduledIds()

    const subagentChildrenMap = buildSubagentChildrenMap(entries)
    const dirIndex = root ? await buildSessionDirIndex(root) : null
    const peekBudget = { remaining: EMPTY_INSPECT_MAX_PER_SCAN, pending: 0 }

    async function buildInventoryItem(entry) {
      const id = entry.id
      const header = entry.header || {}
      const cwd = typeof header.cwd === 'string' && header.cwd.trim() ? header.cwd : null
      const wsInfo = wsIndex.resolveForSession(id, cwd)
      const isUngrouped = wsIndex.hasRegistry ? !wsInfo : !cwd
      const workspaceKey = wsInfo
        ? (wsInfo.id || wsInfo.path || UNGROUPED_KEY)
        : (isUngrouped ? UNGROUPED_KEY : (cwd || UNGROUPED_KEY))

      const [artifacts, cacheFile, activity] = await Promise.all([
        root ? locateSessionArtifacts(root, id, cwd, dirIndex) : Promise.resolve(null),
        dshHome ? locateProjectionCacheFile(dshHome, id) : Promise.resolve(null),
        getSessionActivity(id),
      ])

      const dirBytes = artifacts ? artifacts.totalBytes : (entry.sizeBytes ?? 0)
      const inspected = await inspectSmallSession(sp, entry, dirBytes, peekBudget)

      let title = inspected.title || resolveKnownTitle(id, header)
      if (!title && cacheFile) {
        const cachedMeta = await readProjCacheMeta(cacheFile.path)
        if (cachedMeta?.title) title = cachedMeta.title
      }

      const cacheBytes = cacheFile ? cacheFile.sizeBytes : 0
      const sizeBytes = dirBytes + cacheBytes

      const createdAtMs = parseTimestampMs(header.createdAt)
      const headerUpdatedMs = parseTimestampMs(header.updatedAt)
      const lastActiveMs = Math.max(artifacts?.latestMtimeMs || 0, headerUpdatedMs, createdAtMs)

      return {
        sessionId: id,
        title: title || null,
        workspaceId: wsInfo?.id || null,
        workspaceKey,
        workspacePath: cwd,
        workspaceTitle: wsInfo
          ? (wsInfo.title || (wsInfo.path ? wsInfo.path.split(/[\\/]/).filter(Boolean).pop() : null))
          : (isUngrouped ? null : (cwd ? cwd.split(/[\\/]/).filter(Boolean).pop() : null)),
        sizeBytes,
        dirBytes,
        cacheBytes,
        eventCount: entry.eventCount,
        createdAtMs,
        lastActiveMs,
        archived: archivedSet.has(id),
        pinned: pinnedSet.has(id),
        hasSchedule: scheduled.has(id),
        isSubagent: isSubagentHeader(header),
        isFork: isForkHeader(header),
        parentSession: typeof header.parentSession === 'string' ? header.parentSession : null,
        isEmpty: inspected.isEmpty,
        isRunning: activity.length > 0,
        canDeleteOnDisk: Boolean(artifacts),
      }
    }

    const items = []
    const CONCURRENCY = 16
    for (let i = 0; i < entries.length; i += CONCURRENCY) {
      const slice = entries.slice(i, i + CONCURRENCY)
      const batch = await Promise.all(slice.map(buildInventoryItem))
      items.push(...batch)
    }

    // Roll up descendant subagent counts & byte sizes onto parent rows.
    const itemById = new Map(items.map((item) => [item.sessionId, item]))
    for (const item of items) {
      if (item.isSubagent) {
        item.subagentIds = []
        item.subagentCount = 0
        item.subagentBytes = 0
        item.totalSizeBytes = item.sizeBytes
        continue
      }
      const desc = subagentChildrenMap.has(item.sessionId)
        ? collectDescendantSubagents([item.sessionId], subagentChildrenMap)
        : []
      let subBytes = 0
      for (const sid of desc) {
        subBytes += itemById.get(sid)?.sizeBytes || 0
      }
      item.subagentIds = desc
      item.subagentCount = desc.length
      item.subagentBytes = subBytes
      item.totalSizeBytes = item.sizeBytes + subBytes
    }

    const settings = await configStore.read()
    const ranks = new Map()
    const latest = items.filter(it => !it.isSubagent).sort(byRecent)
    for (const item of latest) {
      const rank = (ranks.get(item.workspaceKey) || 0) + 1
      ranks.set(item.workspaceKey, rank)
      item.recentRank = rank
    }
    const storage = aggregateStorage(items, { staleDays: settings.staleDays })
    return { items, storage, settings, emptyPendingCount: peekBudget.pending }
  }

  function recoveryStore() {
    const root = resolveSessionRoot(getPersistence())
    if (!root) throw new CleanerError(503, 'PERSISTENCE_ROOT_MISSING', '仅支持文件会话存储')
    return createRecoveryStore({ root, dshHome, trashDriver })
  }

  async function listRecovery() {
    return (await recoveryStore().list()).filter(item => !inFlight.has(item.sessionId))
  }

  async function restoreSession(id) {
    const receipt = (await listRecovery()).find(item => item.id === id)
    if (!receipt) throw new CleanerError(404, 'NO_RECEIPT', '未找到待恢复的日志')
    const { sessionId } = receipt
    if (inFlight.has(sessionId)) throw new CleanerError(409, 'SESSION_BUSY', '正在处理此会话')
    inFlight.add(sessionId)
    const sp = getPersistence()
    let lock
    try {
      lock = await sp.reserveDeletion?.(sessionId)
      if (await sp.stat(sessionId)) throw new CleanerError(409, 'SESSION_EXISTS', '会话已存在，未覆盖')
      const item = await recoveryStore().restore(id)
      emptyCache.delete(sessionId)
      titleCache.delete(sessionId)
      scans.clear()
      const registry = getWorkspaceRegistry()
      try {
        if (item.workspaceId) {
          const owner = registry?.get?.(item.workspaceId) || registry?.list?.().find(ws => ws.id === item.workspaceId)
          if (!owner) throw new Error('原工作区已不存在')
          if (!owner.sessionIds?.includes(sessionId)) await owner.attachSession(sessionId)
        }
        if (item.archived) await registry.archiveSession(sessionId)
        else if (item.pinned) await registry.pinSession(sessionId)
        return { sessionId }
      } catch (err) {
        return { sessionId, warning: `日志已恢复，请检查工作区、置顶与归档状态：${err.message}` }
      }
    } finally {
      inFlight.delete(sessionId)
      await lock?.release()
    }
  }

  // A scan lives only for the current workspace dialog. The job never consumes
  // the scan itself; it consumes one explicitly confirmed projection of it.
  async function scanTargets(filter, ids, scanId) {
    const key = filter && JSON.stringify([filter.ungrouped, filter.workspaceId, filter.workspacePath])
    const cached = scans.get(scanId)
    if (key && cached?.key === key && cached.until > Date.now()) return cached
    const sp = getPersistence()
    const root = resolveSessionRoot(sp)
    if (!root) throw new CleanerError(503, 'PERSISTENCE_ROOT_MISSING', '仅支持文件会话存储')
    const entries = (await sp.list()).map(normalizePersistenceEntry).filter(Boolean)
    const index = buildWorkspaceIndex(getWorkspaceRegistry())
    const scheduled = await scheduledIds()
    const ws = filter && !filter.ungrouped ? index.findWorkspace(filter.workspaceId, filter.workspacePath) : null
    const matches = entry => {
      if (!filter) return ids.has(entry.id)
      if (isSubagentHeader(entry.header) || entry.header.origin === 'side') return false
      const cwd = entry.header.cwd
      const owner = index.resolveForSession(entry.id, cwd)
      if (filter.ungrouped) return index.hasRegistry ? !owner : !cwd
      if (filter.workspaceId) return owner?.id === filter.workspaceId
      return ws ? owner === ws : !index.hasExplicitMembership && pathsEqual(cwd, filter.workspacePath)
    }
    const roots = entries.filter(matches).map(e => e.id)
    const children = buildSubagentChildrenMap(entries)
    const wanted = new Set([...roots, ...collectDescendantSubagents(roots, children)])
    const dirIndex = wanted.size > 3 ? await buildSessionDirIndex(root) : null
    const items = await mapLimited(entries.filter(e => wanted.has(e.id)), async entry => {
      const { id, header, revision } = entry
      const cwd = header.cwd || null
      const owner = index.resolveForSession(id, cwd)
      const [dir, cache, activity] = await Promise.all([
        locateSessionArtifacts(root, id, cwd, dirIndex), locateProjectionCacheFile(dshHome, id), getSessionActivity(id),
      ])
      let title = extractTitle(header, null) || resolveKnownTitle(id, header)
      if (!title && cache) title = (await readProjCacheMeta(cache.path))?.title
      return {
        sessionId: id, title: title || null, revision, cwd, createdAt: header.createdAt,
        workspaceId: owner?.id || null, workspaceTitle: owner?.title || null,
        parentSession: header.parentSession || null, origin: header.origin || null,
        pinned: index.pinnedSet.has(id), archived: index.archivedSet.has(id), isRunning: activity.length > 0,
        hasSchedule: scheduled.has(id), sizeBytes: (dir?.totalBytes || 0) + (cache?.sizeBytes || 0),
        lastActiveMs: Math.max(dir?.latestMtimeMs || 0, parseTimestampMs(header.updatedAt), parseTimestampMs(header.createdAt)),
        path: dir?.sessionDir, logTime: dir?.logFiles[0]?.mtimeMs,
        logName: dir?.logFiles[0]?.name, logSize: dir?.logFiles[0]?.size,
      }
    })
    const byId = new Map(items.map(item => [item.sessionId, item]))
    const scan = { roots, children, byId, key, label: ws?.title, scanId: randomUUID(), until: Date.now() + 60_000 }
    if (key) {
      while (scans.size >= 4) scans.delete(scans.keys().next().value)
      scans.set(scan.scanId, scan)
    }
    return scan
  }

  async function preview(ids, filter, options) {
    const settings = await configStore.read()
    const includeSubagents = options.includeSubagents ?? settings.deleteSubagents
    const mode = options.mode ?? settings.deleteMode
    if (typeof includeSubagents !== 'boolean' || !['permanent', 'recycle'].includes(mode)) {
      throw new CleanerError(400, 'INVALID_OPTIONS', '无效清理选项')
    }
    const scan = await scanTargets(filter, ids, options.scanId)
    const { byId, children } = scan
    const roots = scan.roots.map(id => byId.get(id))
    const cutoff = filter?.olderThanDays ? (filter.nowMs ?? Date.now()) - filter.olderThanDays * DAY_MS : null
    const recent = new Set(filter ? [...roots].sort(byRecent).slice(0, filter.keepRecent) : [])
    const skipped = { pinned: 0, archived: 0, scheduled: 0, recent: 0, missing: 0, running: [] }
    const targets = [], subagents = []
    const explicit = new Set(scan.roots)
    const included = new Set()
    for (const item of roots.sort(byRecent).reverse()) {
      if (cutoff !== null && !(item.lastActiveMs > 0 && item.lastActiveMs < cutoff)) continue
      const rootId = item.sessionId
      const descendants = includeSubagents ? collectDescendantSubagents([rootId], children)
        .filter(id => !explicit.has(id) && !included.has(id)).map(id => byId.get(id)) : []
      const group = [item, ...descendants]
      if (group.some(i => !i?.path)) { skipped.missing++; continue }
      if (group.some(i => i.hasSchedule)) { skipped.scheduled++; continue }
      if (filter || ids.size > 1) {
        if (filter?.skipPinned !== false && group.some(i => i.pinned)) { skipped.pinned++; continue }
        if (!filter?.includeArchived && group.some(i => i.archived)) { skipped.archived++; continue }
        if (group.some(i => i.isRunning)) { skipped.running.push(rootId); continue }
        if (recent.has(item)) { skipped.recent++; continue }
      }
      targets.push({ ...item, rootId })
      for (const child of descendants) {
        included.add(child.sessionId)
        subagents.push({ ...child, rootId })
      }
    }
    const all = [...targets, ...subagents]
    const runningIds = all.filter(it => it.isRunning).map(it => it.sessionId)
    const plan = {
      targets, subagents, includeSubagents, mode, totalSessions: all.length,
      totalBytes: all.reduce((n, it) => n + it.sizeBytes, 0), runningIds, hasRunning: runningIds.length > 0,
      skippedPinnedCount: skipped.pinned, skippedArchivedCount: skipped.archived,
      skippedScheduledCount: skipped.scheduled, skippedRecentCount: skipped.recent,
      skippedRunningCount: skipped.running.length, skippedRunningIds: skipped.running,
      skippedMissingCount: skipped.missing + (filter ? 0 : ids.size - roots.length),
    }
    if (filter) Object.assign(plan, {
      scanId: scan.scanId, workspace: { ...filter, label: scan.label || filter.workspaceTitle || (filter.ungrouped ? '未分组' : filter.workspacePath) },
      olderThanDays: filter.olderThanDays, skipPinned: filter.skipPinned,
      cutoffIso: cutoff === null ? null : new Date(cutoff).toISOString(),
    })
    return plan
  }

  function checkedIds(ids) {
    if (!Array.isArray(ids) || !ids.length || !ids.every(isValidSessionId)) {
      throw new CleanerError(400, 'INVALID_SESSION_ID', '无效会话 ID')
    }
    return new Set(ids)
  }

  async function previewDelete(sessionIds, options = {}) {
    return queue.remember(await preview(checkedIds(sessionIds), null, options))
  }

  async function previewWorkspaceDelete(rawFilter = {}, options = {}) {
    const settings = await configStore.read()
    const filter = validateWorkspaceFilter({ keepRecent: settings.keepRecent, ...rawFilter })
    return queue.remember(await preview(null, filter, options))
  }

  async function validate(item, { checkParentLog = false } = {}) {
    const id = item.sessionId
    const current = normalizePersistenceEntry(await getPersistence().stat(id))
    const index = buildWorkspaceIndex(getWorkspaceRegistry())
    const changed = () => { throw new CleanerError(409, 'PLAN_CHANGED', '会话或保护状态已变化，已跳过') }
    if (!current || current.id !== id || current.header.createdAt !== item.createdAt ||
        (current.header.cwd || null) !== item.cwd || (current.header.parentSession || null) !== item.parentSession ||
        (current.header.origin || null) !== item.origin ||
        (!item.isRunning && item.revision && current.revision && item.revision !== current.revision) ||
        (index.resolveForSession(id, item.cwd)?.id || null) !== item.workspaceId ||
        (!item.pinned && index.pinnedSet.has(id)) || (!item.archived && index.archivedSet.has(id)) ||
        (await scheduledIds()).has(id)) changed()
    const active = (await getSessionActivity(id)).length > 0
    if (active && !item.isRunning) changed()
    // Legacy stat() can omit the revision. Check the parent's actual log before
    // touching a child, not just when the parent reaches the front of the queue.
    if (checkParentLog && !active && (!item.revision || !current.revision || item.isRunning)) {
      const root = resolveSessionRoot(getPersistence())
      if (!sameLog(await locateSessionArtifacts(root, id, item.cwd), item)) changed()
    }
    return active
  }

  async function deleteSingleSession(sessionId, options) {
    const { item, mode, stopRunning } = options
    if (!item || item.sessionId !== sessionId || !isValidSessionId(sessionId)) throw new CleanerError(400, 'INVALID_SESSION_ID', '目标无效')
    if (inFlight.has(sessionId)) throw new CleanerError(409, 'DELETE_IN_PROGRESS', '会话正在处理中')
    inFlight.add(sessionId)
    const sp = getPersistence()
    let lock
    const unlock = async () => {
      if (lock) { await lock.release(); lock = null }
    }
    try {
      const root = resolveSessionRoot(sp)
      const active = await validate(item)
      if (active && !stopRunning) throw new CleanerError(409, 'SESSION_ACTIVE', '请先停止运行中的会话')
      if (active && !await stopRunningSession(sessionId)) throw new CleanerError(409, 'SESSION_STOP_TIMEOUT', '未能停止会话')
      await releaseInProcessLiveSession(sessionId, { stopRunning: false })
      lock = await waitForWriteHandleAvailability(sp, sessionId)
      const dir = await locateSessionArtifacts(root, sessionId, item.cwd)
      const cacheFile = await locateProjectionCacheFile(dshHome, sessionId)
      if (!dir || dir.sessionDir !== item.path || (!active && !sameLog(dir, item))) {
        throw new CleanerError(409, 'PLAN_CHANGED', '会话日志已变更')
      }
      if (await validate(item)) throw new CleanerError(409, 'PLAN_CHANGED', '会话重新开始运行')
      const bytes = dir.totalBytes + (cacheFile?.sizeBytes || 0)
      try {
        // workspaceRegistry.deleteSession also deletes side conversations that
        // were never previewed. The persistence reservation deletes exactly one ID.
        if (mode === 'permanent' && lock) {
          if (cacheFile) await trashDriver.disposePaths([cacheFile.path], mode)
          await lock.delete()
          lock = null
        } else {
          await recoveryStore().dispose({ sessionId, artifacts: dir, cacheFile, mode, afterStage: unlock,
            workspaceId: item.workspaceId, pinned: item.pinned, archived: item.archived, title: item.title })
        }
      } catch (error) {
        throw new CleanerError(500, 'DELETE_IO_FAILED', `删除会话文件失败：${error.message}`, error.details)
      }
      if (await sp.stat(sessionId)) throw new CleanerError(409, 'VERIFICATION_FAILED', '删除后仍检测到会话，未清除归属')
      await rmdir(dir.projectDir).catch(() => {})
      await cleanupProjectionCacheEntry(sessionId)
      await cleanupWorkspaceAccounting(sessionId)
      emptyCache.delete(sessionId)
      titleCache.delete(sessionId)
      scans.clear()
      if (mode === 'permanent' && typeof ctx.parallel === 'function') {
        try { await ctx.parallel('workspace/session-deleted', { sessionIds: [sessionId] }) } catch { /* already committed */ }
      }
      return { sessionId, ok: true, mode, freedBytes: mode === 'permanent' ? bytes : 0,
        recycledBytes: mode === 'recycle' ? bytes : 0, verifiedGone: true }
    } finally {
      inFlight.delete(sessionId)
      await unlock()
    }
  }

  const queue = createJobQueue({ deleteOne: deleteSingleSession, validate, CleanerError, undoMs })
  async function deleteSessions(ids, options = {}) {
    return queue.executeNow(await preview(checkedIds(ids), null, options), options)
  }
  return {
    listInventory, previewDelete, previewWorkspaceDelete, listRecovery, restoreSession, deleteSessions,
    enqueueDeleteJob: queue.enqueueDeleteJob, getJob: queue.getJob, listJobs: queue.listJobs,
    waitForAllJobs: queue.waitForAllJobs, cancelJob: queue.cancelJob, close: queue.close,
  }
}
