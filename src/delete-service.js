/**
 * Safe, orchestrated DSH session inventory, preview, and deletion engine.
 *
 * Deletion guarantees:
 *   1. Never touches workspace project files or Git worktrees.
 *   2. Checks running activity (`workspace/session-activity` + `agents.get(id)`).
 *      Refuses with 409 SESSION_ACTIVE unless caller explicitly asks to stop active work.
 *   3. Probes write ownership via `sessionPersistence.open(id, 'write')` so we never
 *      race against an open writer; retries briefly to allow `uiWorkspace.clearMain()`
 *      to finish releasing the handle when deleting the currently viewed session.
 *   4. Verifies target paths via the 3-layer `path-guard`.
 *   5. Atomically stages the session directory outside `sessionPersistence.root` first,
 *      then delivers staged artifacts + projection cache to system Recycle Bin (or
 *      permanent rm). On delivery failure, restores the staged directory automatically.
 *   6. Detaches workspace accounting (`detachSession`, `unarchiveSession`, `unpinSession`)
 *      and verifies disappearance via `sessionPersistence.stat(id)`.
 */

import { mkdir, readFile, readdir, rename, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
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
  encodeSegmentFor,
  isValidSessionId,
  locateProjectionCacheFile,
  locateSessionArtifacts,
  resolveSessionRoot,
} from './path-guard.js'
import { UNGROUPED_KEY, aggregateStorage } from './storage-stats.js'

