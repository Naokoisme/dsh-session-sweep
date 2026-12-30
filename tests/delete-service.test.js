import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { access, mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import vm from 'node:vm'
import { apply as applyHost } from '../index.js'
import { createConfigStore } from '../src/config-store.js'
import { createDeleteService } from '../src/delete-service.js'
import { deriveSessionDir } from '../src/path-guard.js'
import { createTrashDriver } from '../src/trash.js'

async function setupFixture() {
  const base = await mkdtemp(join(tmpdir(), 'dsc-int-'))
  const dshHome = join(base, '.dsh')
  const sessionsRoot = join(dshHome, 'sessions')
  const cacheDir = join(dshHome, 'storages', 'session_projcache', 'sessions')
  const projectDir = join(base, 'my-real-project')
  await mkdir(sessionsRoot, { recursive: true })
  await mkdir(cacheDir, { recursive: true })
  await mkdir(projectDir, { recursive: true })
  await writeFile(join(projectDir, 'important.txt'), 'DO NOT TOUCH')

  const sessionsMeta = new Map()
  const sessionEvents = new Map()
  const runningIds = new Set()
  const busyWriteIds = new Set()
  const detachedCalls = []
  const unarchivedCalls = []
  const unpinnedCalls = []
  const evictedCacheIds = []
  const archivedSet = new Set()
  const pinnedSet = new Set()

  async function addSession({
    id,
    cwd = projectDir,
    title = null,
    origin = undefined,
    parentSession = undefined,
    isSeeded = false,
    events = [{ type: 'user/message', data: { text: 'hi' } }],
    logSizePadding = 'x'.repeat(256),
    archived = false,
    pinned = false,
    running = false,
    busyWrite = false,
    withCache = true,
    createdAt = '2026-10-01T00:00:00.000Z',
    mtimeMs = null,
  }) {
    const dir = deriveSessionDir(sessionsRoot, cwd, id)
    await mkdir(dir, { recursive: true })
    const logPath = join(dir, 'session.v3.jsonl.zstd')
    await writeFile(logPath, logSizePadding, 'utf8')
    if (Number.isFinite(mtimeMs)) {
      const ts = new Date(mtimeMs)
      await utimes(logPath, ts, ts)
      await utimes(dir, ts, ts)
    }
    if (withCache) {
      await writeFile(join(cacheDir, `${id}.json`), JSON.stringify({ rows: { title: { title } } }), 'utf8')
    }
    const header = {
      id,
      cwd,
      title,
      origin,
      parentSession,
      isSeeded,
      createdAt,
    }
    sessionsMeta.set(id, {
      header,
      sizeBytes: logSizePadding.length,
      eventCount: events.length,
      revision: `rev-${id}`,
    })
    sessionEvents.set(id, events)
    if (archived) archivedSet.add(id)
    if (pinned) pinnedSet.add(id)
    if (running) runningIds.add(id)
    if (busyWrite) busyWriteIds.add(id)
    return { dir, logPath }
  }

  const sessionPersistence = {
    root: sessionsRoot,
    async list() {
      const alive = []
      for (const [id, snap] of sessionsMeta.entries()) {
        const dir = deriveSessionDir(sessionsRoot, snap.header.cwd, id)
        try {
          await access(dir)
          alive.push(snap)
        } catch {
          // gone from disk
        }
      }
      return alive
    },
    async stat(id) {
      const snap = sessionsMeta.get(id)
      if (!snap) return undefined
      const dir = deriveSessionDir(sessionsRoot, snap.header.cwd, id)
      try {
        await access(dir)
        return snap
      } catch {
        return undefined
      }
    },
    async open(id, mode) {
      if (mode === 'write' && busyWriteIds.has(id)) {
        const err = new Error(`Session "${id}" write ownership is already open`)
        err.code = 'EBUSY'
        throw err
      }
      return {
        async read(offset = 0, len = 100) {
          const evs = sessionEvents.get(id) || []
          return { events: evs.slice(offset, offset + len) }
        },
        async close() {},
      }
    },
  }

  const workspaceRegistry = {
    list() {
      return [
        {
          id: 'ws-1',
          path: projectDir,
          title: 'My Real Project',
          async detachSession(id) { detachedCalls.push(id) },
        },
      ]
    },
    get archivedSessionIds() { return [...archivedSet] },
    get pinnedSessionIds() { return [...pinnedSet] },
    async unarchiveSession(id) {
      unarchivedCalls.push(id)
      archivedSet.delete(id)
    },
    async unpinSession(id) {
      unpinnedCalls.push(id)
      pinnedSet.delete(id)
    },
  }

  const agents = {
    get(id) {
      if (!runningIds.has(id)) return undefined
      return {
        status: 'running',
        cancel() { runningIds.delete(id) },
      }
    },
  }

  const sessionProjectionCache = {
    table: {
      async delete(id) { evictedCacheIds.push(id) },
    },
  }

  const routes = new Map()
  const webServer = {
    register(entry) {
      if (routes.has(entry.path)) throw new Error(`duplicate exact route ${entry.path}`)
      routes.set(entry.path, entry.handler)
      return () => routes.delete(entry.path)
    },
  }

  const services = {
    sessionPersistence,
    workspaceRegistry,
    agents,
    sessionProjectionCache,
    webServer,
  }

  const ctx = {
    ...services,
    get(name) { return services[name] },
    async waterfall(event, payload) {
      if (event === 'workspace/session-activity' && runningIds.has(payload.sessionId)) {
        return [{ kind: 'agent' }]
      }
      return []
    },
    async parallel(event, payload) {
      if (event === 'workspace/session-stop') {
        for (const id of payload.sessionIds) runningIds.delete(id)
      }
    },
    effect(fn) {
      fn()
    },
  }

  const recycledPaths = []
  let failNextRecycle = false
  const trashDriver = createTrashDriver({
    dshHome,
    recycleTargets: async (targets) => {
      if (failNextRecycle) {
        failNextRecycle = false
        throw new Error('simulated recycle failure')
      }
      recycledPaths.push(...targets)
      for (const t of targets) {
        await rm(t, { recursive: true, force: true })
      }
    },
  })

  const configStore = createConfigStore(dshHome)
  const service = createDeleteService({ ctx, dshHome, configStore, trashDriver })

  return {
    base,
    dshHome,
    projectDir,
    cacheDir,
    ctx,
    routes,
    service,
    configStore,
    addSession,
    busyWriteIds,
    pinnedSet, archivedSet, runningIds, sessionEvents, sessionsMeta,
    recycledPaths,
    detachedCalls,
    unarchivedCalls,
    unpinnedCalls,
    evictedCacheIds,
    setFailNextRecycle: (v) => { failNextRecycle = v },
    cleanup: () => rm(base, { recursive: true, force: true }),
  }
}

test('delete-service cascades subagents, preserves forks & project files, cleans cache and workspace accounting', async () => {
  const fx = await setupFixture()
  try {
    const parent = await fx.addSession({ id: 'parent-1', title: 'Parent Chat', archived: true, pinned: true })
    const sub = await fx.addSession({ id: 'sub-1', origin: 'subagent', parentSession: 'parent-1', title: 'Helper' })
    const fork = await fx.addSession({ id: 'fork-1', parentSession: 'parent-1', isSeeded: true, title: 'Independent Fork' })
    await fx.addSession({ id: 'empty-1', title: 'Blank', events: [{ type: 'session' }] })

    const inv = await fx.service.listInventory()
    assert.equal(inv.storage.topLevelCount, 3)
    assert.equal(inv.storage.subagentCount, 1)
    assert.equal(inv.storage.emptyCount, 1)

    const parentRow = inv.items.find((x) => x.sessionId === 'parent-1')
    assert.equal(parentRow.subagentCount, 1)
    assert.ok(parentRow.totalSizeBytes > parentRow.sizeBytes)

    const preview = await fx.service.previewDelete(['parent-1'])
    assert.equal(preview.targets.length, 1)
    assert.deepEqual(preview.subagents.map((x) => x.sessionId), ['sub-1'])

    const res = await fx.service.deleteSessions(['parent-1'])
    assert.equal(res.ok, true)
    assert.deepEqual(res.deleted, ['parent-1'])
    assert.deepEqual(res.deletedSubagents, ['sub-1'])
    assert.equal(res.freedBytes, 0)
    assert.ok(res.recycledBytes > 0)

    // Parent and subagent are removed from disk; fork and real project file are untouched!
    await assert.rejects(() => access(parent.dir))
    await assert.rejects(() => access(sub.dir))
    await access(fork.dir)
    assert.equal(await readFile(join(fx.projectDir, 'important.txt'), 'utf8'), 'DO NOT TOUCH')

    // Projection cache files were sent to recycle and table entries evicted.
    await assert.rejects(() => access(join(fx.cacheDir, 'parent-1.json')))
    await assert.rejects(() => access(join(fx.cacheDir, 'sub-1.json')))
    assert.ok(fx.evictedCacheIds.includes('parent-1'))
    assert.ok(fx.evictedCacheIds.includes('sub-1'))

    // Workspace accounting cleaned for both.
    assert.ok(fx.detachedCalls.includes('parent-1'))
    assert.ok(fx.detachedCalls.includes('sub-1'))
    assert.ok(fx.unarchivedCalls.includes('parent-1'))
    assert.ok(fx.unpinnedCalls.includes('parent-1'))
  } finally {
    await fx.cleanup()
  }
})

test('delete-service refuses active sessions unless stopRunning is true, and refuses busy writers', async () => {
  const fx = await setupFixture()
  try {
    const active = await fx.addSession({ id: 'run-1', title: 'Running', running: true })
    await fx.addSession({ id: 'busy-1', title: 'Busy', busyWrite: true })

    // Running session refused by default.
    const r1 = await fx.service.deleteSessions(['run-1'])
    assert.equal(r1.ok, false)
    assert.equal(r1.failed[0].code, 'SESSION_ACTIVE')
    await access(active.dir)

    // With stopRunning: true, stops and deletes cleanly.
    const r2 = await fx.service.deleteSessions(['run-1'], { stopRunning: true })
    assert.equal(r2.ok, true)
    await assert.rejects(() => access(active.dir))

    // Busy write handle returns SESSION_BUSY after retries.
    const r3 = await fx.service.deleteSessions(['busy-1'])
    assert.equal(r3.ok, false)
    assert.equal(r3.failed[0].code, 'SESSION_BUSY')
  } finally {
    await fx.cleanup()
  }
})

test('delete-service rolls back staged session directory if recycle bin delivery fails', async () => {
  const fx = await setupFixture()
  try {
    const sess = await fx.addSession({ id: 'rollback-1', title: 'Keep Me Safe' })
    fx.setFailNextRecycle(true)

    const res = await fx.service.deleteSessions(['rollback-1'])
    assert.equal(res.ok, false)
    assert.equal(res.failed[0].code, 'DELETE_IO_FAILED')

    // Original directory and log must be restored intact!
    await access(sess.logPath)
  } finally {
    await fx.cleanup()
  }
})

test('host HTTP routes enforce loopback-only access and handle settings/inventory endpoints', async () => {
  const fx = await setupFixture()
  const prevHome = process.env.DSH_HOME
  process.env.DSH_HOME = fx.dshHome
  try {
    await fx.addSession({ id: 'http-1', title: 'Via HTTP' })
    applyHost(fx.ctx)

    async function invoke(path, { method = 'GET', remoteAddress = '127.0.0.1', origin = 'http://127.0.0.1:3000', body } = {}) {
      const handler = fx.routes.get(`/api/dsh-session-sweep${path}`)
      assert.ok(handler, `missing route ${path}`)
      const req = new EventEmitter()
      req.method = method
      req.socket = { remoteAddress }
      req.headers = { host: '127.0.0.1:3000', origin }
      req.destroy = () => {}

      let status = 0
      let raw = ''
      const res = {
        writeHead(s) { status = s },
        end(chunk) { raw = chunk || '' },
      }
      const p = handler(req, res)
      queueMicrotask(() => {
        if (body !== undefined) req.emit('data', Buffer.from(JSON.stringify(body)))
        req.emit('end')
      })
      await p
      return { status, json: JSON.parse(raw) }
    }

    // Non-loopback remote address is rejected with 403.
    const blocked = await invoke('/settings', { remoteAddress: '192.168.1.50' })
    assert.equal(blocked.status, 403)

    // Cross-origin header is rejected with 403.
    const badOrigin = await invoke('/settings', { origin: 'https://evil.example.com' })
    assert.equal(badOrigin.status, 403)

    // GET & POST settings work.
    const s1 = await invoke('/settings')
    assert.equal(s1.status, 200)
    assert.equal(s1.json.settings.deleteMode, 'recycle')

    const s2 = await invoke('/settings', { method: 'POST', body: { deleteMode: 'permanent', staleDays: 14 } })
    assert.equal(s2.status, 200)
    assert.equal(s2.json.settings.deleteMode, 'permanent')
    assert.equal(s2.json.settings.staleDays, 14)

    // GET inventory lists our fixture session.
    const inv = await invoke('/inventory')
    assert.equal(inv.status, 200)
    assert.equal(inv.json.items.length, 1)
    assert.equal(inv.json.items[0].sessionId, 'http-1')
  } finally {
    if (prevHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevHome
    await fx.cleanup()
  }
})

test('delete-service supports legacy v0/v2 sessions without eventCount and stays fast', async () => {
  const fx = await setupFixture()
  try {
    // Legacy v0 session (session.jsonl, no eventCount in list snapshot, no cwd)
    const legacyDir = deriveSessionDir(join(fx.dshHome, 'sessions'), null, 'legacy-v0')
    await mkdir(legacyDir, { recursive: true })
    await writeFile(join(legacyDir, 'session.jsonl'), '{"type":"session"}\n{"type":"user/message","data":{"text":"old"}}\n'.repeat(120), 'utf8')

    // Override list to mimic DSH 0.2.2 snapshots where eventCount is absent.
    const origList = fx.ctx.sessionPersistence.list
    let openReadCalls = 0
    const origOpen = fx.ctx.sessionPersistence.open
    fx.ctx.sessionPersistence.open = async (id, mode) => {
      if (mode === 'read') openReadCalls += 1
      return origOpen(id, mode)
    }
    fx.ctx.sessionPersistence.list = async () => {
      const base = await origList()
      return [
        ...base,
        { header: { id: 'legacy-v0', createdAt: '2026-08-01T00:00:00Z' }, sizeBytes: 6000, revision: 'rev-legacy' },
      ]
    }
    fx.ctx.sessionPersistence.stat = async (id) => {
      if (id === 'legacy-v0') {
        try {
          await access(legacyDir)
          return { header: { id: 'legacy-v0', createdAt: '2026-08-01T00:00:00Z' }, sizeBytes: 6000 }
        } catch {
          return undefined
        }
      }
      return undefined
    }

    const inv = await fx.service.listInventory()
    const item = inv.items.find((x) => x.sessionId === 'legacy-v0')
    assert.ok(item)
    assert.equal(item.canDeleteOnDisk, true)
    assert.equal(item.isEmpty, false)
    // Large (>4KB) legacy log was NOT decompressed during inventory scan!
    assert.equal(openReadCalls, 0)

    const del = await fx.service.deleteSessions(['legacy-v0'])
    assert.equal(del.ok, true)
    await assert.rejects(() => access(legacyDir))
  } finally {
    await fx.cleanup()
  }
})

test('client.js loads cleanly without @deepseek-ai imports and registers 0.2.2 contextMenus + fallback slots', async () => {
  const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')
  let loaded = null
  const registeredSlots = []
  const registeredMenus = []

  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(entry) { loaded = entry },
      },
      addEventListener() {},
      removeEventListener() {},
    },
    navigator: { language: 'zh-CN' },
    fetch: async () => ({ ok: true, json: async () => ({ ok: true, settings: { deleteMode: 'recycle', confirmBeforeDelete: true, deleteSubagents: true, staleDays: 30 } }) }),
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    URL,
    console,
  }

  vm.runInNewContext(source, sandbox, { filename: 'client.js' })
  assert.ok(loaded, 'client module did not register')
  assert.equal(loaded.id, 'dsh-session-sweep')

  // Verify client NEVER requires any @deepseek-ai/* internal package.
  const requiredModules = []
  const mod = loaded.factory((id) => {
    requiredModules.push(id)
    if (id === 'react') {
      return {
        createElement: () => null,
        Fragment: Symbol('Fragment'),
        useCallback: (fn) => fn,
        useEffect: () => {},
        useMemo: (fn) => fn(),
        useState: (v) => [v, () => {}],
        useSyncExternalStore: (_sub, get) => get(),
      }
    }
    if (id === 'react-dom') {
      return {
        createPortal: (node) => node,
      }
    }
    throw new Error(`Forbidden require of internal module: ${id}`)
  })

  assert.ok(requiredModules.every((id) => !id.startsWith('@deepseek-ai/')))
  assert.deepEqual(requiredModules, ['react', 'react-dom'])
  assert.deepEqual([...mod.inject], ['slots'])

  const slotsApi = {
    inject(_name, fn) {
      const res = fn()
      if (res && typeof res[Symbol.iterator] === 'function') {
        for (const _ of res) { /* consume generator */ }
      }
      return () => {}
    },
    register(opts) {
      registeredSlots.push(`${opts.name}:${opts.id || opts.key}`)
      return () => {}
    },
  }
  const contextMenusApi = {
    register(opts) {
      registeredMenus.push(`${opts.target}:${opts.id}`)
      const items = opts.resolve({ sessionId: 'sess-demo', workspaceId: 'ws-1', path: 'C:/demo', displayTitle: 'Demo' })
      assert.ok(Array.isArray(items) && items.length >= 1)
      return () => {}
    },
  }

  const disposers = []
  const mockCtx = {
    slots: slotsApi,
    contextMenus: contextMenusApi,
    effect(fn) {
      const d = fn()
      if (typeof d === 'function') disposers.push(d)
    },
    get(name) {
      if (name === 'slots') return slotsApi
      if (name === 'contextMenus') return contextMenusApi
      if (name === 'locale') return { getSnapshot: () => ({ locale: 'zh-CN' }) }
      return null
    },
  }

  mod.apply(mockCtx)
  assert.ok(registeredMenus.includes('session:dsh-session-sweep.delete'))
  assert.ok(registeredMenus.includes('session:dsh-session-sweep.multi-select'))
  assert.ok(registeredMenus.includes('workspace:dsh-session-sweep.workspace-clean'))
  assert.ok(registeredMenus.includes('dsh-session-sweep.ungrouped:dsh-session-sweep.ungrouped-clean'))
  assert.ok(registeredSlots.includes('contextMenu.icon:dsh-session-sweep.trash'))
  assert.ok(registeredSlots.includes('contextMenu.icon:dsh-session-sweep.select'))
  assert.ok(registeredSlots.includes('contextMenu.icon:dsh-session-sweep.clock'))
  assert.ok(registeredSlots.includes('settings.section.icon:session-sweep'))
  assert.ok(registeredSlots.includes('sidebar.footer.action:session-sweep.batch-bar'))
  assert.ok(registeredSlots.includes('shell.overlay:session-sweep.overlay'))
  assert.ok(registeredSlots.includes('shell.overlay:session-sweep.progress'))
  assert.ok(registeredSlots.includes('settings.section:session-sweep'))
  for (const d of disposers) d()
})

