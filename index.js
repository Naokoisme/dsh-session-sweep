/**
 * Host entry point for `dsh-session-sweep`.
 *
 * Registers loopback-only HTTP endpoints under `/api/dsh-session-sweep/*`
 * for listing session disk inventory, previewing deletion impact, managing
 * cleaner settings, and executing safe single/batch session deletions.
 */

import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { createConfigStore } from './src/config-store.js'
import { CleanerError, createDeleteService } from './src/delete-service.js'
import { createTrashDriver } from './src/trash.js'

export const name = 'dsh-session-sweep'
export const inject = ['webServer', 'sessionPersistence']

const API_PREFIX = '/api/dsh-session-sweep'
const MAX_BODY_BYTES = 256 * 1024

function resolveDshHome() {
  return resolve(process.env.DSH_HOME || join(homedir(), '.dsh'))
}

function isLoopbackAddress(remoteAddress) {
  const addr = String(remoteAddress || '')
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1'
}

function isLoopbackHostHeader(hostHeader) {
  if (!hostHeader) return true
  const raw = String(hostHeader).trim().toLowerCase()
  const host = raw.startsWith('[')
    ? raw.slice(1, raw.indexOf(']'))
    : raw.split(':')[0]
  return host === 'localhost' || host === '127.0.0.1' || host === '::1'
}

function isSafeOrigin(req) {
  const origin = req.headers?.origin
  if (!origin) return true
  try {
    const parsed = new URL(String(origin))
    const host = parsed.hostname.toLowerCase()
    return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]'
  } catch {
    return false
  }
}

function sendJson(res, status, payload) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  res.end(JSON.stringify(payload))
}

function readJsonBody(req) {
  return new Promise((resolveBody, rejectBody) => {
    let body = ''
    let bytes = 0
    req.on('data', (chunk) => {
      bytes += chunk.length
      if (bytes > MAX_BODY_BYTES) {
        rejectBody(new CleanerError(413, 'PAYLOAD_TOO_LARGE', 'Request body exceeds limit'))
        req.destroy()
        return
      }
      body += chunk.toString('utf8')
    })
    req.on('end', () => {
      if (!body.trim()) {
        resolveBody({})
        return
      }
      try {
        resolveBody(JSON.parse(body))
      } catch {
        rejectBody(new CleanerError(400, 'INVALID_JSON', 'Request body is not valid JSON'))
      }
    })
    req.on('error', (error) => {
      rejectBody(new CleanerError(400, 'READ_ERROR', error?.message || 'Failed to read request body'))
    })
  })
}

