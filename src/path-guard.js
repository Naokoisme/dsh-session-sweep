/**
 * Three-layer path guard for DSH JSONL session artifacts.
 *
 * Mirrors DSH's deterministic `@deepseek-ai/dsh-session-persistence-jsonl` layout:
 *   <root>/<projectKey(cwd)>/<encodeSegment(id)>/session(.vN).jsonl(.zstd)
 *   <root>/_no-cwd/<encodeSegment(id)>/session(.vN).jsonl(.zstd)
 *
 * Safety invariants:
 *   1. Authoritative root must come from `sessionPersistence.root` (never guessed).
 *   2. Derived target directory must stay strictly inside `root`, match exact
 *      `encodeSegment(sessionId)`, and reject path traversal or symlink escape.
 *   3. Directory must contain at least one canonical session generation log file
 *      (`session.jsonl[.zstd]` or `session.vN.jsonl[.zstd]`) before deletion is allowed.
 */

import { lstat, readdir, realpath, stat } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'

const GENERATION_LOG_RE = /^session(?:\.v(\d+))?\.jsonl(?:\.zst(?:d)?)?$/
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/

function isSafeChar(ch) {
  return ch !== '~' && /^[A-Za-z0-9._-]$/.test(ch)
}

/**
 * Validate a DSH session ID string.
 * DSH treats session IDs as opaque non-empty strings without path separators or control chars.
 */
export function isValidSessionId(value) {
  if (typeof value !== 'string') return false
  const trimmed = value.trim()
  if (!trimmed || trimmed !== value) return false
  if (trimmed.length > 200) return false
  if (trimmed === '.' || trimmed === '..') return false
  if (CONTROL_CHAR_RE.test(trimmed)) return false
  if (trimmed.includes('/') || trimmed.includes('\\')) return false
  return true
}

/**
 * Exact port of DSH's `projectKey` encoding for a workspace cwd.
 */
export function projectKeyFor(cwd) {
  const s = String(cwd)
  if (s.length === 0) throw new Error('cannot encode an empty project path')
  let readable = ''
  let separatorRun = false
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i]
    if (ch === '/' || ch === '\\' || ch === ':') {
      if (!separatorRun) readable += '-'
      separatorRun = true
    } else if (isSafeChar(ch)) {
      readable += ch
      separatorRun = false
    } else {
      readable += '~' + s.charCodeAt(i).toString(16).toUpperCase().padStart(4, '0')
      separatorRun = false
    }
  }
  return '--' + ((readable.replace(/^-+/, '') || 'root').slice(0, 251)) + '--'
}

/**
 * Exact port of DSH's injective `encodeSegment` for a single path segment.
 */
export function encodeSegmentFor(raw) {
  const s = String(raw)
  if (s.length === 0) throw new Error('cannot encode an empty path segment')
  if (s === '.') return '~002E'
  if (s === '..') return '~002E~002E'
  let out = ''
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i]
    out += isSafeChar(ch) ? ch : '~' + s.charCodeAt(i).toString(16).toUpperCase().padStart(4, '0')
  }
  return out
}

/**
 * Read the authoritative persistence root from the host service.
 */
export function resolveSessionRoot(sessionPersistence) {
  const root = sessionPersistence && typeof sessionPersistence === 'object'
    ? sessionPersistence.root
    : undefined
  if (typeof root !== 'string' || !root.trim()) return null
  return resolve(root)
}

/**
 * Pure deterministic derivation of the session directory under `root`.
 */
export function deriveSessionDir(root, cwd, sessionId) {
  if (!isValidSessionId(sessionId)) {
    throw new Error(`Invalid session id: ${String(sessionId)}`)
  }
  const projectDir = cwd === undefined || cwd === null || cwd === ''
    ? join(root, '_no-cwd')
    : join(root, projectKeyFor(cwd))
  return join(projectDir, encodeSegmentFor(sessionId))
}

/**
 * Check that `childPath` is strictly contained within `parentPath`.
 */
export function isStrictlyInside(parentPath, childPath) {
  const absParent = resolve(parentPath)
  const absChild = resolve(childPath)
  const rel = relative(absParent, absChild)
  if (!rel || rel === '.' || rel.startsWith('..') || isAbsolute(rel)) return false
  return true
}

/**
 * Parse generation version from a canonical session log filename, or null if not a log.
 */
export function parseGenerationVersion(filename) {
  const match = GENERATION_LOG_RE.exec(String(filename))
  if (!match) return null
  return match[1] === undefined ? 0 : Number.parseInt(match[1], 10)
}

/**
 * Verify that `candidateDir` is a genuine, non-symlink session directory inside `root`
 * owned by `sessionId`, and return its canonical log files and total byte size.
 */