test('client.js preserves store.settings across consecutive single and multi-select deletes', async () => {
  const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')
  let loaded = null
  const slotComponents = new Map()
  const menuProviders = new Map()
  const apiCalls = []
  const prefs = { deleteMode: 'recycle', confirmBeforeDelete: true, deleteSubagents: true, staleDays: 30 }

  const h = (type, props, ...children) => ({ type, props: props || {}, children: children.flat() })
  const findNode = (node, pred) => {
    if (!node || typeof node !== 'object') return null
    if (pred(node)) return node
    for (const child of node.children || []) {
      const hit = findNode(child, pred)
      if (hit) return hit
    }
    return null
  }

  const sandbox = {
    window: {
      __ModuleLoader__: { load(entry) { loaded = entry } },
      addEventListener() {},
      removeEventListener() {},
    },
    navigator: { language: 'zh-CN' },
    fetch: async (url, opts) => {
      const body = opts?.body ? JSON.parse(opts.body) : null
      apiCalls.push({ url, method: opts?.method || 'GET', body })
      if (url.endsWith('/settings')) {
        return {
          ok: true,
          json: async () => ({
            ok: true,
            settings: prefs,
            platform: 'win32',
          }),
        }
      }
      if (url.endsWith('/preview')) {
        const ids = body?.sessionIds || []
        if (ids[0] === 'err' || body.includeSubagents === false) throw new Error('preview failed')
        return {
          ok: true,
          json: async () => ({
            ok: true,
            plan: {
              planId: `preview-${ids[0]}`,
              mode: body?.mode || 'recycle',
              includeSubagents: body?.includeSubagents !== false,
              targets: ids.map((id) => ({ sessionId: id, title: `Title-${id}`, sizeBytes: 128 })),
              subagents: [],
              totalSessions: ids.length,
              totalBytes: ids.length * 128,
              hasRunning: false,
              runningIds: [],
            },
          }),
        }
      }
      if (url.endsWith('/jobs') && (opts?.method || 'GET') === 'POST') {
        const deleted = [body.planId.replace('preview-', '')]
        return {
          ok: true,
          status: 202,
          json: async () => ({
            ok: true,
            accepted: true,
            job: {
              id: `job-${apiCalls.length}`,
              kind: body?.workspaceFilter ? 'workspace' : 'sessions',
              mode: body?.mode || 'recycle',
              status: 'completed',
              deleted,
              deletedSubagents: [],
              skippedRunning: [],
              failed: [],
              freedBytes: deleted.length * 128,
            },
          }),
        }
      }
      if (url.endsWith('/jobs') && (opts?.method || 'GET') === 'GET') {
        return { ok: true, json: async () => ({ ok: true, jobs: [], activeCount: 0 }) }
      }
      if (url.endsWith('/delete') || url.endsWith('/delete-batch')) {
        const deleted = body?.sessionId ? [body.sessionId] : (body?.sessionIds || [])
        return {
          ok: true,
          json: async () => ({ ok: true, mode: body?.mode || 'recycle', deleted, deletedSubagents: [], failed: [], freedBytes: deleted.length * 128 }),
        }
      }
      return { ok: true, json: async () => ({ ok: true }) }
    },
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    URL,
    console,
  }

  vm.runInNewContext(source, sandbox, { filename: 'client.js' })
  const mod = loaded.factory((id) => {
    if (id === 'react') {
      return {
        createElement: h,
        Fragment: Symbol('Fragment'),
        useCallback: (fn) => fn,
        useEffect: () => {},
        useMemo: (fn) => fn(),
        useState: (v) => [v, () => {}],
        useSyncExternalStore: (_sub, get) => get(),
      }
    }
    if (id === 'react-dom') return { createPortal: (node) => node }
    throw new Error(`Unexpected require: ${id}`)
  })

  const slotsApi = {
    inject(_name, fn) {
      const res = fn()
      if (res && typeof res[Symbol.iterator] === 'function') {
        for (const _ of res) { /* consume */ }
      }
      return () => {}
    },
    register(opts, comp) {
      slotComponents.set(`${opts.name}:${opts.id || opts.key}`, comp)
      return () => {}
    },
  }
  const contextMenusApi = {
    register(opts) {
      menuProviders.set(opts.id, opts)
      return () => {}
    },
  }
  const mockCtx = {
    slots: slotsApi,
    contextMenus: contextMenusApi,
    effect(fn) { fn() },
    get(name) {
      if (name === 'slots') return slotsApi
      if (name === 'contextMenus') return contextMenusApi
      if (name === 'locale') return { getSnapshot: () => ({ locale: 'zh-CN' }) }
      return null
    },
  }

  mod.apply(mockCtx)
  await new Promise((r) => setTimeout(r, 10))

  const ConfirmOverlay = slotComponents.get('shell.overlay:session-sweep.overlay')
  const BatchBar = slotComponents.get('sidebar.footer.action:session-sweep.batch-bar')
  const deleteMenu = menuProviders.get('dsh-session-sweep.delete')
  const multiMenu = menuProviders.get('dsh-session-sweep.multi-select')

  const confirm = () => findNode(ConfirmOverlay(), n => n.props?.className?.includes('dsc-danger-btn'))
  deleteMenu.resolve({ sessionId: 'err' })[0].run()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(confirm().props.disabled, true)
  confirm().props.onClick()
  assert.ok(findNode(ConfirmOverlay(), n => n.type === 'button' && n.children.includes('重新扫描')))
  deleteMenu.resolve({ sessionId: 'toggle' })[0].run()
  await new Promise(resolve => setImmediate(resolve))
  const stale = confirm()
  findNode(ConfirmOverlay(), n => n.props?.type === 'checkbox').props.onChange({ target: { checked: false } })
  assert.equal(confirm().props.disabled, true)
  await new Promise(resolve => setImmediate(resolve))
  stale.props.onClick()
  assert.equal(confirm().props.disabled, true)
  assert.ok(!apiCalls.some(c => c.url.endsWith('/jobs') && c.method === 'POST'))

  // 1st delete: open modal -> confirm -> modal closes immediately & background job is enqueued.
  deleteMenu.resolve({ sessionId: 'sess-1', displayTitle: 'One' })[0].run()
  await new Promise((r) => setTimeout(r, 10))
  const modal1 = ConfirmOverlay()
  const confirmBtn1 = findNode(modal1, (n) => n.type === 'button' && String(n.props.className || '').includes('dsc-danger-btn'))
  assert.ok(confirmBtn1, '1st delete confirmation modal must render confirm button')
  confirmBtn1.props.onClick()
  // Modal must close synchronously without blocking on backend I/O!
  const afterClickOverlay = ConfirmOverlay()
  assert.equal(findNode(afterClickOverlay, (n) => n.props?.role === 'dialog'), null, 'modal must close immediately on confirm')
  await new Promise((r) => setTimeout(r, 15))
  assert.ok(apiCalls.some(c => c.url.endsWith('/jobs') && c.method === 'POST' && c.body?.planId === 'preview-sess-1' && c.body.confirmedCount === 1))

  // 2nd consecutive single delete: store.settings must still be intact and modal must open!
  deleteMenu.resolve({ sessionId: 'sess-2', displayTitle: 'Two' })[0].run()
  await new Promise((r) => setTimeout(r, 10))
  const modal2 = ConfirmOverlay()
  const confirmBtn2 = findNode(modal2, (n) => n.type === 'button' && String(n.props.className || '').includes('dsc-danger-btn'))
  assert.ok(confirmBtn2, '2nd consecutive single delete modal must open without crashing')
  const closeBtn2 = findNode(modal2, (n) => n.type === 'button' && String(n.props.className || '').includes('dsc-modal-close'))
  closeBtn2.props.onClick()

  // Multi-select delete right after a completed delete must also open confirmation modal!
  multiMenu.resolve({ sessionId: 'sess-3' })[0].run()
  const barTree = BatchBar({ wide: true })
  const batchDeleteBtn = findNode(barTree, (n) => n.type === 'button' && String(n.props.className || '').includes('dsc-danger-btn'))
  assert.ok(batchDeleteBtn, 'multi-select batch bar delete button must render')
  batchDeleteBtn.props.onClick()
  await new Promise((r) => setTimeout(r, 10))
  const modal3 = ConfirmOverlay()
  const confirmBtn3 = findNode(modal3, (n) => n.type === 'button' && String(n.props.className || '').includes('dsc-danger-btn'))
  assert.ok(confirmBtn3, 'multi-select delete modal after prior delete must open cleanly')

  prefs.deleteMode = 'permanent'
  prefs.confirmBeforeDelete = false
  deleteMenu.resolve({ sessionId: 'permanent' })[0].run()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(confirm().props.disabled, true, 'cannot skip permanent confirmation')
  const quantity = () => findNode(ConfirmOverlay(), n => n.props?.inputMode === 'numeric')
  quantity().props.onChange({ target: { value: '2' } })
  assert.equal(confirm().props.disabled, true)
  quantity().props.onChange({ target: { value: '1' } })
  const permanent = confirm()
  assert.equal(permanent.props.disabled, false)
  permanent.props.onClick()
  permanent.props.onClick()
  assert.equal(apiCalls.filter(c => c.body?.planId === 'preview-permanent').length, 1)

  // No client error should have been reported.
  const errorReports = apiCalls.filter((c) => c.url.endsWith('/client-status') && c.body?.lastError)
  assert.deepEqual(errorReports, [])
})

