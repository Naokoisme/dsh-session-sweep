/**
 * Cross-platform safe deletion and native system Recycle Bin delivery.
 *
 * On Windows:
 *   Compiles and caches a tiny .NET helper using `Microsoft.VisualBasic.FileIO`
 *   (`RecycleOption.SendToRecycleBin`) so batch recycling takes tens of milliseconds
 *   instead of paying PowerShell cold-start cost per delete. Falls back to PowerShell
 *   if `csc.exe` is unavailable.
 *
 * On macOS: uses Finder via `osascript`.
 * On Linux: uses `gio trash`.
 * In `permanent` mode: uses `fs.rm(..., { recursive: true, force: true })`.
 */

import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { access, lstat, mkdir, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

const RECYCLE_EXE_VERSION = 1
const RECYCLE_TIMEOUT_MS = 60_000
const COMPILE_TIMEOUT_MS = 30_000

const RECYCLE_CSHARP = `using System;
using System.IO;
using Microsoft.VisualBasic.FileIO;

public static class Program {
  public static int Main(string[] args) {
    if (args.Length == 0) return 0;
    int failed = 0;
    foreach (string raw in args) {
      if (string.IsNullOrWhiteSpace(raw)) continue;
      string target = Path.GetFullPath(raw);
      try {
        if (Directory.Exists(target)) {
          FileSystem.DeleteDirectory(target, UIOption.OnlyErrorDialogs, RecycleOption.SendToRecycleBin);
        } else if (File.Exists(target)) {
          FileSystem.DeleteFile(target, UIOption.OnlyErrorDialogs, RecycleOption.SendToRecycleBin);
        }
      } catch (Exception ex) {
        Console.Error.WriteLine(target + ": " + ex.Message);
        failed++;
      }
    }
    return failed == 0 ? 0 : 1;
  }
}
`

function findCscExe() {
  const windir = process.env.WINDIR || process.env.SystemRoot || 'C:\\Windows'
  const candidates = [
    join(windir, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'),
    join(windir, 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe'),
  ]
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  return null
}

async function pathExists(target) {
  try {
    await access(target)
    return true
  } catch {
    return false
  }
}

export function createTrashDriver(options = {}) {
  const dshHome = options.dshHome
  const platform = options.platform || process.platform
  const customRecycle = typeof options.recycleTargets === 'function' ? options.recycleTargets : null
  const customPermanent = typeof options.permanentTargets === 'function' ? options.permanentTargets : null

  let recycleExePromise = null

  async function ensureWinRecycleExe() {
    if (platform !== 'win32' || !dshHome) return null
    const dir = join(dshHome, 'cache', 'dsh-session-sweep', `recycle-v${RECYCLE_EXE_VERSION}`)
    const exe = join(dir, 'dsh-recycle.exe')
    if (await pathExists(exe)) return exe

    const csc = findCscExe()
    if (!csc) return null

    await mkdir(dir, { recursive: true })
    const source = join(dir, `recycle-${process.pid}-${Date.now()}.cs`)
    try {
      await writeFile(source, RECYCLE_CSHARP, 'utf8')
      await execFileAsync(
        csc,
        ['-nologo', '-target:exe', `-out:${exe}`, '-r:System.dll', '-r:Microsoft.VisualBasic.dll', source],
        { timeout: COMPILE_TIMEOUT_MS, windowsHide: true },
      )
      return (await pathExists(exe)) ? exe : null
    } catch {
      return null
    } finally {
      await rm(source, { force: true }).catch(() => {})
    }
  }

  function warm() {
    if (platform !== 'win32' || customRecycle) return
    recycleExePromise ??= ensureWinRecycleExe().catch(() => null)
  }

  async function sendToWinRecycleBin(targets) {
    recycleExePromise ??= ensureWinRecycleExe().catch(() => null)
    const exe = await recycleExePromise
    if (exe) {
      await execFileAsync(exe, targets, { timeout: RECYCLE_TIMEOUT_MS, windowsHide: true })
      return
    }

    // PowerShell fallback using .NET VisualBasic FileIO (passes paths via env/argv safely without shell interpolation).
    const script = [
      'Add-Type -AssemblyName Microsoft.VisualBasic',
      'foreach ($p in $args) {',
      '  if ([string]::IsNullOrWhiteSpace($p)) { continue }',
      '  if ([System.IO.Directory]::Exists($p)) {',
      '    [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($p, [Microsoft.VisualBasic.FileIO.UIOption]::OnlyErrorDialogs, [Microsoft.VisualBasic.FileIO.RecycleOption]::SendToRecycleBin)',
      '  } elseif ([System.IO.File]::Exists($p)) {',
      '    [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($p, [Microsoft.VisualBasic.FileIO.UIOption]::OnlyErrorDialogs, [Microsoft.VisualBasic.FileIO.RecycleOption]::SendToRecycleBin)',
      '  }',
      '}',
    ].join('; ')

    await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script, ...targets],
      { timeout: RECYCLE_TIMEOUT_MS, windowsHide: true },
    )
  }

  async function sendToMacTrash(targets) {
    const args = []
    for (const target of targets) {
      const escaped = target.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
      args.push('-e', `tell application "Finder" to delete POSIX file "${escaped}"`)
    }
    await execFileAsync('osascript', args, { timeout: RECYCLE_TIMEOUT_MS })
  }

  async function sendToLinuxTrash(targets) {
    await execFileAsync('gio', ['trash', ...targets], { timeout: RECYCLE_TIMEOUT_MS })
  }

  async function recycle(targets) {
    const existing = []
    for (const raw of targets || []) {
      if (!raw) continue
      const abs = resolve(raw)
      try {
        await lstat(abs)
        existing.push(abs)
      } catch {
        // already absent
      }
    }
    if (existing.length === 0) return { method: 'noop', count: 0 }

    if (customRecycle) {
      await customRecycle(existing)
      return { method: 'recycle', count: existing.length }
    }

    if (platform === 'win32') {
      await sendToWinRecycleBin(existing)
    } else if (platform === 'darwin') {
      await sendToMacTrash(existing)
    } else {
      await sendToLinuxTrash(existing)
    }
    return { method: 'recycle', count: existing.length }
  }

  async function permanentRemove(targets) {
    const list = (targets || []).filter(Boolean).map((p) => resolve(p))
    if (list.length === 0) return { method: 'noop', count: 0 }
    if (customPermanent) {
      await customPermanent(list)
      return { method: 'permanent', count: list.length }
    }
    for (const target of list) {
      await rm(target, { recursive: true, force: true })
    }
    return { method: 'permanent', count: list.length }
  }

  async function disposePaths(targets, mode = 'recycle') {
    if (mode === 'permanent') {
      return permanentRemove(targets)
    }
    return recycle(targets)
  }

  return { warm, recycle, permanentRemove, disposePaths }
}
