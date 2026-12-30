// Optional Desktop integration check. Load the installed JSONL provider, NOT
// the user's profile; its entire store lives under this test's temporary home.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rename, rm, rmdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, relative, isAbsolute } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createDeleteService } from '../src/delete-service.js'
import { createConfigStore } from '../src/config-store.js'

assert.ok(process.versions.electron && process.env.DSH_INSTALL_DIR, 'Run with DSH Desktop in ELECTRON_RUN_AS_NODE mode')
const load = name => import(pathToFileURL(join(dirname(process.env.DSH_INSTALL_DIR), name, 'lib/index.js')))
const { Context } = await load('cordis')
const { SESSION_FORMAT_VERSION } = await load('dsh-session')
const provider = await load('dsh-session-persistence-jsonl')
const ctx = new Context()
const home = await mkdtemp(join(tmpdir(), 'dsh-sweep-native-'))
const root = join(home, 'sessions')
const sink = join(home, 'trash')
let fiber
try {
  await mkdir(sink)
  fiber = ctx.plugin(provider, { root })
  await fiber.await()
  const sp = ctx.get('sessionPersistence')
  assert.equal(sp.root, root)
  const trashDriver = { async disposePaths(paths, mode) {
    assert.equal(mode, 'recycle')
    for (const path of paths) {
      const rel = relative(home, path)
      assert.ok(rel && !rel.startsWith('..') && !isAbsolute(rel))
      await rename(path, join(sink, 'delivered'))
    }
  } }
  const service = createDeleteService({ ctx, dshHome: home, configStore: createConfigStore(home), trashDriver, undoMs: 0 })
  for (const id of ['recycle', 'permanent', 'untouched']) {
    const handle = await sp.create({ id, version: SESSION_FORMAT_VERSION, createdAt: Date.now(), isSeeded: false, cwd: home })
    try { await handle.flush() } finally { await handle.close() }
  }
  assert.equal((await service.listInventory()).items.length, 3)
  for (const mode of ['recycle', 'permanent']) {
    const plan = await service.previewDelete([mode], { mode })
    assert.equal(plan.totalSessions, 1)
    const { id } = await service.enqueueDeleteJob({ planId: plan.planId, confirmed: true, confirmedCount: 1 })
    await service.waitForAllJobs()
    const job = service.getJob(id)
    assert.deepEqual(job.deleted, [mode], JSON.stringify(job))
    assert.equal(await sp.stat(mode), undefined)
  }
  assert.deepEqual((await sp.list()).map(it => it.header.id), ['untouched'])
  await service.close()
  // Simulate a failed trash handoff with a conflicting directory at the source.
  // A new service must find the staged log and restore it under native ownership.
  const handle = await sp.create({ id: 'restore', version: SESSION_FORMAT_VERSION, createdAt: Date.now(), isSeeded: false, cwd: home })
  try { await handle.flush() } finally { await handle.close() }
  let original
  const options = { ctx, dshHome: home, configStore: createConfigStore(home), trashDriver: {
    async disposePaths() { await mkdir(original); throw new Error('simulated trash failure') },
  } }
  const failing = createDeleteService(options)
  const preview = await failing.previewDelete(['restore'])
  original = preview.targets[0].path
  assert.ok(original.startsWith(root + '/') || original.startsWith(root + '\\'))
  assert.equal((await failing.deleteSessions(['restore'])).ok, false)
  await failing.close()
  const restarted = createDeleteService(options)
  const [receipt] = await restarted.listRecovery()
  assert.equal(receipt?.sessionId, 'restore')
  await assert.rejects(restarted.restoreSession(receipt.id))
  await rmdir(original)
  await restarted.restoreSession(receipt.id)
  assert.deepEqual(await restarted.listRecovery(), [])
  const restored = await sp.open('restore', 'read')
  try { assert.equal(restored.header.id, 'restore') } finally { await restored.close() }
  assert.deepEqual((await sp.list()).map(it => it.header.id).sort(), ['restore', 'untouched'])
  await restarted.close()
  console.log('Native JSONL: recycle, permanent, conflict, restart, restore, untouched control passed')
} finally {
  try { await fiber?.dispose() } finally { await rm(home, { recursive: true, force: true }) }
}