test('delete-service releases a Cordis 4.2 session via the root symbol without reading ctx.root', async () => {
  const fx = await setupFixture()
  try {
    const id = 'session-cordis-root'
    const { dir } = await fx.addSession({ id, busyWrite: true })
    let legacyReads = 0
    Object.defineProperty(fx.ctx, 'root', {
      get() {
        legacyReads++
        throw new Error('cannot get property "root" without inject')
      },
    })
    const release = () => fx.busyWriteIds.delete(id)
    release[Symbol.for('cordis.effect')] = { label: `agentLoop.lifecycle(${id})` }
    fx.ctx[Symbol.for('cordis.root')] = {
      registry: new Map([['owner', { fibers: [{ _disposables: [release] }] }]]),
    }

    const result = await fx.service.deleteSessions([id])
    assert.deepEqual(result.failed, [])
    assert.deepEqual(result.deleted, [id])
    assert.equal(legacyReads, 0)
    await assert.rejects(() => access(dir), { code: 'ENOENT' })
  } finally {
    await fx.cleanup()
  }
})

test('delete-service releases idle in-process live agent write handles via Cordis lifecycle effect and handles external SessionAlreadyOwnedError', async () => {
  const fx = await setupFixture()
  try {
    const EFFECT_SYM = Symbol.for('cordis.effect')
    const liveOwnedIds = new Set()
    const externalOwnedIds = new Set()
    const liveAgentsMap = new Map()
    const liveSessionsMap = new Map()
    const ownerDisposables = new Set()
    const loopDisposables = new Set()
    let detachWriteFlushed = false

    // Override persistence.open to throw DSH's exact SessionAlreadyOwnedError (without .code).
    const baseOpen = fx.ctx.sessionPersistence.open
    fx.ctx.sessionPersistence.open = async (id, mode) => {
      if (mode === 'write' && (liveOwnedIds.has(id) || externalOwnedIds.has(id))) {
        const err = new Error(`session "${id}" is already owned by an active write handle`)
        err.name = 'SessionAlreadyOwnedError'
        throw err
      }
      return baseOpen(id, mode)
    }

    // Wire realistic Cordis registry + projectionCache enqueue queue.
    let queueTail = Promise.resolve()
    const projCachePathFor = (id) => join(fx.cacheDir, `${id}.json`)
    fx.ctx.sessionProjectionCache.table.host = {
      enqueue(fn) {
        const next = queueTail.then(fn)
        queueTail = next.catch(() => {})
        return next
      },
    }

    const baseAgentsGet = fx.ctx.agents.get
    fx.ctx.agents.get = (id) => liveAgentsMap.get(id) ?? baseAgentsGet(id)
    fx.ctx.sessions = {
      get: (id) => liveSessionsMap.get(id),
    }
    fx.ctx.sessionTitle = {
      get: (session) => session?.__title ? { title: session.__title } : undefined,
    }
    fx.ctx.root = {
      registry: {
        values: () => [{
          fibers: new Set([{ _disposables: ownerDisposables }]),
        }],
      },
    }
    const baseGet = fx.ctx.get
    fx.ctx.get = (name) => {
      if (name === 'sessions') return fx.ctx.sessions
      if (name === 'sessionTitle') return fx.ctx.sessionTitle
      return baseGet(name)
    }

    // 1. Live idle session owned via ownerCtx `agentLoop.lifecycle(id)` + DSH v7 projcache format.
    const live1 = await fx.addSession({ id: 'session-live-lifecycle', title: null, withCache: false })
    await writeFile(projCachePathFor('session-live-lifecycle'), JSON.stringify({
      version: 7,
      record: {
        identity: { formatVersion: 4 },
        rows: {
          title: { ver: 1, seq: 23, val: '聊斋志异介绍' },
        },
      },
    }), 'utf8')
    liveOwnedIds.add('session-live-lifecycle')
    liveSessionsMap.set('session-live-lifecycle', {
      id: 'session-live-lifecycle',
      header: { id: 'session-live-lifecycle', cwd: fx.projectDir },
      __title: '聊斋志异介绍',
    })
    liveAgentsMap.set('session-live-lifecycle', {
      id: 'session-live-lifecycle',
      status: 'idle',
      async whenIdle() {},
      loopCtx: { fiber: { _disposables: loopDisposables } },
    })
    let lifecycleDisposed = false
    const lifecycleDisposer = async () => {
      lifecycleDisposed = true
      liveOwnedIds.delete('session-live-lifecycle')
      liveAgentsMap.delete('session-live-lifecycle')
      liveSessionsMap.delete('session-live-lifecycle')
      ownerDisposables.delete(lifecycleDisposer)
      // Simulate DSH's `session/disposed` -> `sessionProjectionCache.flushSoft` async write!
      fx.ctx.sessionProjectionCache.table.host.enqueue(async () => {
        await new Promise((r) => setTimeout(r, 25))
        detachWriteFlushed = true
        await writeFile(projCachePathFor('session-live-lifecycle'), JSON.stringify({ version: 7, flushed: true }), 'utf8')
      })
    }
    lifecycleDisposer[EFFECT_SYM] = { label: 'agentLoop.lifecycle(session-live-lifecycle)', children: [] }
    ownerDisposables.add(lifecycleDisposer)

    // Preview must resolve real title from live session / v7 projcache instead of null.
    const preview = await fx.service.previewDelete(['session-live-lifecycle'])
    assert.equal(preview.targets[0].title, '聊斋志异介绍')

    // Deletion must unload the idle live agent, wait for detach flush, and delete both dir & cache file.
    const res1 = await fx.service.deleteSessions(['session-live-lifecycle'])
    assert.equal(res1.ok, true)
    assert.equal(lifecycleDisposed, true)
    assert.equal(detachWriteFlushed, true)
    assert.deepEqual(res1.deleted, ['session-live-lifecycle'])
    await assert.rejects(() => access(live1.dir))
    await assert.rejects(() => access(projCachePathFor('session-live-lifecycle')))

    // 2. Fallback: idle session whose disposer is only reachable via `agent.loopCtx.fiber` (`agentLoop.scope(id)`).
    const live2 = await fx.addSession({ id: 'session-live-scope', title: 'Scope Only' })
    liveOwnedIds.add('session-live-scope')
    liveAgentsMap.set('session-live-scope', {
      id: 'session-live-scope',
      status: 'idle',
      loopCtx: { fiber: { _disposables: loopDisposables } },
    })
    const scopeDisposer = async () => {
      liveOwnedIds.delete('session-live-scope')
      liveAgentsMap.delete('session-live-scope')
      loopDisposables.delete(scopeDisposer)
    }
    scopeDisposer[EFFECT_SYM] = { label: 'agentLoop.scope(session-live-scope)', children: [] }
    loopDisposables.add(scopeDisposer)

    const res2 = await fx.service.deleteSessions(['session-live-scope'])
    assert.equal(res2.ok, true)
    await assert.rejects(() => access(live2.dir))

    // 3. Cold session with DSH v7 projcache JSON resolves title from disk cache.
    await fx.addSession({ id: 'session-cold-v7', title: null, withCache: false })
    await writeFile(projCachePathFor('session-cold-v7'), JSON.stringify({
      version: 7,
      record: {
        rows: {
          title: { ver: 1, seq: 12, val: '历史归档对话' },
        },
      },
    }), 'utf8')
    const coldPreview = await fx.service.previewDelete(['session-cold-v7'])
    assert.equal(coldPreview.targets[0].title, '历史归档对话')

    // 4. External process holding `SessionAlreadyOwnedError` (not in-process) is refused cleanly with 409 SESSION_BUSY.
    const ext = await fx.addSession({ id: 'session-external-owner', title: 'External' })
    externalOwnedIds.add('session-external-owner')
    const resExt = await fx.service.deleteSessions(['session-external-owner'])
    assert.equal(resExt.ok, false)
    assert.equal(resExt.failed[0].status, 409)
    assert.equal(resExt.failed[0].code, 'SESSION_BUSY')
    await access(ext.dir)
  } finally {
    await fx.cleanup()
  }
})

