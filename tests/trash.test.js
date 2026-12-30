import test from 'node:test'
import assert from 'node:assert/strict'
import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createConfigStore, DEFAULT_SETTINGS, sanitizeSettings } from '../src/config-store.js'
import { createTrashDriver } from '../src/trash.js'

test('config-store persists and sanitizes settings atomically', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dsc-cfg-'))
  try {
    const store = createConfigStore(home)
    assert.deepEqual(await store.read(), DEFAULT_SETTINGS)

    const updated = await store.update({
      deleteMode: 'permanent',
      confirmBeforeDelete: false,
      deleteSubagents: false,
      staleDays: 14,
    })
    assert.deepEqual(updated, {
      deleteMode: 'permanent',
      confirmBeforeDelete: false,
      deleteSubagents: false,
      staleDays: 14,
      keepRecent: 3,
    })
    assert.deepEqual(await store.read(), updated)
    assert.equal((await store.update({ keepRecent: 0 })).keepRecent, 0)
    assert.equal((await store.update({ keepRecent: -1 })).keepRecent, 0)

    // Invalid inputs fall back safely.
    const safe = sanitizeSettings({ deleteMode: 'invalid', staleDays: -5 }, updated)
    assert.equal(safe.deleteMode, 'permanent')
    assert.equal(safe.staleDays, 14)
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('trashDriver supports permanent deletion and injected recycle delivery', async () => {
  const base = await mkdtemp(join(tmpdir(), 'dsc-trash-'))
  try {
    const dirA = join(base, 'dir-a')
    const dirB = join(base, 'dir-b')
    await mkdir(dirA, { recursive: true })
    await mkdir(dirB, { recursive: true })
    await writeFile(join(dirA, 'a.txt'), 'hello')
    await writeFile(join(dirB, 'b.txt'), 'world')

    const recycled = []
    const driver = createTrashDriver({
      dshHome: base,
      recycleTargets: async (targets) => {
        recycled.push(...targets)
        for (const t of targets) await rm(t, { recursive: true, force: true })
      },
    })

    const r1 = await driver.disposePaths([dirA, join(base, 'missing')], 'recycle')
    assert.equal(r1.method, 'recycle')
    assert.equal(r1.count, 1)
    assert.deepEqual(recycled, [dirA])

    const r2 = await driver.disposePaths([dirB], 'permanent')
    assert.equal(r2.method, 'permanent')
    await assert.rejects(() => access(dirB))
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})