const DAY_MS = 24 * 60 * 60 * 1000
const MAX_OLDER_THAN_DAYS = 3650
const MAX_RETAINED_JOBS = 30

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
  const olderThanDays = typeof rawDays === 'number' ? rawDays : Number(rawDays)
  if (!Number.isFinite(olderThanDays) || olderThanDays < 0 || olderThanDays > MAX_OLDER_THAN_DAYS) {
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
    includeArchived: filter.includeArchived !== false,
    stopRunning: filter.stopRunning === true,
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
        const rawPath = ws.path || ws?.record?.path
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
    } catch {
      // ignore
    }
    try {
      for (const id of registry.archivedSessionIds || []) archivedSet.add(String(id))
    } catch {
      // ignore
    }
    try {
      for (const id of registry.pinnedSessionIds || []) pinnedSet.add(String(id))
    } catch {
      // ignore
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
  if (result == null) return []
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

export function createDeleteService({ ctx, dshHome, configStore, trashDriver }) {
  // Revision-keyed caches so repeated Settings refreshes stay fast.
  const emptyCache = new Map() // sessionId -> { revision, isEmpty }
  const titleCache = new Map() // sessionId -> { revision, title }
  const inFlight = new Set()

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
        if (Array.isArray(reported)) activity.push(...reported)
      } catch {
        // ignore observer failure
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
        await ctx.parallel('workspace/session-stop', { sessionId })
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

    if (typeof sp.open !== 'function') return true

    let attemptedReleaseOnRetry = false
    for (let i = 0; i <= BUSY_RETRY_DELAYS_MS.length; i += 1) {
      let handle = null
      try {
        handle = await sp.open(sessionId, 'write')
        return true
      } catch (error) {
        if (isNotFoundError(error) || isCorruptLogError(error)) return true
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
    return true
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

    const shouldPeekEvents =
      typeof sp.open === 'function' &&
      isTinyCandidate &&
      entry.header?.isSeeded !== true &&
      (!cachedEmpty || cachedEmpty.revision !== rev) &&
      (!peekBudget || peekBudget.remaining > 0)

    if (shouldPeekEvents) {
      if (peekBudget) peekBudget.remaining -= 1
      let handle = null
      try {
        handle = await sp.open(id, 'read')
        const raw = await handle.read(0, EMPTY_INSPECT_EVENT_CAP + 2)
        const events = normalizeReadEvents(raw)
        if (events !== null) {
          isEmpty = events.length <= EMPTY_INSPECT_EVENT_CAP && isEmptySessionEvents(events)
          const fromEvents = extractTitle(entry.header, events)
          if (fromEvents) title = fromEvents
        }
      } catch {
        // keep conservative fallback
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
      const workspaces = typeof registry.list === 'function' ? registry.list() : []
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

    const subagentChildrenMap = buildSubagentChildrenMap(entries)
    const dirIndex = root ? await buildSessionDirIndex(root) : null
    const peekBudget = { remaining: EMPTY_INSPECT_MAX_PER_SCAN }

    async function buildInventoryItem(entry) {
      const id = entry.id
      const header = entry.header || {}
      const cwd = typeof header.cwd === 'string' && header.cwd.trim() ? header.cwd : null
      const wsInfo = wsIndex.resolveForSession(id, cwd)
      const isUngrouped = wsIndex.hasRegistry ? !wsInfo : !cwd
      const workspaceKey = wsInfo
        ? (wsInfo.path || wsInfo.id || UNGROUPED_KEY)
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
        ? collectDescendantSubagents([item.sessionId], entries)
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
    const storage = aggregateStorage(items, { staleDays: settings.staleDays })
    return { items, storage, settings }
  }

  async function previewDelete(sessionIds, options = {}) {
    const requested = [...new Set((sessionIds || []).map(String).filter(isValidSessionId))]
    if (requested.length === 0) {
      throw new CleanerError(400, 'INVALID_SESSION_ID', 'No valid session IDs provided')
    }

    const sp = getPersistence()
    const root = resolveSessionRoot(sp)
    const settings = await configStore.read()
    const includeSubagents = typeof options.includeSubagents === 'boolean'
      ? options.includeSubagents
      : settings.deleteSubagents
    const deleteMode = options.mode === 'permanent' || options.mode === 'recycle'
      ? options.mode
      : settings.deleteMode

    const rawList = await sp.list()
    const entries = (Array.isArray(rawList) ? rawList : []).map(normalizePersistenceEntry).filter(Boolean)
    const entryById = new Map(entries.map((e) => [e.id, e]))

    const subagentIds = includeSubagents
      ? collectDescendantSubagents(requested, entries)
      : []

    const registry = getWorkspaceRegistry()
    const workspaceByPath = new Map()
    if (registry && typeof registry.list === 'function') {
      try {
        for (const ws of registry.list() || []) {
          const p = ws?.path || ws?.record?.path
          if (p) workspaceByPath.set(String(p), ws.title || ws?.record?.title || null)
        }
      } catch {
        // ignore
      }
    }
    const dirIndex = root && (requested.length + subagentIds.length) > 3
      ? await buildSessionDirIndex(root)
      : null

    async function inspectTarget(id) {
      const entry = entryById.get(id)
      const header = entry?.header || {}
      const cwd = typeof header.cwd === 'string' && header.cwd.trim() ? header.cwd : null
      const [artifacts, cacheFile, activity] = await Promise.all([
        root ? locateSessionArtifacts(root, id, cwd, dirIndex) : Promise.resolve(null),
        dshHome ? locateProjectionCacheFile(dshHome, id) : Promise.resolve(null),
        getSessionActivity(id),
      ])

      let title = extractTitle(header, null) || resolveKnownTitle(id, header)
      if (!title && cacheFile) {
        const cachedMeta = await readProjCacheMeta(cacheFile.path)
        if (cachedMeta?.title) title = cachedMeta.title
      }

      const sizeBytes = (artifacts ? artifacts.totalBytes : (entry?.sizeBytes ?? 0)) + (cacheFile ? cacheFile.sizeBytes : 0)
      return {
        sessionId: id,
        title: title || null,
        sizeBytes,
        isRunning: activity.length > 0,
        workspaceTitle: cwd ? (workspaceByPath.get(cwd) || cwd.split(/[\\/]/).filter(Boolean).pop()) : null,
        parentSession: typeof header.parentSession === 'string' ? header.parentSession : null,
      }
    }

    const [targets, subagents] = await Promise.all([
      Promise.all(requested.map(inspectTarget)),
      Promise.all(subagentIds.map(inspectTarget)),
    ])

    let totalBytes = 0
    const runningIds = []
    for (const item of [...targets, ...subagents]) {
      totalBytes += item.sizeBytes || 0
      if (item.isRunning) runningIds.push(item.sessionId)
    }

    return {
      mode: deleteMode,
      includeSubagents,
      targets,
      subagents,
      totalSessions: targets.length + subagents.length,
      totalBytes,
      hasRunning: runningIds.length > 0,
      runningIds,
    }
  }

  async function deleteSingleSession(sessionId, options = {}) {
    if (!isValidSessionId(sessionId)) {
      throw new CleanerError(400, 'INVALID_SESSION_ID', `Invalid session id: ${String(sessionId)}`)
    }
    if (inFlight.has(sessionId)) {
      throw new CleanerError(409, 'DELETE_IN_PROGRESS', `Session "${sessionId}" is already being deleted`)
    }
    inFlight.add(sessionId)

    try {
      const sp = getPersistence()
      const root = resolveSessionRoot(sp)
      if (!root) {
        throw new CleanerError(500, 'PERSISTENCE_ROOT_MISSING', 'Cannot resolve sessionPersistence.root')
      }

      const settings = await configStore.read()
      const mode = options.mode === 'permanent' || options.mode === 'recycle'
        ? options.mode
        : settings.deleteMode
      const stopRunning = options.stopRunning === true

      // 1. Check active running work.
      const activity = await getSessionActivity(sessionId)
      if (activity.length > 0) {
        if (!stopRunning) {
          throw new CleanerError(
            409,
            'SESSION_ACTIVE',
            '该会话正在运行中，请确认停止后再删除',
            { sessionId, activity },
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

      // 2. Snapshot metadata (for cwd) before releasing/acquiring write handle.
      let cwd = null
      if (typeof sp.stat === 'function') {
        const snap = await sp.stat(sessionId).catch(() => null)
        const normalized = normalizePersistenceEntry(snap)
        if (normalized?.header?.cwd) cwd = normalized.header.cwd
      }
      if (!cwd) {
        const sessionsStore = getSessionsStore()
        const live = sessionsStore && typeof sessionsStore.get === 'function' ? sessionsStore.get(sessionId) : null
        if (typeof live?.header?.cwd === 'string' && live.header.cwd.trim()) {
          cwd = live.header.cwd
        }
      }

      // 3. Gracefully unload any idle in-process live Agent/Session so DSH flushes
      //    and closes its exclusive write handle + Win32/POSIX lease before deletion.
      const releasedLive = await releaseInProcessLiveSession(sessionId, { stopRunning })

      // 4. Prove no concurrent active writer (e.g. another DSH process) holds the handle.
      await waitForWriteHandleAvailability(sp, sessionId, { stopRunning })

      // 5. Three-layer path verification.
      const artifacts = await locateSessionArtifacts(root, sessionId, cwd)
      const cacheFile = dshHome ? await locateProjectionCacheFile(dshHome, sessionId) : null

      if (!artifacts && !cacheFile) {
        // Still clean any dangling workspace accounting.
        await cleanupWorkspaceAccounting(sessionId)
        await cleanupProjectionCacheEntry(sessionId)
        emptyCache.delete(sessionId)
        titleCache.delete(sessionId)
        return {
          sessionId,
          ok: true,
          alreadyGone: !releasedLive,
          mode,
          freedBytes: 0,
          verifiedGone: true,
        }
      }

      const freedBytes = (artifacts?.totalBytes || 0) + (cacheFile?.sizeBytes || 0)

      // 5. Stage outside `sp.root` atomically first so DSH stops listing it immediately,
      //    and rollback cleanly if Recycle Bin / rm fails.
      const stagingBase = join(dshHome || dirname(root), 'cache', 'dsh-session-sweep', 'staging')
      const stageId = `${encodeSegmentFor(sessionId)}-${process.pid}-${Date.now()}`
      const stagedSessionDir = artifacts ? join(stagingBase, stageId, encodeSegmentFor(sessionId)) : null
      let movedToStage = false

      try {
        const targetsToDispose = []
        if (artifacts && stagedSessionDir) {
          await mkdir(dirname(stagedSessionDir), { recursive: true })
          await rename(artifacts.sessionDir, stagedSessionDir)
          movedToStage = true
          targetsToDispose.push(stagedSessionDir)
        }
        if (cacheFile) {
          targetsToDispose.push(cacheFile.path)
        }

        await trashDriver.disposePaths(targetsToDispose, mode)

        // Remove empty staging wrapper directory.
        if (stagedSessionDir) {
          await rm(dirname(stagedSessionDir), { recursive: true, force: true }).catch(() => {})
        }
      } catch (error) {
        if (movedToStage && artifacts && stagedSessionDir) {
          await mkdir(dirname(artifacts.sessionDir), { recursive: true }).catch(() => {})
          await rename(stagedSessionDir, artifacts.sessionDir).catch(() => {})
          await rm(dirname(stagedSessionDir), { recursive: true, force: true }).catch(() => {})
        }
        throw new CleanerError(
          500,
          'DELETE_IO_FAILED',
          `删除会话文件失败：${error?.message || String(error)}`,
          { sessionId },
        )
      }

      // 6. Remove empty parent project directory if nothing remains inside (best-effort, never touches user cwd!).
      if (artifacts?.projectDir) {
        try {
          const remaining = await readdir(artifacts.projectDir)
          if (remaining.length === 0) {
            await rm(artifacts.projectDir, { recursive: false, force: true }).catch(() => {})
          }
        } catch {
          // ignore
        }
      }

      // 7. Clean projection cache service + workspace accounting & archive/pin sets.
      await cleanupProjectionCacheEntry(sessionId)
      await cleanupWorkspaceAccounting(sessionId)
      emptyCache.delete(sessionId)
      titleCache.delete(sessionId)

      // 8. Post-delete verification via official stat.
      let verifiedGone = true
      if (typeof sp.stat === 'function') {
        const after = await sp.stat(sessionId).catch(() => null)
        verifiedGone = !after
      }

      return {
        sessionId,
        ok: true,
        mode,
        freedBytes,
        verifiedGone,
      }
    } finally {
      inFlight.delete(sessionId)
    }
  }

  async function deleteSessions(sessionIds, options = {}) {
    const requested = [...new Set((sessionIds || []).map(String).filter(isValidSessionId))]
    if (requested.length === 0) {
      throw new CleanerError(400, 'INVALID_SESSION_ID', 'No valid session IDs provided')
    }

    const settings = await configStore.read()
    const includeSubagents = typeof options.includeSubagents === 'boolean'
      ? options.includeSubagents
      : settings.deleteSubagents
    const mode = options.mode === 'permanent' || options.mode === 'recycle'
      ? options.mode
      : settings.deleteMode

    const sp = getPersistence()
    let subagentIds = []
    if (includeSubagents) {
      try {
        const rawList = await sp.list()
        const entries = (Array.isArray(rawList) ? rawList : []).map(normalizePersistenceEntry).filter(Boolean)
        subagentIds = collectDescendantSubagents(requested, entries)
      } catch {
        subagentIds = []
      }
    }

    // Delete deepest subagents first, then requested parent sessions.
    const plan = [...subagentIds, ...requested.filter((id) => !subagentIds.includes(id))]
    const subagentSet = new Set(subagentIds)

    const deleted = []
    const deletedSubagents = []
    const failed = []
    let freedBytes = 0

    for (const id of plan) {
      try {
        const res = await deleteSingleSession(id, {
          mode,
          stopRunning: options.stopRunning === true,
        })
        freedBytes += res.freedBytes || 0
        if (subagentSet.has(id)) {
          deletedSubagents.push(id)
        } else {
          deleted.push(id)
        }
      } catch (error) {
        failed.push({
          sessionId: id,
          isSubagent: subagentSet.has(id),
          status: error?.status || 500,
          code: error?.code || 'DELETE_FAILED',
          message: error?.message || String(error),
        })
      }
    }

    return {
      ok: failed.length === 0,
      mode,
      deleted,
      deletedSubagents,
      failed,
      freedBytes,
    }
  }

  async function resolveWorkspaceTargets(rawFilter = {}) {
    const filter = validateWorkspaceFilter(rawFilter)
    const sp = getPersistence()
    const root = resolveSessionRoot(sp)
    const rawList = await sp.list()
    const entries = (Array.isArray(rawList) ? rawList : []).map(normalizePersistenceEntry).filter(Boolean)

    const registry = getWorkspaceRegistry()
    const wsIndex = buildWorkspaceIndex(registry)
    const targetWs = filter.ungrouped
      ? null
      : wsIndex.findWorkspace(filter.workspaceId, filter.workspacePath)

    const workspaceLabel = filter.ungrouped
      ? (filter.workspaceTitle || '未分组')
      : (targetWs?.title || filter.workspaceTitle || (filter.workspacePath ? filter.workspacePath.split(/[\\/]/).filter(Boolean).pop() : null) || filter.workspaceId || '工作区')

    const nowMs = filter.nowMs ?? Date.now()
    const cutoffMs = filter.olderThanDays > 0 ? nowMs - filter.olderThanDays * DAY_MS : 0

    const topLevelEntries = entries.filter((entry) => !isSubagentHeader(entry.header || {}))
    const matchingEntries = topLevelEntries.filter((entry) => {
      const id = entry.id
      const header = entry.header || {}
      const cwd = typeof header.cwd === 'string' && header.cwd.trim() ? header.cwd : null
      if (!filter.includeArchived && wsIndex.archivedSet.has(id)) return false

      const itemWs = wsIndex.resolveForSession(id, cwd)
      if (filter.ungrouped) {
        return wsIndex.hasRegistry ? itemWs === null : !cwd
      }
      if (targetWs) {
        if (wsIndex.hasExplicitMembership) {
          return Boolean(itemWs && targetWs.id && itemWs.id === targetWs.id)
        }
        return Boolean((itemWs && targetWs.id && itemWs.id === targetWs.id) || pathsEqual(cwd, targetWs.path))
      }
      if (filter.workspacePath) {
        return pathsEqual(cwd, filter.workspacePath)
      }
      return false
    })

    const dirIndex = root && matchingEntries.length > 3 ? await buildSessionDirIndex(root) : null
    const matched = []
    const skippedPinnedIds = []
    const skippedRunningIds = []

    const CONCURRENCY = 16
    for (let i = 0; i < matchingEntries.length; i += CONCURRENCY) {
      const slice = matchingEntries.slice(i, i + CONCURRENCY)
      const inspectedBatch = await Promise.all(slice.map(async (entry) => {
        const id = entry.id
        const header = entry.header || {}
        const cwd = typeof header.cwd === 'string' && header.cwd.trim() ? header.cwd : null
        const [artifacts, cacheFile, activity] = await Promise.all([
          root ? locateSessionArtifacts(root, id, cwd, dirIndex) : Promise.resolve(null),
          dshHome ? locateProjectionCacheFile(dshHome, id) : Promise.resolve(null),
          getSessionActivity(id),
        ])
        const createdAtMs = parseTimestampMs(header.createdAt)
        const headerUpdatedMs = parseTimestampMs(header.updatedAt)
        const lastActiveMs = Math.max(artifacts?.latestMtimeMs || 0, headerUpdatedMs, createdAtMs)
        const sizeBytes = (artifacts ? artifacts.totalBytes : (entry.sizeBytes ?? 0)) + (cacheFile ? cacheFile.sizeBytes : 0)
        return {
          id,
          entry,
          header,
          cwd,
          artifacts,
          cacheFile,
          lastActiveMs,
          sizeBytes,
          isRunning: activity.length > 0,
          pinned: wsIndex.pinnedSet.has(id),
          archived: wsIndex.archivedSet.has(id),
        }
      }))

      for (const item of inspectedBatch) {
        if (filter.olderThanDays > 0) {
          if (!(item.lastActiveMs > 0 && item.lastActiveMs < cutoffMs)) continue
        }
        if (filter.skipPinned && item.pinned) {
          skippedPinnedIds.push(item.id)
          continue
        }
        if (item.isRunning && !filter.stopRunning) {
          skippedRunningIds.push(item.id)
          continue
        }
        matched.push(item)
      }
    }

    matched.sort((a, b) => (a.lastActiveMs - b.lastActiveMs) || a.id.localeCompare(b.id))

    return {
      filter,
      targetWs,
      workspaceLabel,
      olderThanDays: filter.olderThanDays,
      skipPinned: filter.skipPinned,
      cutoffMs,
      entries,
      matched,
      targetIds: matched.map((m) => m.id),
      skippedPinnedIds,
      skippedRunningIds,
    }
  }

  async function previewWorkspaceDelete(rawFilter = {}, options = {}) {
    const resolved = await resolveWorkspaceTargets(rawFilter)
    const sp = getPersistence()
    const root = resolveSessionRoot(sp)
    const settings = await configStore.read()
    const includeSubagents = typeof options.includeSubagents === 'boolean'
      ? options.includeSubagents
      : settings.deleteSubagents
    const deleteMode = options.mode === 'permanent' || options.mode === 'recycle'
      ? options.mode
      : settings.deleteMode

    const subagentIds = includeSubagents && resolved.targetIds.length > 0
      ? collectDescendantSubagents(resolved.targetIds, resolved.entries)
      : []

    const entryById = new Map(resolved.entries.map((e) => [e.id, e]))
    const dirIndex = root && subagentIds.length > 3 ? await buildSessionDirIndex(root) : null

    const targets = await Promise.all(resolved.matched.map(async (item) => {
      let title = extractTitle(item.header, null) || resolveKnownTitle(item.id, item.header)
      if (!title && item.cacheFile) {
        const cachedMeta = await readProjCacheMeta(item.cacheFile.path)
        if (cachedMeta?.title) title = cachedMeta.title
      }
      return {
        sessionId: item.id,
        title: title || null,
        sizeBytes: item.sizeBytes,
        lastActiveMs: item.lastActiveMs,
        isRunning: item.isRunning,
        pinned: item.pinned,
        archived: item.archived,
        workspaceTitle: resolved.workspaceLabel,
        parentSession: typeof item.header?.parentSession === 'string' ? item.header.parentSession : null,
      }
    }))

    const subagents = await Promise.all(subagentIds.map(async (id) => {
      const entry = entryById.get(id)
      const header = entry?.header || {}
      const cwd = typeof header.cwd === 'string' && header.cwd.trim() ? header.cwd : null
      const [artifacts, cacheFile, activity] = await Promise.all([
        root ? locateSessionArtifacts(root, id, cwd, dirIndex) : Promise.resolve(null),
        dshHome ? locateProjectionCacheFile(dshHome, id) : Promise.resolve(null),
        getSessionActivity(id),
      ])
      let title = extractTitle(header, null) || resolveKnownTitle(id, header)
      if (!title && cacheFile) {
        const cachedMeta = await readProjCacheMeta(cacheFile.path)
        if (cachedMeta?.title) title = cachedMeta.title
      }
      const sizeBytes = (artifacts ? artifacts.totalBytes : (entry?.sizeBytes ?? 0)) + (cacheFile ? cacheFile.sizeBytes : 0)
      return {
        sessionId: id,
        title: title || null,
        sizeBytes,
        isRunning: activity.length > 0,
        workspaceTitle: resolved.workspaceLabel,
        parentSession: typeof header.parentSession === 'string' ? header.parentSession : null,
      }
    }))

    let totalBytes = 0
    const runningIds = []
    for (const item of [...targets, ...subagents]) {
      totalBytes += item.sizeBytes || 0
      if (item.isRunning) runningIds.push(item.sessionId)
    }

    return {
      mode: deleteMode,
      includeSubagents,
      workspace: {
        ungrouped: resolved.filter.ungrouped,
        workspaceId: resolved.targetWs?.id || resolved.filter.workspaceId || null,
        workspacePath: resolved.targetWs?.path || resolved.filter.workspacePath || null,
        label: resolved.workspaceLabel,
      },
      olderThanDays: resolved.olderThanDays,
      cutoffIso: resolved.cutoffMs > 0 ? new Date(resolved.cutoffMs).toISOString() : null,
      skipPinned: resolved.skipPinned,
      targets,
      subagents,
      totalSessions: targets.length + subagents.length,
      totalBytes,
      skippedPinnedCount: resolved.skippedPinnedIds.length,
      skippedRunningCount: resolved.skippedRunningIds.length,
      hasRunning: runningIds.length > 0,
      runningIds,
    }
  }

  // ---- Serialized background silent deletion job queue ----

  let jobSeq = 0
  const jobs = new Map()
  let jobChain = Promise.resolve()

  function snapshotJob(job) {
    return {
      id: job.id,
      kind: job.kind,
      label: job.label,
      mode: job.mode,
      includeSubagents: job.includeSubagents,
      stopRunning: job.stopRunning,
      status: job.status,
      createdAt: job.createdAt,
      startedAt: job.startedAt,
      finishedAt: job.finishedAt,
      totalTargets: job.totalTargets,
      totalSteps: job.totalSteps,
      completedSteps: job.completedSteps,
      deleted: [...job.deleted],
      deletedSubagents: [...job.deletedSubagents],
      skippedPinnedCount: job.skippedPinnedCount,
      skippedRunning: [...job.skippedRunning],
      failed: job.failed.map((f) => ({ ...f })),
      freedBytes: job.freedBytes,
      error: job.error,
    }
  }

  function pruneJobs() {
    const finished = []
    for (const job of jobs.values()) {
      if (job.status === 'completed' || job.status === 'failed') {
        finished.push(job)
      }
    }
    if (finished.length <= MAX_RETAINED_JOBS) return
    const excess = finished.length - MAX_RETAINED_JOBS
    for (let i = 0; i < excess; i += 1) {
      jobs.delete(finished[i].id)
    }
  }

  async function executeJobInBackground(job, spec) {
    await yieldEventLoop()
    job.status = 'running'
    job.startedAt = new Date().toISOString()

    try {
      const sp = getPersistence()
      let requested = []
      let cachedEntries = null

      if (spec.kind === 'workspace') {
        const resolved = await resolveWorkspaceTargets(spec.workspaceFilter)
        requested = resolved.targetIds
        cachedEntries = resolved.entries
        job.skippedPinnedCount = resolved.skippedPinnedIds.length
        for (const sid of resolved.skippedRunningIds) {
          if (!job.skippedRunning.includes(sid)) job.skippedRunning.push(sid)
        }
      } else {
        requested = spec.sessionIds
      }

      job.totalTargets = requested.length
      if (requested.length === 0) {
        job.totalSteps = 0
        job.status = 'completed'
        job.finishedAt = new Date().toISOString()
        pruneJobs()
        return
      }

      let subagentIds = []
      if (job.includeSubagents) {
        try {
          const entries = cachedEntries || (await sp.list()).map(normalizePersistenceEntry).filter(Boolean)
          subagentIds = collectDescendantSubagents(requested, entries)
        } catch {
          subagentIds = []
        }
      }

      const subagentSet = new Set(subagentIds)
      const plan = [...subagentIds, ...requested.filter((id) => !subagentSet.has(id))]
      job.totalSteps = plan.length

      for (const id of plan) {
        await yieldEventLoop()
        try {
          const res = await deleteSingleSession(id, {
            mode: job.mode,
            stopRunning: job.stopRunning,
          })
          job.freedBytes += res.freedBytes || 0
          if (subagentSet.has(id)) {
            job.deletedSubagents.push(id)
          } else {
            job.deleted.push(id)
          }
        } catch (error) {
          if (
            spec.kind === 'workspace' &&
            !job.stopRunning &&
            (error?.code === 'SESSION_ACTIVE' || error?.code === 'DELETE_IN_PROGRESS')
          ) {
            if (!job.skippedRunning.includes(id)) job.skippedRunning.push(id)
          } else {
            job.failed.push({
              sessionId: id,
              isSubagent: subagentSet.has(id),
              status: error?.status || 500,
              code: error?.code || 'DELETE_FAILED',
              message: error?.message || String(error),
            })
          }
        }
        job.completedSteps += 1
      }

      const deletedAny = job.deleted.length > 0 || job.deletedSubagents.length > 0
      job.status = job.failed.length > 0 && !deletedAny ? 'failed' : 'completed'
      if (job.status === 'failed' && job.failed[0]?.message) {
        job.error = job.failed[0].message
      }
      job.finishedAt = new Date().toISOString()
      pruneJobs()
    } catch (error) {
      job.status = 'failed'
      job.error = error?.message || String(error)
      job.finishedAt = new Date().toISOString()
      pruneJobs()
    }
  }

  async function enqueueDeleteJob(spec = {}) {
    if (!spec || typeof spec !== 'object') {
      throw new CleanerError(400, 'INVALID_JOB_SPEC', 'Job payload is required')
    }

    const hasWorkspaceFilter = Boolean(spec.workspaceFilter && typeof spec.workspaceFilter === 'object')
    let normalizedSpec
    if (hasWorkspaceFilter) {
      const workspaceFilter = validateWorkspaceFilter({
        ...spec.workspaceFilter,
        stopRunning: spec.stopRunning === true || spec.workspaceFilter.stopRunning === true,
      })
      normalizedSpec = { kind: 'workspace', workspaceFilter }
    } else {
      const rawIds = Array.isArray(spec.sessionIds)
        ? spec.sessionIds
        : typeof spec.sessionId === 'string'
          ? [spec.sessionId]
          : []
      const sessionIds = [...new Set(rawIds.map(String).filter(isValidSessionId))]
      if (sessionIds.length === 0) {
        throw new CleanerError(400, 'INVALID_SESSION_ID', 'No valid session IDs provided')
      }
      normalizedSpec = { kind: 'sessions', sessionIds }
    }

    const settings = await configStore.read()
    const includeSubagents = typeof spec.includeSubagents === 'boolean'
      ? spec.includeSubagents
      : settings.deleteSubagents
    const mode = spec.mode === 'permanent' || spec.mode === 'recycle'
      ? spec.mode
      : settings.deleteMode
    const stopRunning = spec.stopRunning === true

    jobSeq += 1
    const id = `job-${jobSeq}-${Date.now()}`
    const job = {
      id,
      kind: normalizedSpec.kind,
      label: typeof spec.label === 'string' && spec.label.trim() ? spec.label.trim() : null,
      mode,
      includeSubagents,
      stopRunning,
      status: 'queued',
      createdAt: new Date().toISOString(),
      startedAt: null,
      finishedAt: null,
      totalTargets: normalizedSpec.kind === 'sessions' ? normalizedSpec.sessionIds.length : 0,
      totalSteps: normalizedSpec.kind === 'sessions' ? normalizedSpec.sessionIds.length : 0,
      completedSteps: 0,
      deleted: [],
      deletedSubagents: [],
      skippedPinnedCount: 0,
      skippedRunning: [],
      failed: [],
      freedBytes: 0,
      error: null,
    }
    jobs.set(id, job)
    pruneJobs()

    jobChain = jobChain.then(() => executeJobInBackground(job, normalizedSpec)).catch(() => {})
    return snapshotJob(job)
  }

  function getJob(jobId) {
    const job = jobs.get(String(jobId))
    return job ? snapshotJob(job) : null
  }

  function listJobs() {
    const list = []
    let activeCount = 0
    for (const job of jobs.values()) {
      if (job.status === 'queued' || job.status === 'running') activeCount += 1
      list.push(snapshotJob(job))
    }
    return { jobs: list, activeCount }
  }

  async function waitForAllJobs() {
    await jobChain
  }

  return {
    listInventory,
    previewDelete,
    resolveWorkspaceTargets,
    previewWorkspaceDelete,
    deleteSingleSession,
    deleteSessions,
    enqueueDeleteJob,
    getJob,
    listJobs,
    waitForAllJobs,
  }
}