export async function verifySessionDir(root, sessionId, candidateDir) {
  if (!root || !isValidSessionId(sessionId)) return null
  const absRoot = resolve(root)
  const absDir = resolve(candidateDir)

  if (!isStrictlyInside(absRoot, absDir)) return null

  const expectedSegment = encodeSegmentFor(sessionId)
  if (basename(absDir) !== expectedSegment) return null

  // Parent must be a direct project directory under root (depth = 2: root/<project>/<session>).
  const projectDir = dirname(absDir)
  if (dirname(projectDir) !== absRoot) return null

  let dirStat
  try {
    dirStat = await lstat(absDir)
  } catch {
    return null
  }
  if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) return null

  // Realpath containment check prevents junction / symlink escape.
  let realRoot
  let realDir
  try {
    realRoot = await realpath(absRoot)
    realDir = await realpath(absDir)
  } catch {
    return null
  }
  if (!isStrictlyInside(realRoot, realDir)) return null

  let entries
  try {
    entries = await readdir(absDir, { withFileTypes: true })
  } catch {
    return null
  }

  const logFiles = []
  let maxVersion = -1
  let totalBytes = 0
  let latestMtimeMs = dirStat.mtimeMs

  for (const entry of entries) {
    const full = join(absDir, entry.name)
    let fileStat
    try {
      fileStat = await stat(full)
    } catch {
      continue
    }
    if (fileStat.isFile()) {
      totalBytes += fileStat.size
      if (fileStat.mtimeMs > latestMtimeMs) latestMtimeMs = fileStat.mtimeMs
      const ver = parseGenerationVersion(entry.name)
      if (ver !== null) {
        logFiles.push({ name: entry.name, path: full, version: ver, size: fileStat.size, mtimeMs: fileStat.mtimeMs })
        if (ver > maxVersion) maxVersion = ver
      }
    }
  }

  if (logFiles.length === 0) return null

  logFiles.sort((a, b) => b.version - a.version || a.name.localeCompare(b.name))
  return {
    root: absRoot,
    sessionDir: absDir,
    projectDir,
    primaryLogPath: logFiles[0].path,
    generationVersion: maxVersion,
    logFiles,
    totalBytes,
    latestMtimeMs,
  }
}

/**
 * Build a one-pass lookup index of `<encodedSessionSegment> -> candidateDir[]`
 * across all direct project subdirectories of `root`.
 *
 * Used by `listInventory()` so hundreds of legacy/current sessions can be located
 * without re-scanning every project folder per session. Every matched directory
 * still goes through `verifySessionDir()` before use.
 */
export async function buildSessionDirIndex(root) {
  const index = new Map()
  if (!root) return index
  const absRoot = resolve(root)
  let projectDirs
  try {
    projectDirs = await readdir(absRoot, { withFileTypes: true })
  } catch {
    return index
  }

  await Promise.all(projectDirs.map(async (ent) => {
    if (!ent.isDirectory()) return
    const projPath = join(absRoot, ent.name)
    let sessionDirs
    try {
      sessionDirs = await readdir(projPath, { withFileTypes: true })
    } catch {
      return
    }
    for (const sEnt of sessionDirs) {
      if (!sEnt.isDirectory()) continue
      const full = resolve(join(projPath, sEnt.name))
      let list = index.get(sEnt.name)
      if (!list) {
        list = []
        index.set(sEnt.name, list)
      }
      list.push(full)
    }
  }))

  return index
}

/**
 * Locate the authoritative session directory for `(sessionId, cwd)`.
 * Tries deterministic `deriveSessionDir` first; if cwd changed or is missing,
 * uses `dirIndex` (if supplied) or scans direct project subdirectories of `root`
 * for an exact `encodeSegmentFor(sessionId)` match (still subject to full 3-layer verification).
 */
export async function locateSessionArtifacts(root, sessionId, cwd, dirIndex = null) {
  if (!root || !isValidSessionId(sessionId)) return null
  const absRoot = resolve(root)

  const candidates = []
  if (cwd !== undefined && cwd !== null && cwd !== '') {
    candidates.push(deriveSessionDir(absRoot, cwd, sessionId))
  }
  candidates.push(deriveSessionDir(absRoot, null, sessionId))

  const seen = new Set()
  for (const candidate of candidates) {
    const key = resolve(candidate)
    if (seen.has(key)) continue
    seen.add(key)
    const verified = await verifySessionDir(absRoot, sessionId, key)
    if (verified) return verified
  }

  const seg = encodeSegmentFor(sessionId)
  if (dirIndex && typeof dirIndex.get === 'function') {
    const indexed = dirIndex.get(seg) || []
    for (const candidate of indexed) {
      if (seen.has(candidate)) continue
      seen.add(candidate)
      const verified = await verifySessionDir(absRoot, sessionId, candidate)
      if (verified) return verified
    }
    return null
  }

  // Fallback: direct project folders under root (e.g., Windows drive casing drift).
  let projectDirs
  try {
    projectDirs = await readdir(absRoot, { withFileTypes: true })
  } catch {
    return null
  }
  for (const ent of projectDirs) {
    if (!ent.isDirectory()) continue
    const candidate = resolve(join(absRoot, ent.name, seg))
    if (seen.has(candidate)) continue
    seen.add(candidate)
    const verified = await verifySessionDir(absRoot, sessionId, candidate)
    if (verified) return verified
  }

  return null
}

/**
 * Resolve the per-record projection cache file path under `<dshHome>/storages/session_projcache/sessions/`.
 * Returns null if the file does not exist or fails containment checks.
 */
export async function locateProjectionCacheFile(dshHome, sessionId) {
  if (!dshHome || !isValidSessionId(sessionId)) return null
  const cacheDir = resolve(join(dshHome, 'storages', 'session_projcache', 'sessions'))
  const candidates = [
    join(cacheDir, `${encodeSegmentFor(sessionId)}.json`),
    join(cacheDir, `${sessionId}.json`),
  ]
  const seen = new Set()
  for (const candidate of candidates) {
    const abs = resolve(candidate)
    if (seen.has(abs)) continue
    seen.add(abs)
    if (!isStrictlyInside(cacheDir, abs)) continue
    try {
      const st = await lstat(abs)
      if (st.isFile() && !st.isSymbolicLink()) {
        return { path: abs, sizeBytes: st.size }
      }
    } catch {
      // missing
    }
  }
  return null
}
