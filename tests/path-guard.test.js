import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  deriveSessionDir,
  encodeSegmentFor,
  isStrictlyInside,
  isValidSessionId,
  locateProjectionCacheFile,
  locateSessionArtifacts,
  parseGenerationVersion,
  projectKeyFor,
  verifySessionDir,
} from '../src/path-guard.js'

test('isValidSessionId accepts standard DSH IDs and rejects traversal or control chars', () => {
  assert.equal(isValidSessionId('0027b99c-11b4-4e43-aaff-02c734ce01aa'), true)
  assert.equal(isValidSessionId('session-abc_123.v1'), true)
  assert.equal(isValidSessionId(''), false)
  assert.equal(isValidSessionId('..'), false)
  assert.equal(isValidSessionId('.'), false)
  assert.equal(isValidSessionId('../escape'), false)
  assert.equal(isValidSessionId('a/b'), false)
  assert.equal(isValidSessionId('a\\b'), false)
  assert.equal(isValidSessionId(' leading'), false)
  assert.equal(isValidSessionId('id\u0000null'), false)
})

test('projectKeyFor matches DSH Windows encoding including non-ASCII segments', () => {
  assert.equal(
    projectKeyFor('C:\\Users\\demo'),
    '--C-Users-demo--',
  )
  assert.equal(
    projectKeyFor('C:\\Users\\demo\\OneDrive\\文档\\deepseek-harness\\default-workspace'),
    '--C-Users-demo-OneDrive-~6587~6863-deepseek-harness-default-workspace--',
  )
})

test('encodeSegmentFor handles safe chars, dots, and special characters', () => {
  assert.equal(encodeSegmentFor('abc-123_4.5'), 'abc-123_4.5')
  assert.equal(encodeSegmentFor('.'), '~002E')
  assert.equal(encodeSegmentFor('..'), '~002E~002E')
  assert.equal(encodeSegmentFor('a~b'), 'a~007Eb')
})

test('parseGenerationVersion matches v0 and vN jsonl/zstd logs and ignores temp files', () => {
  assert.equal(parseGenerationVersion('session.jsonl'), 0)
  assert.equal(parseGenerationVersion('session.jsonl.zstd'), 0)
  assert.equal(parseGenerationVersion('session.v3.jsonl.zstd'), 3)
  assert.equal(parseGenerationVersion('session.v12.jsonl'), 12)
  assert.equal(parseGenerationVersion('session.v3.jsonl.zstd.bak'), null)
  assert.equal(parseGenerationVersion('random.txt'), null)
})

test('verifySessionDir enforces canonical log presence, depth, and containment', async () => {
  const base = await mkdtemp(join(tmpdir(), 'dsc-pathguard-'))
  try {
    const root = join(base, 'sessions')
    const cwd = 'C:\\Users\\demo\\proj'
    const sid = 'sess-1001'
    const dir = deriveSessionDir(root, cwd, sid)
    await mkdir(dir, { recursive: true })

    // Directory without any canonical log file must be rejected.
    await writeFile(join(dir, 'notes.txt'), 'not a log')
    assert.equal(await verifySessionDir(root, sid, dir), null)

    // Adding a canonical log makes it verifiable.
    await writeFile(join(dir, 'session.v3.jsonl.zstd'), 'payload-bytes')
    const verified = await verifySessionDir(root, sid, dir)
    assert.ok(verified)
    assert.equal(verified.generationVersion, 3)
    assert.equal(verified.sessionDir, dir)
    assert.ok(verified.totalBytes > 0)

    // Wrong session ID must be rejected (prevents substring / sibling deletion).
    assert.equal(await verifySessionDir(root, 'sess-100', dir), null)
    assert.equal(await verifySessionDir(root, 'sess-10012', dir), null)

    // Wrong depth (nested too deep) must be rejected.
    const nested = join(dir, 'extra', sid)
    await mkdir(nested, { recursive: true })
    await writeFile(join(nested, 'session.jsonl'), '{}')
    assert.equal(await verifySessionDir(root, sid, nested), null)

    // locateSessionArtifacts finds it both with exact cwd and via fallback scan.
    const byCwd = await locateSessionArtifacts(root, sid, cwd)
    assert.equal(byCwd?.sessionDir, dir)
    const byFallback = await locateSessionArtifacts(root, sid, 'C:\\Other\\Path')
    assert.equal(byFallback?.sessionDir, dir)

    // Symlink / junction escape must be rejected.
    const outsideDir = join(base, 'outside-project')
    await mkdir(outsideDir, { recursive: true })
    await writeFile(join(outsideDir, 'session.jsonl'), '{}')
    const linkDir = join(root, '--outside--', 'sess-link')
    await mkdir(join(root, '--outside--'), { recursive: true })
    let linked = false
    try {
      await symlink(outsideDir, linkDir, 'junction')
      linked = true
    } catch {
      // Skip symlink assertion if environment forbids creating junctions.
    }
    if (linked) {
      assert.equal(await verifySessionDir(root, 'sess-link', linkDir), null)
    }
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('locateProjectionCacheFile locates exact cache json strictly inside session_projcache', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dsc-projcache-'))
  try {
    const sid = '0027b99c-11b4-4e43-aaff-02c734ce01aa'
    const cacheDir = join(home, 'storages', 'session_projcache', 'sessions')
    await mkdir(cacheDir, { recursive: true })
    const file = join(cacheDir, `${sid}.json`)
    await writeFile(file, JSON.stringify({ title: 'Demo' }))

    const found = await locateProjectionCacheFile(home, sid)
    assert.ok(found)
    assert.equal(found.path, file)
    assert.ok(found.sizeBytes > 0)
    assert.equal(await locateProjectionCacheFile(home, 'non-existent'), null)
    assert.equal(isStrictlyInside(cacheDir, file), true)
    assert.equal(isStrictlyInside(cacheDir, join(cacheDir, '..', 'workspace.json')), false)
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})