test('delete-service allows safely deleting a corrupt session log when open() throws SessionFormatError', async () => {
  const fx = await setupFixture()
  try {
    const baseOpen = fx.ctx.sessionPersistence.open
    fx.ctx.sessionPersistence.open = async (id, mode) => {
      if (id === 'session-corrupt-v4') {
        const err = new Error(`session "${id}": stored log is corrupt: SessionFormatError: invalid source`)
        err.name = 'SessionFormatError'
        throw err
      }
      return baseOpen(id, mode)
    }
    const corrupt = await fx.addSession({ id: 'session-corrupt-v4', title: 'Corrupt' })
    const res = await fx.service.deleteSessions(['session-corrupt-v4'])
    assert.equal(res.ok, true)
    assert.deepEqual(res.deleted, ['session-corrupt-v4'])
    await assert.rejects(() => access(corrupt.dir))
  } finally {
    await fx.cleanup()
  }
})

test('workspace & ungrouped time-range preview respects explicit sessionIds, age cutoff, skipPinned, and running sessions', async () => {
  const fx = await setupFixture()
  try {
    const DAY = 24 * 60 * 60 * 1000
    const nowMs = Date.parse('2026-12-09T12:00:00.000Z')
    const oldMs = nowMs - 5 * DAY
    const recentMs = nowMs - 1 * DAY

    // Override workspaceRegistry with realistic DSH 0.2.2 explicit `ws.sessionIds` membership.
    const wsSessionIds = ['ws-old-1', 'ws-recent-1']
    fx.ctx.workspaceRegistry.list = () => [{
      id: 'ws-1',
      path: fx.projectDir,
      title: 'My Real Project',
      get sessionIds() { return wsSessionIds },
      async detachSession(id) {
        fx.detachedCalls.push(id)
        const idx = wsSessionIds.indexOf(id)
        if (idx >= 0) wsSessionIds.splice(idx, 1)
      },
    }]

    // Named workspace sessions
    await fx.addSession({ id: 'ws-old-1', title: 'WS Old', createdAt: new Date(oldMs).toISOString(), mtimeMs: oldMs })
    await fx.addSession({ id: 'ws-recent-1', title: 'WS Recent', createdAt: new Date(recentMs).toISOString(), mtimeMs: recentMs })

    // Ungrouped sessions (including one that still has a non-empty cwd, matching DSH sidebar stray behavior!)
    await fx.addSession({ id: 'ug-old-1', cwd: null, title: 'UG Old Plain', createdAt: new Date(oldMs).toISOString(), mtimeMs: oldMs })
    await fx.addSession({ id: 'ug-old-stray', cwd: fx.projectDir, title: 'UG Old Stray CWD', createdAt: new Date(oldMs).toISOString(), mtimeMs: oldMs })
    await fx.addSession({ id: 'ug-old-sub', cwd: null, origin: 'subagent', parentSession: 'ug-old-1', title: 'Sub', createdAt: new Date(oldMs).toISOString(), mtimeMs: oldMs })
    await fx.addSession({ id: 'ug-old-pinned', cwd: null, title: 'UG Pinned', pinned: true, createdAt: new Date(oldMs).toISOString(), mtimeMs: oldMs })
    await fx.addSession({ id: 'ug-old-running', cwd: null, title: 'UG Running', running: true, createdAt: new Date(oldMs).toISOString(), mtimeMs: oldMs })
    await fx.addSession({ id: 'ug-recent-1', cwd: null, title: 'UG Recent', createdAt: new Date(recentMs).toISOString(), mtimeMs: recentMs })

    // 1. Ungrouped, older than 3 days, default skipPinned=true
    await fx.configStore.update({ keepRecent: 0 })
    const ugPlan = await fx.service.previewWorkspaceDelete({
      ungrouped: true,
      olderThanDays: 3,
      nowMs,
    })
    assert.deepEqual(ugPlan.targets.map((t) => t.sessionId).sort(), ['ug-old-1', 'ug-old-stray'])
    assert.deepEqual(ugPlan.subagents.map((s) => s.sessionId), ['ug-old-sub'])
    assert.equal(ugPlan.skippedPinnedCount, 1)
    assert.equal(ugPlan.skippedRunningCount, 1)
    assert.equal(ugPlan.totalSessions, 3)

    // 2. Ungrouped with skipPinned=false includes the pinned session
    const ugWithPinned = await fx.service.previewWorkspaceDelete({
      ungrouped: true,
      olderThanDays: 3,
      skipPinned: false,
      nowMs,
    })
    assert.deepEqual(ugWithPinned.targets.map((t) => t.sessionId).sort(), ['ug-old-1', 'ug-old-pinned', 'ug-old-stray'])
    assert.equal(ugWithPinned.skippedPinnedCount, 0)

    // 3. Named workspace ws-1, older than 3 days -> matches ONLY ws-old-1
    const wsPlan = await fx.service.previewWorkspaceDelete({
      workspaceId: 'ws-1',
      workspacePath: fx.projectDir,
      olderThanDays: 3,
      nowMs,
    })
    assert.deepEqual(wsPlan.targets.map((t) => t.sessionId), ['ws-old-1'])
    assert.equal(wsPlan.workspace.label, 'My Real Project')

    // 4. Empty match (olderThanDays: 30) returns cleanly with 0 targets instead of throwing
    const emptyPlan = await fx.service.previewWorkspaceDelete({
      ungrouped: true,
      olderThanDays: 30,
      nowMs,
    })
    assert.equal(emptyPlan.targets.length, 0)
    assert.equal(emptyPlan.totalSessions, 0)

    // 5. Inventory classifies ug-old-stray as ungrouped (`__ungrouped__`) to match DSH sidebar
    const inv = await fx.service.listInventory()
    const strayItem = inv.items.find((x) => x.sessionId === 'ug-old-stray')
    assert.equal(strayItem.workspaceKey, '__ungrouped__')
    assert.equal(strayItem.workspaceId, null)
  } finally {
    await fx.cleanup()
  }
})