export function apply(ctx) {
  let webServer = null
  try {
    webServer = typeof ctx.get === 'function' ? ctx.get('webServer') : ctx.webServer
  } catch {
    webServer = null
  }
  if (!webServer || typeof webServer.register !== 'function') {
    ctx.logger?.warn?.('[dsh-session-sweep] webServer unavailable; host routes disabled')
    return
  }

  const dshHome = resolveDshHome()
  const configStore = createConfigStore(dshHome)
  const trashDriver = createTrashDriver({ dshHome })
  const service = createDeleteService({ ctx, dshHome, configStore, trashDriver })
  let clientStatus = null

  // Pre-warm Windows Recycle Bin helper asynchronously without blocking boot.
  try {
    trashDriver.warm()
  } catch {
    // fail-soft
  }

  function registerRoute(path, methods, handler) {
    const allowed = new Set(Array.isArray(methods) ? methods : [methods])
    try {
      return webServer.register({
        kind: 'exact',
        path: `${API_PREFIX}${path}`,
        handler: async (req, res) => {
          if (!isLoopbackAddress(req.socket?.remoteAddress) || !isLoopbackHostHeader(req.headers?.host) || !isSafeOrigin(req)) {
            return sendJson(res, 403, { ok: false, code: 'FORBIDDEN', error: 'Loopback origin required' })
          }
          const reqMethod = (req.method || 'GET').toUpperCase()
          if (!allowed.has(reqMethod)) {
            return sendJson(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: `${[...allowed].join('/')} required` })
          }
          try {
            const data = await handler(req, reqMethod)
            if (data && typeof data === 'object' && Number.isInteger(data.__httpStatus)) {
              return sendJson(res, data.__httpStatus, data.body)
            }
            return sendJson(res, 200, data)
          } catch (error) {
            const status = error instanceof CleanerError ? error.status : (error?.status || 500)
            const code = error instanceof CleanerError ? error.code : (error?.code || 'INTERNAL_ERROR')
            return sendJson(res, status, {
              ok: false,
              code,
              error: error?.message || String(error),
              details: error?.details,
            })
          }
        },
      })
    } catch (error) {
      ctx.logger?.warn?.(`[dsh-session-sweep] failed to register route ${path}: ${error?.message || error}`)
      return null
    }
  }

  const disposers = [
    registerRoute('/settings', ['GET', 'POST'], async (req, method) => {
      if (method === 'GET') {
        return {
          ok: true,
          settings: await configStore.read(),
          platform: process.platform,
          clientStatus,
        }
      }
      const body = await readJsonBody(req)
      const settings = await configStore.update(body)
      return { ok: true, settings }
    }),

    registerRoute('/client-status', 'POST', async (req) => {
      const body = await readJsonBody(req)
      const prev = clientStatus || {}
      clientStatus = {
        mountedAt: body?.mounted === true || !prev.mountedAt ? new Date().toISOString() : prev.mountedAt,
        updatedAt: new Date().toISOString(),
        menuMode: typeof body?.menuMode === 'string' ? body.menuMode : (prev.menuMode ?? null),
        hasContextMenus: typeof body?.hasContextMenus === 'boolean' ? body.hasContextMenus : Boolean(prev.hasContextMenus),
        overlayMounted: typeof body?.overlayMounted === 'boolean' ? body.overlayMounted : Boolean(prev.overlayMounted),
        clientVersion: typeof body?.clientVersion === 'string' ? body.clientVersion : (prev.clientVersion ?? null),
        lastEvent: typeof body?.lastEvent === 'string' ? body.lastEvent : (prev.lastEvent ?? null),
        lastError: body?.lastError === null
          ? null
          : typeof body?.lastError === 'string'
            ? body.lastError
            : (prev.lastError ?? null),
      }
      return { ok: true }
    }),

    registerRoute('/inventory', 'GET', async () => {
      const result = await service.listInventory()
      return { ok: true, platform: process.platform, ...result }
    }),

    registerRoute('/preview', 'POST', async (req) => {
      const body = await readJsonBody(req)
      const ids = Array.isArray(body?.sessionIds)
        ? body.sessionIds
        : typeof body?.sessionId === 'string'
          ? [body.sessionId]
          : []
      const plan = await service.previewDelete(ids, {
        includeSubagents: body?.includeSubagents,
        mode: body?.mode,
      })
      return { ok: true, plan }
    }),

    registerRoute('/preview-workspace', 'POST', async (req) => {
      const body = await readJsonBody(req)
      const filter = body?.workspaceFilter && typeof body.workspaceFilter === 'object'
        ? body.workspaceFilter
        : body
      const plan = await service.previewWorkspaceDelete(filter, {
        includeSubagents: body?.includeSubagents,
        mode: body?.mode,
      })
      return { ok: true, plan }
    }),

    registerRoute('/jobs', ['GET', 'POST'], async (req, method) => {
      if (method === 'GET') {
        const snapshot = service.listJobs()
        return { ok: true, ...snapshot }
      }
      const body = await readJsonBody(req)
      const job = await service.enqueueDeleteJob(body)
      return {
        __httpStatus: 202,
        body: { ok: true, accepted: true, job },
      }
    }),

    registerRoute('/delete', 'POST', async (req) => {
      const body = await readJsonBody(req)
      const sessionId = typeof body?.sessionId === 'string' ? body.sessionId.trim() : ''
      const result = await service.deleteSessions([sessionId], {
        includeSubagents: body?.includeSubagents,
        mode: body?.mode,
        stopRunning: body?.stopRunning === true,
      })
      if (!result.ok && result.deleted.length === 0 && result.failed.length > 0) {
        const first = result.failed[0]
        throw new CleanerError(first.status || 500, first.code || 'DELETE_FAILED', first.message, result)
      }
      return result
    }),

    registerRoute('/delete-batch', 'POST', async (req) => {
      const body = await readJsonBody(req)
      const ids = Array.isArray(body?.sessionIds) ? body.sessionIds : []
      return service.deleteSessions(ids, {
        includeSubagents: body?.includeSubagents,
        mode: body?.mode,
        stopRunning: body?.stopRunning === true,
      })
    }),
  ]

  if (typeof ctx.effect === 'function') {
    ctx.effect(() => () => {
      for (const dispose of disposers) {
        try {
          if (typeof dispose === 'function') dispose()
        } catch {
          // ignore
        }
      }
    }, 'dsh-session-sweep: http routes')
  }
}
