// Keep the receipt outside the log directory. Never recursively remove a staging
// wrapper: after a crash it may contain the only copy of a conversation.
import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, readdir, realpath, rename, rmdir, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { encodeSegmentFor, isStrictlyInside, isValidSessionId, verifySessionDir } from './path-guard.js'

async function exists(path) {
  try { await lstat(path); return true } catch (error) {
    if (error.code === 'ENOENT') return false
    throw error
  }
}

export function createRecoveryStore({ root, dshHome, trashDriver }) {
  const home = resolve(dshHome || dirname(root))
  const base = join(home, 'cache', 'dsh-session-sweep', 'staging')

  async function checkBase() {
    if (!isStrictlyInside(await realpath(home), await realpath(base))) throw new Error('暂存目录不在 DSH 数据目录内')
  }

  async function cleanup(wrapper) {
    // Called only once the log is gone or back at its original location.
    await unlink(join(wrapper, 'receipt.json')).catch(() => {})
    await rmdir(wrapper).catch(() => {})
  }

  async function readReceipt(id) {
    if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id)) throw new Error('无效恢复记录')
    await checkBase()
    const wrapper = join(base, id)
    const file = join(wrapper, 'receipt.json')
    if (!(await lstat(wrapper)).isDirectory() || !(await lstat(file)).isFile()) throw new Error('无效暂存目录')
    const item = JSON.parse(await readFile(file, 'utf8'))
    if (item.id !== id || !isValidSessionId(item.sessionId)) throw new Error('无效恢复标识')
    const segment = encodeSegmentFor(item.sessionId)
    const original = resolve(item.originalPath)
    const project = basename(dirname(original))
    if (dirname(dirname(original)) !== root || basename(original) !== segment ||
        !(project === '_no-cwd' || /^--.+--$/.test(project))) throw new Error('恢复路径不在会话目录内')
    const stagedPath = join(wrapper, segment)
    if (!await verifySessionDir(base, item.sessionId, stagedPath)) throw new Error('暂存日志不存在或路径异常')
    return { ...item, originalPath: original, stagedPath }
  }

  async function list() {
    if (!await exists(base)) return []
    await checkBase()
    const items = []
    for (const entry of await readdir(base, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      // Ignore foreign/legacy directories and incomplete receipts; never purge them.
      try { items.push(await readReceipt(entry.name)) } catch { /* preserve for manual inspection */ }
    }
    return items
  }

  async function restore(id) {
    const item = await readReceipt(id)
    const project = dirname(item.originalPath)
    if (!await exists(project)) await mkdir(project)
    if (!(await lstat(project)).isDirectory() || !isStrictlyInside(await realpath(root), await realpath(project))) {
      throw new Error('原项目目录已改变，请手动检查')
    }
    if (await exists(item.originalPath)) throw new Error('原会话路径已被占用，未覆盖')
    await rename(item.stagedPath, item.originalPath)
    await cleanup(dirname(item.stagedPath))
    return item
  }

  async function dispose({ artifacts, cacheFile, mode, afterStage, ...metadata }) {
    if (!artifacts) throw new Error('未找到可验证的会话日志')
    const id = randomUUID()
    const wrapper = join(base, id)
    const stagedPath = join(wrapper, encodeSegmentFor(metadata.sessionId))
    const receipt = { ...metadata, id, mode, originalPath: artifacts.sessionDir, createdAt: Date.now() }
    await mkdir(base, { recursive: true })
    await checkBase()
    await mkdir(wrapper)
    const file = join(wrapper, 'receipt.json')
    try {
      await writeFile(file, JSON.stringify(receipt), { flag: 'wx', flush: true })
      await rename(artifacts.sessionDir, stagedPath)
    } catch (error) {
      await cleanup(wrapper)
      throw error
    }
    try {
      // Native JSONL locks belong to the moved directory. Windows trash may
      // need that handle closed; the log is already out of the live namespace.
      await afterStage?.()
      // Cache is derived. Process it first so a partial failure never discards
      // the only log before an ancillary cache failure can be reported.
      if (cacheFile) {
        await trashDriver.disposePaths([cacheFile.path], mode)
        if (await exists(cacheFile.path)) throw new Error('驱动未移走投影缓存')
      }
      await trashDriver.disposePaths([stagedPath], mode)
      if (await exists(stagedPath)) throw new Error('驱动未移走会话日志')
    } catch (error) {
      if (await exists(stagedPath)) {
        try { await restore(id) } catch (rollback) {
          const message = `${error.message}；回滚失败：${rollback.message}`
          const temp = join(wrapper, 'receipt.tmp')
          await writeFile(temp, JSON.stringify({ ...receipt, error: message }), { flag: 'wx', flush: true })
            .then(() => rename(temp, file)).catch(() => {})
          throw Object.assign(new Error(`${message}；已保留 ${stagedPath}`), { details: { id, stagedPath } })
        }
        throw error
      }
      // The OS can report an error after a move. Do not claim rollback or
      // attempt a second disposal when the source is no longer there.
      throw new Error(`会话已离开暂存区，投递状态不明，请检查系统回收站：${error.message}`)
    }
    await cleanup(wrapper)
  }
  return { dispose, list, restore }
}
