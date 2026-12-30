/**
 * Atomic JSON configuration store for dsh-session-sweep.
 * Stored under `<dshHome>/dsh-session-sweep/settings.json`.
 */

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

export const DEFAULT_SETTINGS = Object.freeze({
  deleteMode: 'recycle', // 'recycle' | 'permanent'
  confirmBeforeDelete: true,
  deleteSubagents: true,
  staleDays: 30,
  keepRecent: 3,
})

export function sanitizeSettings(raw, fallback = DEFAULT_SETTINGS) {
  const src = raw && typeof raw === 'object' ? raw : {}
  const deleteMode = src.deleteMode === 'permanent' || src.deleteMode === 'recycle'
    ? src.deleteMode
    : fallback.deleteMode
  const confirmBeforeDelete = typeof src.confirmBeforeDelete === 'boolean'
    ? src.confirmBeforeDelete
    : fallback.confirmBeforeDelete
  const deleteSubagents = typeof src.deleteSubagents === 'boolean'
    ? src.deleteSubagents
    : fallback.deleteSubagents
  const parsedDays = Number(src.staleDays)
  const staleDays = Number.isInteger(parsedDays) && parsedDays >= 1 && parsedDays <= 3650
    ? parsedDays
    : fallback.staleDays

  return {
    deleteMode,
    confirmBeforeDelete,
    deleteSubagents,
    staleDays,
    keepRecent: Number.isInteger(src.keepRecent) && src.keepRecent >= 0 && src.keepRecent <= 100
      ? src.keepRecent : fallback.keepRecent,
  }
}

export function createConfigStore(dshHome) {
  const filePath = join(dshHome, 'dsh-session-sweep', 'settings.json')
  const legacyFilePath = join(dshHome, 'dsh-session-cleaner', 'settings.json')
  let chain = Promise.resolve()

  async function read() {
    for (const candidate of [filePath, legacyFilePath]) {
      try {
        const text = await readFile(candidate, 'utf8')
        return sanitizeSettings(JSON.parse(text))
      } catch {
        // try next candidate
      }
    }
    return { ...DEFAULT_SETTINGS }
  }

  function update(patch) {
    const op = chain.then(async () => {
      const current = await read()
      const next = sanitizeSettings({ ...current, ...(patch && typeof patch === 'object' ? patch : {}) }, current)
      await mkdir(dirname(filePath), { recursive: true })
      const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`
      await writeFile(tmp, JSON.stringify(next, null, 2) + '\n', 'utf8')
      await rename(tmp, filePath)
      return next
    })
    chain = op.catch(() => {})
    return op
  }

  return { filePath, read, update }
}