test('background silent job queue returns HTTP 202 immediately and executes single + workspace deletions asynchronously', async () => {
  const fx = await setupFixture()
  const prevHome = process.env.DSH_HOME
  try {
    const DAY = 24 * 60 * 60 * 1000
    const nowMs = Date.parse('2026-12-09T12:00:00.000Z')
    const oldMs = nowMs - 5 * DAY
    const recentMs = nowMs - 1 * DAY

    // Slow trash driver (50ms per delete) to prove enqueue returns immediately BEFORE disk work finishes.
    const slowRecycled = []
    const slowTrashDriver = createTrashDriver({
      dshHome: fx.dshHome,
      recycleTargets: async (targets) => {
        await new Promise((r) => setTimeout(r, 50))
        slowRecycled.push(...targets)
        for (const t of targets) await rm(t, { recursive: true, force: true })
      },
    })
    const bgService = createDeleteService({
      ctx: fx.ctx,
      dshHome: fx.dshHome,
      configStore: fx.configStore,
      trashDriver: slowTrashDriver,
      undoMs: 0,
    })

    const s1 = await fx.addSession({ id: 'bg-single-1', title: 'Single', createdAt: new Date(recentMs).toISOString(), mtimeMs: recentMs })
    const ugOld = await fx.addSession({ id: 'bg-ug-old', cwd: null, title: 'UG Old', createdAt: new Date(oldMs).toISOString(), mtimeMs: oldMs })
    const ugSub = await fx.addSession({ id: 'bg-ug-sub', cwd: null, origin: 'subagent', parentSession: 'bg-ug-old', createdAt: new Date(oldMs).toISOString(), mtimeMs: oldMs })
    const ugRun = await fx.addSession({ id: 'bg-ug-running', cwd: null, title: 'UG Running', running: true, createdAt: new Date(oldMs).toISOString(), mtimeMs: oldMs })
    const ugNew = await fx.addSession({ id: 'bg-ug-new', cwd: null, title: 'UG New', createdAt: new Date(recentMs).toISOString(), mtimeMs: recentMs })

    // Enqueue single-session job + workspace age job back-to-back.
    const single = await bgService.previewDelete(['bg-single-1'])
    const workspace = await bgService.previewWorkspaceDelete({ ungrouped: true, olderThanDays: 3, skipPinned: true, keepRecent: 0, nowMs })
    const t0 = Date.now()
    const job1 = await bgService.enqueueDeleteJob(confirmPlan(single))
    const job2 = await bgService.enqueueDeleteJob(confirmPlan(workspace))
    const enqueueElapsed = Date.now() - t0
    assert.equal(job1.status, 'queued')
    assert.equal(job2.status, 'queued')
    assert.ok(enqueueElapsed < 40, `enqueue must be non-blocking, took ${enqueueElapsed}ms`)
    assert.equal(bgService.listJobs().activeCount, 2)
    // Files still exist right after enqueue because work runs asynchronously!
    await access(s1.dir)

    await bgService.waitForAllJobs()
    assert.equal(bgService.listJobs().activeCount, 0)

    const done1 = bgService.getJob(job1.id)
    assert.equal(done1.status, 'completed')
    assert.deepEqual(done1.deleted, ['bg-single-1'])

    const done2 = bgService.getJob(job2.id)
    assert.equal(done2.status, 'completed')
    assert.deepEqual(done2.deleted, ['bg-ug-old'])
    assert.deepEqual(done2.deletedSubagents, ['bg-ug-sub'])
    assert.deepEqual(done2.skippedRunning, ['bg-ug-running'])
    assert.equal(done2.freedBytes, 0)
    assert.ok(done2.recycledBytes > 0)

    // Old targets gone, recent & running sessions untouched!
    await assert.rejects(() => access(s1.dir))
    await assert.rejects(() => access(ugOld.dir))
    await assert.rejects(() => access(ugSub.dir))
    await access(ugRun.dir)
    await access(ugNew.dir)
    assert.equal(await readFile(join(fx.projectDir, 'important.txt'), 'utf8'), 'DO NOT TOUCH')

    // Verify HTTP POST /jobs returns 202 and GET /jobs + POST /preview-workspace work via index.js.
    process.env.DSH_HOME = fx.dshHome
    applyHost(fx.ctx)
    const invoke = async (path, { method = 'GET', body } = {}) => {
      const handler = fx.routes.get(`/api/dsh-session-sweep${path}`)
      assert.ok(handler, `missing route ${path}`)
      const req = new EventEmitter()
      req.method = method
      req.headers = { host: '127.0.0.1:4190', origin: 'http://127.0.0.1:4190' }
      req.socket = { remoteAddress: '127.0.0.1' }
      let statusCode = 0
      let rawBody = ''
      const res = { writeHead(s) { statusCode = s }, end(chunk) { rawBody += chunk || '' } }
      const p = handler(req, res)
      if (body !== undefined) req.emit('data', Buffer.from(JSON.stringify(body), 'utf8'))
      req.emit('end')
      await p
      return { status: statusCode, json: JSON.parse(rawBody) }
    }

    const previewRes = await invoke('/preview-workspace', {
      method: 'POST',
      body: { workspaceFilter: { ungrouped: true, olderThanDays: 3, keepRecent: 0, nowMs } },
    })
    assert.equal(previewRes.status, 200)
    assert.equal(previewRes.json.ok, true)
    assert.equal(previewRes.json.plan.skippedRunningCount, 1)

    await fx.addSession({ id: 'http-job-1', cwd: null, title: 'HTTP Job', createdAt: new Date(oldMs).toISOString(), mtimeMs: oldMs })
    const unsafe = await invoke('/jobs', {
      method: 'POST',
      body: { sessionIds: ['http-job-1'], mode: 'permanent' },
    })
    assert.equal(unsafe.status, 409)
    const plan = await invoke('/preview', { method: 'POST', body: { sessionIds: ['http-job-1'], mode: 'permanent' } })
    const postJob = await invoke('/jobs', { method: 'POST', body: confirmPlan(plan.json.plan) })
    assert.equal(postJob.status, 202)
    assert.equal(postJob.json.accepted, true)
    assert.equal(postJob.json.job.status, 'queued')

    // Wait briefly for HTTP job to settle via GET /jobs.
    let settled = null
    for (let i = 0; i < 40; i += 1) {
      const list = await invoke('/jobs')
      const found = list.json.jobs.find((j) => j.id === postJob.json.job.id)
      if (found && (found.status === 'completed' || found.status === 'failed')) {
        settled = found
        break
      }
      await new Promise((r) => setTimeout(r, 25))
    }
    assert.ok(settled)
    assert.equal(settled.status, 'completed')
    assert.deepEqual(settled.deleted, ['http-job-1'])
  } finally {
    if (prevHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevHome
    await fx.cleanup()
  }
})

function confirmPlan(plan) {
  return { planId: plan.planId, confirmed: true, confirmedCount: plan.totalSessions, stopRunning: plan.hasRunning }
}

test('plan is single-use, cannot expand to new roots or descendants, rechecks protected groups', async t => {
  const fx = await setupFixture()
  t.after(fx.cleanup)
  const service = createDeleteService({ ...fx, trashDriver: createTrashDriver({ dshHome: fx.dshHome }), undoMs: 0 })
  for (const id of ['A', 'B', 'C']) await fx.addSession({ id, pinned: id === 'B' })
  await fx.addSession({ id: 'c1', origin: 'subagent', parentSession: 'C' })
  const plan = await service.previewWorkspaceDelete({ workspaceId: 'ws-1', olderThanDays: 0, keepRecent: 0 }, { mode: 'permanent' })
  assert.equal(plan.totalSessions, 3)
  fx.pinnedSet.delete('B')
  fx.pinnedSet.add('C')
  await fx.addSession({ id: 'a2', origin: 'subagent', parentSession: 'A' })
  await fx.addSession({ id: 'D' })
  const spec = confirmPlan(plan)
  await assert.rejects(service.enqueueDeleteJob({ ...spec, confirmedCount: 99 }), { code: 'CONFIRMATION_MISMATCH' })
  await assert.rejects(service.enqueueDeleteJob({ ...spec, sessionIds: ['B'] }), { code: 'CONFIRMATION_MISMATCH' })
  plan.targets.push({ sessionId: 'D' })
  const job = await service.enqueueDeleteJob(spec)
  await assert.rejects(service.enqueueDeleteJob(spec), { code: 'PREVIEW_REQUIRED' })
  await service.waitForAllJobs()
  assert.deepEqual(service.getJob(job.id).deleted, ['A'])
  assert.equal(service.getJob(job.id).skipped.length, 2)
  for (const id of ['B', 'C', 'D', 'a2', 'c1']) assert.ok(await fx.ctx.sessionPersistence.stat(id))
})

test('recycle can be undone before any I/O, status is bounded to tracked jobs', async t => {
  const fx = await setupFixture()
  t.after(fx.cleanup)
  const { logPath } = await fx.addSession({ id: 'undo' })
  const plan = await fx.service.previewDelete(['undo'])
  const job = await fx.service.enqueueDeleteJob(confirmPlan(plan))
  assert.ok(job.undoUntil > Date.now())
  assert.equal(fx.service.listJobs([]).jobs.length, 0)
  assert.equal(fx.service.cancelJob(job.id).status, 'cancelled')
  await fx.service.waitForAllJobs()
  await access(logPath)
  assert.deepEqual(fx.recycledPaths, [])
})

test('workspace dialog reuses one scan, protects recent and archived; checks activity and revisions again', async t => {
  const fx = await setupFixture()
  t.after(fx.cleanup)
  const sp = fx.ctx.sessionPersistence
  const list = sp.list
  let calls = 0
  sp.list = async () => { calls++; return list() }
  const options = { mode: 'permanent' }
  const filter = { workspaceId: 'ws-1', olderThanDays: 0 }
  for (let i = 0; i < 6; i++) await fx.addSession({ id: `r${i}`, archived: i === 0, mtimeMs: Date.now() - (6 - i) * 86400000, createdAt: '2021-01-01' })
  await assert.rejects(fx.service.previewWorkspaceDelete({ ...filter, olderThanDays: '' }), { code: 'INVALID_AGE_DAYS' })
  const first = await fx.service.previewWorkspaceDelete(filter, options)
  assert.deepEqual(first.targets.map(it => it.sessionId), ['r1', 'r2'])
  assert.equal(first.skippedArchivedCount, 1)
  assert.equal(first.skippedRecentCount, 3)
  const second = await fx.service.previewWorkspaceDelete({ ...filter, keepRecent: 0, includeArchived: true }, { ...options, scanId: first.scanId })
  assert.equal(second.totalSessions, 6)
  fx.sessionsMeta.get('r1').revision = 'new'
  fx.runningIds.add('r2')
  const job = await fx.service.enqueueDeleteJob(confirmPlan(first))
  await fx.service.waitForAllJobs()
  assert.equal(fx.service.getJob(job.id).skipped.length, 2)
  assert.ok(await sp.stat('r1') && await sp.stat('r2'))
  assert.equal(calls, 1)
})

test('a changed legacy parent protects its children even without a revision or a new mtime', async t => {
  const fx = await setupFixture()
  t.after(fx.cleanup)
  const { logPath } = await fx.addSession({ id: 'legacy-parent', mtimeMs: 1700000000000 })
  const child = await fx.addSession({ id: 'legacy-child', origin: 'subagent', parentSession: 'legacy-parent' })
  delete fx.sessionsMeta.get('legacy-parent').revision
  const plan = await fx.service.previewDelete(['legacy-parent'], { mode: 'permanent' })
  assert.equal(plan.totalSessions, 2)
  await writeFile(logPath, 'new conversation')
  const oldTime = new Date(plan.targets[0].logTime)
  await utimes(logPath, oldTime, oldTime)
  const job = await fx.service.enqueueDeleteJob(confirmPlan(plan))
  await fx.service.waitForAllJobs()
  const result = fx.service.getJob(job.id)
  assert.deepEqual(result.deletedSubagents, [])
  assert.equal(result.skipped.length, 2)
  assert.equal(await readFile(logPath, 'utf8'), 'new conversation')
  await access(child.logPath)
  assert.deepEqual(fx.detachedCalls, [])
})

test('reservation refusal does not fall back to an unlocked delete; releases on failed recycle', async t => {
  const fx = await setupFixture()
  t.after(fx.cleanup)
  const { logPath } = await fx.addSession({ id: 'held', withCache: false })
  const sp = fx.ctx.sessionPersistence
  sp.reserveDeletion = async () => { throw Object.assign(new Error('provider refused'), { code: 'UNSUPPORTED' }) }
  assert.equal((await fx.service.deleteSessions(['held'])).ok, false)
  assert.deepEqual(fx.recycledPaths, [])
  let releases = 0
  sp.reserveDeletion = async () => ({ release: async () => { releases++ } })
  fx.setFailNextRecycle(true)
  assert.equal((await fx.service.deleteSessions(['held'])).ok, false)
  assert.equal(releases, 1)
  await access(logPath)
})

test('driver false success rolls back, occupied original retains recoverable log across restart', async t => {
  const fx = await setupFixture()
  t.after(fx.cleanup)
  const { dir, logPath } = await fx.addSession({ id: 'receipt', title: 'Original', withCache: false })
  let conflict = false
  const driver = { async disposePaths() {
    if (conflict) { await mkdir(dir); await writeFile(join(dir, 'keep'), 'unrelated'); throw new Error('test failure') }
  } }
  const service = createDeleteService({ ...fx, trashDriver: driver })
  assert.equal((await service.deleteSessions(['receipt'])).ok, false)
  await access(logPath)
  conflict = true
  assert.equal((await service.deleteSessions(['receipt'])).ok, false)
  const restarted = createDeleteService({ ...fx, trashDriver: driver })
  const [item] = await restarted.listRecovery()
  assert.equal(item.title, 'Original')
  assert.match(item.error, /test failure/)
  await assert.rejects(restarted.restoreSession(item.id))
  assert.equal(await readFile(join(dir, 'keep'), 'utf8'), 'unrelated')
  await access(join(item.stagedPath, 'session.v3.jsonl.zstd'))
  await rm(dir, { recursive: true })
  await restarted.restoreSession(item.id)
  await access(logPath)
  assert.deepEqual(await restarted.listRecovery(), [])
})

test('60 tiny logs consume a 40 + 20 read budget without caching unknowns', async t => {
  const fx = await setupFixture()
  t.after(fx.cleanup)
  for (let i = 0; i < 60; i++) await fx.addSession({ id: `tiny-${i}`, events: [{ type: 'session' }], withCache: false })
  const sp = fx.ctx.sessionPersistence
  const open = sp.open
  let reads = 0
  sp.open = (...args) => { reads++; return open(...args) }
  const first = await fx.service.listInventory()
  assert.equal(first.storage.emptyCount, 40)
  assert.equal(first.emptyPendingCount, 20)
  assert.equal(reads, 40)
  assert.equal((await fx.service.listInventory()).storage.emptyCount, 60)
  assert.equal((await fx.service.listInventory()).emptyPendingCount, 0)
  assert.equal(reads, 60)
})

test('native single-ID lock, stop array, permanent deletion event and schedule protection', async t => {
  const fx = await setupFixture()
  t.after(fx.cleanup)
  const { dir } = await fx.addSession({ id: 'native' })
  await fx.addSession({ id: 'schedule' })
  const get = fx.ctx.get
  fx.ctx.get = name => name === 'schedule' ? { catalog: async () => [{ status: 'paused', target: { sessionId: 'schedule' } }] } : get(name)
  const calls = []
  let running = true
  fx.ctx.waterfall = async (_, { sessionId }) => running && sessionId === 'native' ? [{ kind: 'job' }] : []
  fx.ctx.parallel = async (name, { sessionIds }) => {
    assert.deepEqual(sessionIds, ['native'])
    calls.push(name)
    running = false
  }
  fx.ctx.sessionPersistence.reserveDeletion = async id => {
    assert.equal(id, 'native')
    calls.push('reserve')
    return { async delete() { calls.push('delete'); await rm(dir, { recursive: true }) }, async release() { calls.push('release') } }
  }
  assert.equal((await fx.service.previewDelete(['schedule'])).skippedScheduledCount, 1)
  assert.equal((await fx.service.deleteSessions(['native'], { mode: 'permanent', stopRunning: true })).ok, true)
  assert.deepEqual(calls, ['workspace/session-stop', 'reserve', 'delete', 'workspace/session-deleted'])
})

test('client.js workspace menus, preview races, job reconnection and undo after a lost response', async t => {
  const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')
  let loaded = null
  const slotComponents = new Map()
  const menuProviders = new Map()
  const openedMenus = []
  const apiCalls = []
  const removedSidebarIds = []
  let refreshCount = 0
  const confirmSetting = false // Workspace cleanup must never bypass confirmation.
  let releasePreview
  let loseResponse = false
  let mountEffect = null

  const h = (type, props, ...children) => ({ type, props: props || {}, children: children.flat() })
  const findNode = (node, pred) => {
    if (!node || typeof node !== 'object') return null
    if (pred(node)) return node
    for (const child of node.children || []) {
      const hit = findNode(child, pred)
      if (hit) return hit
    }
    return null
  }

  class FakeElement {
    constructor(rowKey) { this.rowKey = rowKey }
    closest(selector) {
      if (selector === '[data-row-key="workspace:"]' && this.rowKey === 'workspace:') return this
      if (selector === '[data-row-key^="session:"]' && this.rowKey.startsWith('session:')) return this
      return null
    }
    getBoundingClientRect() { return { left: 10, bottom: 20 } }
  }

  const docListeners = new Map()
  const fakeDocument = {
    body: {},
    head: { appendChild() {} },
    getElementById: () => null,
    createElement: () => ({ id: '', textContent: '', remove() {} }),
    querySelectorAll: () => [],
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, [])
      docListeners.get(type).push(fn)
    },
    removeEventListener(type, fn) {
      const arr = docListeners.get(type) || []
      docListeners.set(type, arr.filter((x) => x !== fn))
    },
  }

  const pendingJobs = new Map()
  const sandbox = {
    Element: FakeElement,
    MutationObserver: class { observe() {} disconnect() {} },
    document: fakeDocument,
    window: {
      __ModuleLoader__: { load(entry) { loaded = entry } },
      addEventListener() {},
      removeEventListener() {},
    },
    navigator: { language: 'zh-CN' },
    fetch: async (url, opts) => {
      const method = opts?.method || 'GET'
      const body = opts?.body ? JSON.parse(opts.body) : null
      apiCalls.push({ url, method, body })
      if (url.endsWith('/settings')) {
        return {
          ok: true,
          json: async () => ({
            ok: true,
            settings: { deleteMode: 'recycle', confirmBeforeDelete: confirmSetting, deleteSubagents: true, staleDays: 30 },
            platform: 'win32',
          }),
        }
      }
      if (url.endsWith('/preview-workspace')) {
        if (body.workspaceFilter.olderThanDays === 7) await new Promise(resolve => { releasePreview = resolve })
        return {
          ok: true,
          json: async () => ({
            ok: true,
            plan: {
              planId: 'workspace-3d',
              mode: 'recycle',
              includeSubagents: true,
              olderThanDays: body?.workspaceFilter?.olderThanDays ?? 3,
              targets: [{ sessionId: 'ug-old-1', title: 'Old Chat', sizeBytes: 1024, lastActiveMs: Date.now() - 5 * 86400000 }],
              subagents: [],
              totalSessions: 1,
              totalBytes: 1024,
              skippedPinnedCount: 1,
              skippedRunningCount: 0,
              hasRunning: false,
              runningIds: [],
            },
          }),
        }
      }
      if (url.endsWith('/jobs') && method === 'POST') {
        const jobId = `job-${pendingJobs.size + 1}`
        const job = {
          id: jobId,
          label: body.label,
          createdAt: new Date().toISOString(),
          totalSteps: 1, completedSteps: 0,
          kind: body?.workspaceFilter ? 'workspace' : 'sessions',
          mode: body?.mode || 'recycle',
          status: 'queued',
          deleted: [],
          deletedSubagents: [],
          skippedRunning: [],
          failed: [],
          freedBytes: 0,
        }
        pendingJobs.set(jobId, job)
        if (loseResponse) throw new Error('lost submission response')
        // Complete asynchronously after 30ms to verify poller catches it cleanly.
        setTimeout(() => {
          job.status = 'completed'
          job.deleted = body?.planId === 'workspace-3d' ? ['ug-old-1'] : []
          job.recycledBytes = 1024
        }, 30)
        return { ok: true, status: 202, json: async () => ({ ok: true, accepted: true, job: { ...job } }) }
      }
      if (url.endsWith('/jobs/cancel')) {
        const job = pendingJobs.get(body.jobId)
        job.status = 'cancelled'
        return { ok: true, json: async () => ({ ok: true, job: { ...job } }) }
      }
      if ((url.endsWith('/jobs') && method === 'GET') || url.endsWith('/jobs/status')) {
        const list = [...pendingJobs.values()].filter(j => !body || body.jobIds.includes(j.id)).map((j) => ({ ...j }))
        const activeCount = list.filter((j) => j.status === 'queued' || j.status === 'running').length
        return { ok: true, json: async () => ({ ok: true, jobs: list, activeCount }) }
      }
      return { ok: true, json: async () => ({ ok: true }) }
    },
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    URL,
    console,
  }

  vm.runInNewContext(source, sandbox, { filename: 'client.js' })
  const mod = loaded.factory((id) => {
    if (id === 'react') {
      return {
        createElement: h,
        Fragment: Symbol('Fragment'),
        useCallback: (fn) => fn,
        useEffect: fn => { mountEffect = fn },
        useMemo: (fn) => fn(),
        useState: (v) => [v, () => {}],
        useSyncExternalStore: (_sub, get) => get(),
      }
    }
    if (id === 'react-dom') return { createPortal: (node) => node }
    throw new Error(`Unexpected require: ${id}`)
  })

  const slotsApi = {
    inject(_name, fn) {
      const res = fn()
      if (res && typeof res[Symbol.iterator] === 'function') {
        for (const _ of res) { /* consume */ }
      }
      return () => {}
    },
    register(opts, comp) {
      slotComponents.set(`${opts.name}:${opts.id || opts.key}`, comp)
      return () => {}
    },
  }
  const contextMenusApi = {
    register(opts) {
      menuProviders.set(opts.id, opts)
      return () => {}
    },
    open(target, point) {
      openedMenus.push({ target, point })
    },
  }
  const mockSessions = {
    handleSessionRemoved(id) { removedSidebarIds.push(id) },
    refresh() { refreshCount += 1 },
  }
  const disposers = []
  t.after(() => { for (const dispose of disposers) dispose() })
  const mockCtx = {
    slots: slotsApi,
    contextMenus: contextMenusApi,
    sessions: mockSessions,
    effect(fn) {
      const d = fn()
      if (typeof d === 'function') disposers.push(d)
    },
    get(name) {
      if (name === 'slots') return slotsApi
      if (name === 'contextMenus') return contextMenusApi
      if (name === 'sessions') return mockSessions
      if (name === 'locale') return { getSnapshot: () => ({ locale: 'zh-CN' }) }
      return null
    },
  }

  mod.apply(mockCtx)
  await new Promise((r) => setTimeout(r, 15))

  // 1. Regular workspace submenu registered at order 280 with 3/7/14/30/90 + custom children.
  const wsMenu = menuProviders.get('dsh-session-sweep.workspace-clean')
  assert.ok(wsMenu)
  assert.equal(wsMenu.target, 'workspace')
  assert.equal(wsMenu.order, 280)
  const wsItems = wsMenu.resolve({ workspaceId: 'ws-1', path: 'C:/proj', displayTitle: 'Demo' })
  assert.equal(wsItems.length, 1)
  assert.equal(wsItems[0].children.length, 6)
  assert.ok(wsItems[0].children[0].label.includes('3 天前'))

  // 2. Right-clicking `[data-row-key="workspace:"]` opens native menu for ungrouped cleanup;
  //    right-clicking a session row is NOT intercepted.
  const ctxHandlers = docListeners.get('contextmenu') || []
  assert.equal(ctxHandlers.length, 1)
  let preventedSession = false
  ctxHandlers[0]({
    target: new FakeElement('session:s1'),
    clientX: 50,
    clientY: 60,
    preventDefault() { preventedSession = true },
    stopPropagation() {},
  })
  assert.equal(preventedSession, false)
  assert.equal(openedMenus.length, 0)

  let preventedUngrouped = false
  ctxHandlers[0]({
    target: new FakeElement('workspace:'),
    clientX: 120,
    clientY: 240,
    preventDefault() { preventedUngrouped = true },
    stopPropagation() {},
  })
  assert.equal(preventedUngrouped, true)
  assert.equal(openedMenus.length, 1)
  assert.equal(openedMenus[0].target.kind, 'dsh-session-sweep.ungrouped')
  assert.equal(openedMenus[0].point.x, 120)
  assert.equal(openedMenus[0].point.y, 240)

  // 3. Clicking "清理 3 天前的会话" opens workspaceAge preview -> confirm closes modal immediately & runs silent job!
  const ugMenu = menuProviders.get('dsh-session-sweep.ungrouped-clean')
  const ugItems = ugMenu.resolve({ ungrouped: true, displayTitle: '未分组' })
  assert.ok(ugItems[0].label.includes('3 天前'))
  ugItems[0].run()
  await new Promise((r) => setTimeout(r, 20))

  const ConfirmOverlay = slotComponents.get('shell.overlay:session-sweep.overlay')
  const findConfirm = () => findNode(ConfirmOverlay(), n => n.props?.className?.includes('dsc-danger-btn'))
  const daysInput = () => findNode(ConfirmOverlay(), n => n.props?.type === 'number')
  const previousButton = findConfirm()
  findNode(ConfirmOverlay(), n => n.type === 'button' && n.children.includes('7 天前的会话')).props.onClick()
  daysInput().props.onChange({ target: { value: '25' } })
  releasePreview()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(findConfirm().props.disabled, true, 'stale response during debounce must be ignored')
  daysInput().props.onChange({ target: { value: '' } })
  previousButton.props.onClick()
  assert.equal(findConfirm().props.disabled, true, 'empty age invalidates the previous plan')
  assert.equal(pendingJobs.size, 0)
  ugItems[0].run()
  await new Promise(resolve => setImmediate(resolve))
  const modalTree = ConfirmOverlay()
  const confirmBtn = findNode(modalTree, (n) => n.type === 'button' && String(n.props.className || '').includes('dsc-danger-btn'))
  assert.ok(confirmBtn, 'workspace age modal must render confirm button')
  assert.equal(confirmBtn.props.disabled, false)

  confirmBtn.props.onClick()
  // Modal must disappear immediately without waiting for background deletion!
  assert.equal(findNode(ConfirmOverlay(), (n) => n.props?.role === 'dialog'), null)
  assert.ok(!removedSidebarIds.includes('ug-old-1'), 'queued jobs must not hide sessions during undo')

  // Wait for early poll (220ms) to pick up finished background job and render completion toast.
  await new Promise((r) => setTimeout(r, 320))
  const settledOverlay = ConfirmOverlay()
  const toast = findNode(settledOverlay, (n) => n.props?.role === 'status')
  assert.ok(toast, 'completion toast must appear after background job finishes')
  assert.ok(refreshCount >= 1)
  assert.ok(removedSidebarIds.includes('ug-old-1'))
  assert.ok(apiCalls.some(c => c.url.endsWith('/jobs') && c.method === 'POST' && c.body?.planId === 'workspace-3d' && !c.body.workspaceFilter))

  // Page remount: restore the undo controls, even with a full history, without
  // replaying completed jobs or treating a queued session as already removed.
  const Progress = slotComponents.get('shell.overlay:session-sweep.progress')
  const restoredJob = { id: 'after-reload', label: '重载前的任务', mode: 'recycle', status: 'queued',
    undoUntil: Date.now() + 10000, totalSteps: 1, completedSteps: 0, deleted: [], deletedSubagents: [], failed: [] }
  pendingJobs.set(restoredJob.id, restoredJob)
  for (let i = 0; i < 30; i++) pendingJobs.set(`history-${i}`, { ...restoredJob, id: `history-${i}`, status: 'completed', deleted: ['historical'] })
  Progress()
  t.after(mountEffect())
  await new Promise(resolve => setImmediate(resolve))
  const progressRows = () => Progress()?.children.map(child => child.type(child.props)) || []
  const undoFor = name => progressRows().map(row => findNode(row, n => n.type === 'button' && n.props['aria-label'] === `撤销 · ${name}`)).find(Boolean)
  assert.ok(undoFor('重载前的任务'))
  assert.deepEqual(removedSidebarIds, ['ug-old-1'])

  // Accepted by the host, but the POST response was lost. A GET must pick up
  // this job without another POST. Undo must address only the intended row.
  loseResponse = true
  ugItems[0].run()
  await new Promise(resolve => setImmediate(resolve))
  await findConfirm().props.onClick()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(apiCalls.filter(c => c.url.endsWith('/jobs') && c.method === 'POST').length, 2)
  assert.equal(progressRows().length, 2)
  assert.ok(undoFor('未分组'))
  await undoFor('重载前的任务').props.onClick()
  assert.equal(restoredJob.status, 'cancelled')
  assert.equal(progressRows().length, 1)
  await undoFor('未分组').props.onClick()
  assert.equal(Progress(), null)
  assert.deepEqual(removedSidebarIds, ['ug-old-1'])
})
