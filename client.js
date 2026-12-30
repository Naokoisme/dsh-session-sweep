/**
 * Client UI for `dsh-session-sweep`.
 *
 * Compatible with DSH 0.2.2+ (`ctx.contextMenus.register`, `contextMenu.icon`,
 * `settings.section`, `settings.section.icon`, `sidebar.footer.action`, `shell.overlay`)
 * as well as DSH 0.2.1 (`sidebar.workspaces.session.menu.item`).
 *
 * Per DSH 0.2.2+ plugin guidelines, this module NEVER imports internal
 * `@deepseek-ai/*` UI packages; it relies solely on `react` (provided by the host
 * module loader) and DSH's `--dsw-alias-*` CSS theme tokens.
 */

window.__ModuleLoader__.load({
  id: 'dsh-session-sweep',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports

    const React = require('react')
    let ReactDOM = null
    try {
      ReactDOM = require('react-dom')
    } catch {
      ReactDOM = null
    }
    const {
      createElement: h,
      Fragment,
      useEffect,
      useMemo,
      useState,
      useSyncExternalStore,
    } = React

    const PLUGIN_ID = 'dsh-session-sweep'
    const CLIENT_VERSION = '0.3.0'
    const WORKSPACE_AGE_PRESETS = Object.freeze([3, 7, 14, 30, 90])
    const DEFAULT_SETTINGS = Object.freeze({
      deleteMode: 'recycle',
      confirmBeforeDelete: true,
      deleteSubagents: true,
      staleDays: 30,
      keepRecent: 3,
    })
    const API_PREFIX = '/api/dsh-session-sweep'
    const STYLE_TAG_ID = 'dsh-session-sweep-style'
    const ICON_KEY_TRASH = 'dsh-session-sweep.trash'
    const ICON_KEY_SELECT = 'dsh-session-sweep.select'
    const ICON_KEY_CLOCK = 'dsh-session-sweep.clock'
    const UNGROUPED_TARGET_KIND = 'dsh-session-sweep.ungrouped'

    const DICT = {
      zh: {
        nav: '会话清理',
        title: '会话清理',
        intro: '查看存储分布，按工作区、活跃时间或大小清理会话。不会删除项目文件。',
        menuDelete: '删除会话',
        menuMultiSelect: '多选删除',
        menuExitMultiSelect: '退出多选',
        menuWorkspaceClean: '按时间清理会话',
        menuOlderThan: (d) => `${d} 天前的会话`,
        menuUngroupedOlderThan: (d) => `清理 ${d} 天前的会话`,
        menuCustomAge: '自定义天数…',
        menuUngroupedCustomAge: '自定义天数清理…',
        multiSelected: (n) => `已选 ${n} 项`,
        cancel: '取消',
        delete: '删除',
        deleting: '删除中…',
        refresh: '刷新',
        loading: '正在扫描会话与磁盘占用…',
        modalTitleRecycle: '移入系统回收站',
        modalTitlePermanent: '永久删除会话',
        modalTitleWorkspaceRecycle: '按时间清理工作区会话',
        modalTitleWorkspacePermanent: '按时间永久清理工作区会话',
        modalDescRecycle: '确认后将在后台静默把所选会话的日志、投影缓存和工作区记录移入系统回收站，不影响前端操作，误删可从回收站还原。',
        modalDescPermanent: '确认后将在后台静默从硬盘永久移除所选会话的日志、投影缓存和工作区记录，不影响前端操作，此操作不可恢复。',
        modalDescWorkspaceRecycle: '符合条件的旧会话将在后台静默移入系统回收站，期间不影响聊天或界面操作，误删可从回收站还原。',
        modalDescWorkspacePermanent: '符合条件的旧会话将在后台静默永久删除，期间不影响聊天或界面操作，此操作不可恢复。',
        modalWorkspaceScope: (label, days) => days > 0 ? `工作区「${label}」· ${days} 天前` : `工作区「${label}」· 全部会话`,
        modalCustomDaysLabel: '自定义',
        modalCustomDaysUnit: '天前',
        modalSkipPinned: '跳过已置顶会话',
        modalScanning: '正在统计符合条件的会话…',
        modalNoMatches: (label, days) => days > 0 ? `「${label}」下没有早于 ${days} 天的可清理会话。` : `「${label}」下没有可清理的会话。`,
        modalSkippedPinned: (n) => `已自动跳过 ${n} 条已置顶会话`,
        modalSkippedRunning: (n) => `已自动跳过 ${n} 条运行中会话`,
        modalBatchSummary: (n, size) => `共 ${n} 条会话，预计释放 ${size}`,
        modalSingleSize: (size) => `预计释放 ${size}`,
        modalSubagentNotice: (n, size) => `将连带清理 ${n} 个派生的子代理会话（+${size}），独立分叉（fork）对话不受影响。`,
        modalRunningWarn: (n) => `其中有 ${n} 个会话正在运行任务，继续删除将先停止这些任务。`,
        modalSafeNote: '安全提示：只清理 ~/.dsh 下的会话记录与缓存，不会删除任何工作区代码或 Git worktree。',
        modalStopAndDelete: '停止运行并后台删除',
        modalConfirmRecycle: '后台移入回收站',
        modalConfirmPermanent: '后台永久删除',
        modalIncludeSubagents: '同时清理派生的子代理会话',
        toastRecycled: (count, sub, size) => sub > 0
          ? `后台清理完成，已移入回收站：${count} 条会话（含 ${sub} 个子代理），释放 ${size}`
          : `后台清理完成，已移入回收站：${count} 条会话，释放 ${size}`,
        toastPermanent: (count, sub, size) => sub > 0
          ? `后台清理完成，已永久删除：${count} 条会话（含 ${sub} 个子代理），释放 ${size}`
          : `后台清理完成，已永久删除：${count} 条会话，释放 ${size}`,
        toastSkippedRunningSuffix: (n) => `（跳过 ${n} 条运行中）`,
        toastNoMatches: (label, days) => days > 0 ? `「${label}」下没有早于 ${days} 天的可清理会话` : `「${label}」下没有可清理的会话`,
        toastHostRestartNeeded: '后端工作区清理路由尚未加载，请重启 DSH 一次后重试',
        toastPartial: (ok, fail, size) => `后台清理完成：已删除 ${ok} 条（释放 ${size}），${fail} 条失败`,
        toastError: (msg) => `删除失败：${msg}`,
        toastSaved: '设置已保存',
        cardTotalSpace: '会话总占用',
        cardSessionsSub: (top, sub) => sub > 0 ? `${top} 条会话 · ${sub} 个子代理` : `${top} 条会话`,
        cardStale: (days) => `超 ${days} 天未活跃`,
        cardStaleHint: '点击筛选陈年会话',
        cardEmptyArchive: '空白 / 已归档',
        cardEmptyArchiveSub: (empty, archived) => `${empty} 条空白 · ${archived} 条已归档`,
        filterAll: '全部',
        filterStale: (days) => `超 ${days} 天未用`,
        filterEmpty: '空白会话',
        filterLarge: '大体积 (>1MB)',
        filterArchived: '已归档',
        workspaceAll: '全部工作区',
        workspaceUngrouped: '未分组',
        searchPlaceholder: '搜索标题、会话 ID 或工作区…',
        sortSize: '按占用从大到小',
        sortOldest: '按最久未活跃',
        sortNewest: '按最近活跃',
        sortTitle: '按标题排序',
        selectAllVisible: (n, paged) => `全选${paged ? '所有页的' : ''}筛选结果 (${n})`,
        clearSelection: '清空选择',
        deleteSelected: (n, size, permanent) => `${permanent ? '永久删除' : '移入回收站'} (${n} · ${size})`,
        emptyList: '当前筛选条件下没有可清理的会话。',
        untitled: '未命名会话',
        badgeEmpty: '空白',
        badgeArchived: '已归档',
        badgeRunning: '运行中',
        badgeSubagents: (n) => `+${n} 子代理`,
        justNow: '刚刚',
        minutesAgo: (n) => `${n} 分钟前`,
        hoursAgo: (n) => `${n} 小时前`,
        daysAgo: (n) => `${n} 天前`,
        prefsHeading: '清理偏好',
        prefRecycleTitle: '默认移入系统回收站',
        prefRecycleDescOn: '回收前有 10 秒可撤销。清空系统回收站才释放空间；系统还原不会自动恢复工作区归属。',
        prefRecycleDescOff: '关闭后，确认删除将直接从硬盘永久移除，立即释放空间且不可恢复。',
        prefConfirmTitle: '删除前弹出确认框',
        prefConfirmDesc: '关闭后仅普通单条回收可免确认；Shift 可强制确认。批量和永久删除始终需确认。',
        prefSubagentsTitle: '同时清理子代理会话',
        prefSubagentsDesc: '删除父会话时一并清掉它派生的子代理孤儿日志；独立的 fork 分支不会被连带删除。',
        prefStaleTitle: '陈年会话判定天数',
        prefStaleDesc: '超过该天数未活跃的会话会被归入「陈年会话」快捷筛选。',
        daysUnit: (d) => `${d} 天`,
        close: '关闭',
      },
      en: {
        nav: 'Session Cleanup',
        title: 'Session Cleanup',
        intro: 'Review storage and clean up by workspace, activity or size. Project files stay untouched.',
        menuDelete: 'Delete session',
        menuMultiSelect: 'Select to delete',
        menuExitMultiSelect: 'Exit selection',
        menuWorkspaceClean: 'Clean sessions by age',
        menuOlderThan: (d) => `Older than ${d} days`,
        menuUngroupedOlderThan: (d) => `Delete sessions older than ${d}d`,
        menuCustomAge: 'Custom days…',
        menuUngroupedCustomAge: 'Delete by custom days…',
        multiSelected: (n) => `${n} selected`,
        cancel: 'Cancel',
        delete: 'Delete',
        deleting: 'Deleting…',
        refresh: 'Refresh',
        loading: 'Scanning sessions and disk usage…',
        modalTitleRecycle: 'Move to Recycle Bin',
        modalTitlePermanent: 'Delete Permanently',
        modalTitleWorkspaceRecycle: 'Clean Workspace Sessions by Age',
        modalTitleWorkspacePermanent: 'Permanently Clean Workspace Sessions',
        modalDescRecycle: 'Selected session logs, projection caches, and workspace records will be moved to system trash silently in the background without blocking the UI.',
        modalDescPermanent: 'Selected session logs, projection caches, and workspace records will be permanently removed silently in the background. This cannot be undone.',
        modalDescWorkspaceRecycle: 'Matching old sessions will be moved to system trash silently in the background without blocking chat or UI actions.',
        modalDescWorkspacePermanent: 'Matching old sessions will be permanently deleted silently in the background without blocking the UI. This cannot be undone.',
        modalWorkspaceScope: (label, days) => days > 0 ? `Workspace "${label}" · older than ${days}d` : `Workspace "${label}" · all sessions`,
        modalCustomDaysLabel: 'Custom',
        modalCustomDaysUnit: 'days ago',
        modalSkipPinned: 'Skip pinned sessions',
        modalScanning: 'Scanning matching sessions…',
        modalNoMatches: (label, days) => days > 0 ? `No cleanable sessions older than ${days} days in "${label}".` : `No cleanable sessions in "${label}".`,
        modalSkippedPinned: (n) => `Automatically skipped ${n} pinned session(s)`,
        modalSkippedRunning: (n) => `Automatically skipped ${n} running session(s)`,
        modalBatchSummary: (n, size) => `${n} session(s) · ~${size} to free`,
        modalSingleSize: (size) => `~${size} to free`,
        modalSubagentNotice: (n, size) => `Also removes ${n} spawned subagent session(s) (+${size}). Independent forked conversations are never touched.`,
        modalRunningWarn: (n) => `${n} session(s) currently have running tasks. Continuing will stop them first.`,
        modalSafeNote: 'Safe cleanup: only ~/.dsh session records & caches are removed. Workspace source files and Git worktrees remain untouched.',
        modalStopAndDelete: 'Stop & Delete in Background',
        modalConfirmRecycle: 'Move to Trash in Background',
        modalConfirmPermanent: 'Delete Permanently in Background',
        modalIncludeSubagents: 'Also clean up spawned subagent sessions',
        toastRecycled: (count, sub, size) => sub > 0
          ? `Background cleanup done · moved ${count} (+${sub} subagents) to trash · ${size}`
          : `Background cleanup done · moved ${count} session(s) to trash · ${size}`,
        toastPermanent: (count, sub, size) => sub > 0
          ? `Background cleanup done · deleted ${count} (+${sub} subagents) · freed ${size}`
          : `Background cleanup done · deleted ${count} session(s) · freed ${size}`,
        toastSkippedRunningSuffix: (n) => ` (skipped ${n} running)`,
        toastNoMatches: (label, days) => days > 0 ? `No sessions older than ${days}d in "${label}"` : `No cleanable sessions in "${label}"`,
        toastHostRestartNeeded: 'Backend workspace cleanup route not loaded yet — please restart DSH once',
        toastPartial: (ok, fail, size) => `Background cleanup done: deleted ${ok} (${size}), ${fail} failed`,
        toastError: (msg) => `Delete failed: ${msg}`,
        toastSaved: 'Preference saved',
        cardTotalSpace: 'Total Session Storage',
        cardSessionsSub: (top, sub) => sub > 0 ? `${top} sessions · +${sub} subagents` : `${top} sessions`,
        cardStale: (days) => `Stale (>${days}d)`,
        cardStaleHint: 'Click to filter old sessions',
        cardEmptyArchive: 'Empty / Archived',
        cardEmptyArchiveSub: (empty, archived) => `${empty} empty · ${archived} archived`,
        filterAll: 'All',
        filterStale: (days) => `>${days}d old`,
        filterEmpty: 'Empty',
        filterLarge: 'Large (>1MB)',
        filterArchived: 'Archived',
        workspaceAll: 'All workspaces',
        workspaceUngrouped: 'Ungrouped',
        searchPlaceholder: 'Search title, session ID, or workspace…',
        sortSize: 'Largest first',
        sortOldest: 'Oldest active',
        sortNewest: 'Recently active',
        sortTitle: 'Title A–Z',
        selectAllVisible: (n, paged) => `Select all matches${paged ? ' across pages' : ''} (${n})`,
        clearSelection: 'Clear',
        deleteSelected: (n, size, permanent) => `${permanent ? 'Delete permanently' : 'Move to trash'} (${n} · ${size})`,
        emptyList: 'No sessions match the current filter.',
        untitled: 'Untitled session',
        badgeEmpty: 'Empty',
        badgeArchived: 'Archived',
        badgeRunning: 'Running',
        badgeSubagents: (n) => `+${n} subagents`,
        justNow: 'Just now',
        minutesAgo: (n) => `${n}m ago`,
        hoursAgo: (n) => `${n}h ago`,
        daysAgo: (n) => `${n}d ago`,
        prefsHeading: 'Cleanup Preferences',
        prefRecycleTitle: 'Move deleted sessions to system trash',
        prefRecycleDescOn: 'Undo within 10 seconds. Empty Trash to free space. OS restore does not restore workspace membership.',
        prefRecycleDescOff: 'When off, confirmed deletes are permanently removed from disk right away.',
        prefConfirmTitle: 'Ask before deleting',
        prefConfirmDesc: 'Only a single idle session without children can skip confirmation when using Trash. Shift always asks.',
        prefSubagentsTitle: 'Also delete spawned subagents',
        prefSubagentsDesc: 'Cleans up orphan subagent logs spawned by the parent session. Independent forks are preserved.',
        prefStaleTitle: 'Stale threshold',
        prefStaleDesc: 'Sessions inactive longer than this threshold appear under the Stale quick filter.',
        daysUnit: (d) => `${d}d`,
        close: 'Close',
      },
    }

    function formatBytes(bytes) {
      const n = Number(bytes)
      if (!Number.isFinite(n) || n <= 0) return '0 B'
      if (n < 1024) return `${Math.round(n)} B`
      const units = ['KB', 'MB', 'GB', 'TB']
      let val = n / 1024
      let i = 0
      while (val >= 1024 && i < units.length - 1) {
        val /= 1024
        i += 1
      }
      return `${val >= 100 ? val.toFixed(0) : val >= 10 ? val.toFixed(1) : val.toFixed(2)} ${units[i]}`
    }

    function cleanupBytes(item, settings) {
      return (settings.deleteSubagents ? item?.totalSizeBytes : undefined) ?? item?.sizeBytes ?? 0
    }

    function formatRelativeTime(ms, dict) {
      const ts = Number(ms)
      if (!Number.isFinite(ts) || ts <= 0) return '—'
      const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000))
      if (diffSec < 60) return dict.justNow
      const diffMin = Math.floor(diffSec / 60)
      if (diffMin < 60) return dict.minutesAgo(diffMin)
      const diffHr = Math.floor(diffMin / 60)
      if (diffHr < 24) return dict.hoursAgo(diffHr)
      const diffDays = Math.floor(diffHr / 24)
      if (diffDays <= 90) return dict.daysAgo(diffDays)
      const d = new Date(ts)
      const y = d.getFullYear()
      const m = String(d.getMonth() + 1).padStart(2, '0')
      const day = String(d.getDate()).padStart(2, '0')
      return `${y}-${m}-${day}`
    }

    function TrashIcon({ size = 16 }) {
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 16 16',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.4,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
        focusable: 'false',
      },
      h('path', { d: 'M2.5 4h11' }),
      h('path', { d: 'M6 2.5h4' }),
      h('path', { d: 'M4 4l.7 9a1 1 0 0 0 1 .9h4.6a1 1 0 0 0 1-.9L12 4' }),
      h('path', { d: 'M6.5 7v4M9.5 7v4' }))
    }

    function CheckSquareIcon({ size = 16 }) {
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 16 16',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.4,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
        focusable: 'false',
      },
      h('rect', { x: 2.2, y: 2.2, width: 11.6, height: 11.6, rx: 2.4 }),
      h('path', { d: 'M5.2 8.2l1.9 1.9 3.7-4' }))
    }

    function ClockIcon({ size = 16 }) {
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 16 16',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.4,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
        focusable: 'false',
      },
      h('circle', { cx: 8, cy: 8, r: 5.8 }),
      h('path', { d: 'M8 4.8v3.4l2.3 1.4' }))
    }

    function NativeSwitch({ checked, label, disabled, onChange }) {
      return h('button', {
        type: 'button',
        role: 'switch',
        'aria-checked': checked,
        'aria-label': label,
        disabled: Boolean(disabled),
        className: `dsc-switch ${checked ? 'dsc-switch-on' : ''}`,
        onClick: () => { if (!disabled) onChange(!checked) },
      }, h('span', { className: 'dsc-switch-knob' }))
    }

    const CSS = `
      .dsc-danger-item,
      .dsc-danger-item:not(:disabled) {
        color: var(--dsw-alias-state-error-primary) !important;
      }
      .dsc-danger-btn {
        color: var(--dsw-alias-state-error-primary) !important;
        border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 45%, transparent) !important;
      }
      .dsc-danger-btn:hover:not(:disabled) {
        background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 12%, transparent) !important;
      }
      .dsc-danger-btn.dsc-permanent, .dsc-danger-btn.dsc-permanent:hover:not(:disabled) {
        background: var(--dsw-alias-state-error-primary) !important;
        color: var(--dsw-alias-bg-layer-1) !important;
      }
      .dsc-settings summary, .dsc-modal summary { cursor: pointer; padding-block: 5px; }
      .dsc-modal > * { flex-shrink: 0; }
      .dsc-progress { bottom: 80px !important; max-height: 32vh; overflow: auto; width: max-content; box-sizing: border-box; }
      .dsc-progress .dsc-job + .dsc-job { border-top: 1px solid var(--dsw-alias-border-l1); padding-top: 8px; margin-top: 8px; }
      .dsc-job-name { display: block; max-width: min(440px, 75vw); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500; }
      .dsc-job progress { flex: 1 1 60px; }
      .dsc-progress progress, .dsc-settings progress { width: 90px; accent-color: var(--dsw-alias-brand-primary); }
      .dsc-stack { display: flex; overflow: hidden; height: 10px; border-radius: 8px; margin: 9px 0; }
      .dsc-legend { display: flex; flex-wrap: wrap; gap: 12px; font-size: 12px; }
      .dsc-legend i { display: inline-block; width: 8px; height: 8px; border-radius: 50%; margin-right: 5px; }
      .dsc-input:focus-visible, .dsc-select:focus-visible, .dsc-days-input:focus-visible, .dsc-switch:focus-visible, .dsc-modal-close:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }
      .dsc-footer-bar, .dsc-footer-actions, .dsc-modal-footer { flex-wrap: wrap; }
      .dsc-report { overflow-wrap: anywhere; font-size: 12px; padding-block: 6px; }
      .dsc-legacy-menu-btn {
        all: unset;
        box-sizing: border-box;
        display: flex;
        align-items: center;
        gap: 8px;
        width: 100%;
        padding: 7px 10px;
        border-radius: 6px;
        font-size: 13px;
        line-height: 18px;
        cursor: pointer;
        color: var(--dsw-alias-label-primary);
      }
      .dsc-legacy-menu-btn:hover {
        background: color-mix(in srgb, var(--dsw-alias-label-primary) 7%, transparent);
      }
      .dsc-footer-bar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        padding: 6px 8px;
        margin: 4px 0;
        border-radius: 8px;
        border: 1px solid var(--dsw-alias-border-l2);
        background: var(--dsw-alias-bg-layer-2);
        font-size: 12px;
      }
      .dsc-footer-count {
        color: var(--dsw-alias-label-primary);
        font-weight: 500;
        white-space: nowrap;
      }
      .dsc-footer-actions {
        display: flex;
        align-items: center;
        gap: 6px;
      }
      .dsc-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        height: 28px;
        padding: 0 10px;
        border: 1px solid var(--dsw-alias-border-l2);
        background: var(--dsw-alias-bg-layer-1);
        color: var(--dsw-alias-label-primary);
        border-radius: 7px;
        font-size: 12px;
        line-height: 18px;
        cursor: pointer;
        white-space: nowrap;
      }
      .dsc-btn:hover:not(:disabled) {
        background: color-mix(in srgb, var(--dsw-alias-label-primary) 7%, transparent);
      }
      .dsc-btn:disabled {
        opacity: 0.45;
        cursor: not-allowed;
      }
      .dsc-btn-lg {
        height: 34px;
        padding: 0 14px;
        font-size: 13px;
        font-weight: 500;
      }
      .dsc-row-checkbox {
        appearance: auto;
        width: 14px;
        height: 14px;
        margin: 0 6px 0 2px;
        flex: none;
        cursor: pointer;
        accent-color: var(--dsw-alias-brand-primary);
      }
      .dsc-backdrop {
        pointer-events: auto;
        position: fixed;
        inset: 0;
        z-index: 9999;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 16px;
        background: color-mix(in srgb, var(--dsw-alias-label-primary) 35%, transparent);
        backdrop-filter: blur(2px);
      }
      .dsc-modal {
        width: min(460px, 100%);
        max-height: 85vh;
        overflow: auto;
        border-radius: 14px;
        border: 1px solid var(--dsw-alias-border-l2);
        background: var(--dsw-alias-bg-layer-1);
        color: var(--dsw-alias-label-primary);
        box-shadow: 0 16px 48px color-mix(in srgb, var(--dsw-alias-label-primary) 16%, transparent);
        padding: 18px 20px;
        display: flex;
        flex-direction: column;
        gap: 12px;
      }
      .dsc-modal-header {
        display: flex;
        justify-content: space-between;
        align-items: flex-start;
        gap: 12px;
      }
      .dsc-modal-title {
        margin: 0;
        font-size: 16px;
        font-weight: 600;
        line-height: 22px;
      }
      .dsc-modal-close {
        all: unset;
        cursor: pointer;
        width: 26px;
        height: 26px;
        border-radius: 6px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        color: var(--dsw-alias-label-secondary);
        font-size: 16px;
      }
      .dsc-modal-close:hover {
        background: color-mix(in srgb, var(--dsw-alias-label-primary) 7%, transparent);
      }
      .dsc-modal-desc {
        margin: 0;
        font-size: 13px;
        line-height: 19px;
        color: var(--dsw-alias-label-secondary);
      }
      .dsc-modal-box {
        padding: 10px 12px;
        border-radius: 8px;
        border: 1px solid var(--dsw-alias-border-l1, var(--dsw-alias-border-l2));
        background: var(--dsw-alias-bg-layer-2);
        display: flex;
        flex-direction: column;
        gap: 4px;
      }
      .dsc-modal-target-title {
        font-size: 13px;
        font-weight: 600;
        word-break: break-word;
      }
      .dsc-modal-muted {
        color: var(--dsw-alias-label-secondary);
        font-size: 12px;
        line-height: 18px;
      }
      .dsc-modal-warn {
        padding: 8px 10px;
        border-radius: 8px;
        background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 12%, transparent);
        color: var(--dsw-alias-state-error-primary);
        font-size: 12px;
        line-height: 18px;
      }
      .dsc-modal-list {
        max-height: 140px;
        overflow: auto;
        margin: 4px 0 0;
        padding-left: 16px;
        font-size: 12px;
        color: var(--dsw-alias-label-secondary);
      }
      .dsc-modal-check {
        display: flex;
        align-items: center;
        gap: 8px;
        font-size: 12px;
        cursor: pointer;
        user-select: none;
      }
      .dsc-modal-footer {
        display: flex;
        justify-content: flex-end;
        gap: 8px;
        margin-top: 4px;
      }
      .dsc-age-controls {
        display: flex;
        flex-direction: column;
        gap: 8px;
      }
      .dsc-custom-days {
        display: flex;
        align-items: center;
        gap: 8px;
        font-size: 12px;
        color: var(--dsw-alias-label-secondary);
      }
      .dsc-days-input {
        width: 78px;
        height: 28px;
        padding: 0 8px;
        border-radius: 7px;
        border: 1px solid var(--dsw-alias-border-l2);
        background: var(--dsw-alias-bg-layer-1);
        color: var(--dsw-alias-label-primary);
        font-size: 12px;
        outline: none;
      }
      .dsc-toast {
        position: fixed;
        bottom: 24px;
        left: 50%;
        transform: translateX(-50%);
        z-index: 10000;
        padding: 9px 16px;
        border-radius: 10px;
        border: 1px solid var(--dsw-alias-border-l2);
        background: var(--dsw-alias-bg-layer-1);
        color: var(--dsw-alias-label-primary);
        box-shadow: 0 8px 28px color-mix(in srgb, var(--dsw-alias-label-primary) 16%, transparent);
        font-size: 13px;
        line-height: 19px;
        max-width: min(520px, 90vw);
        pointer-events: auto;
      }
      .dsc-toast-success {
        border-color: color-mix(in srgb, var(--dsw-alias-state-success-primary) 50%, transparent);
      }
      .dsc-switch {
        all: unset;
        position: relative;
        display: inline-block;
        width: 40px;
        height: 22px;
        min-width: 40px;
        border-radius: 11px;
        border: 1px solid var(--dsw-alias-border-l2);
        background: var(--dsw-alias-bg-layer-2);
        cursor: pointer;
        transition: background-color 0.16s ease, border-color 0.16s ease;
        flex: none;
      }
      .dsc-switch-on {
        background: var(--dsw-alias-brand-primary) !important;
        border-color: transparent !important;
      }
      .dsc-switch-knob {
        position: absolute;
        top: 2px;
        left: 2px;
        width: 16px;
        height: 16px;
        border-radius: 50%;
        background: var(--dsw-alias-bg-layer-1);
        box-shadow: 0 1px 3px color-mix(in srgb, var(--dsw-alias-label-primary) 16%, transparent);
        transition: left 0.16s ease;
        display: block;
      }
      .dsc-switch-on .dsc-switch-knob {
        left: 20px;
      }
      .dsc-settings, .dsc-settings * { box-sizing: border-box; }
      .dsc-settings {
        display: flex;
        flex-direction: column;
        gap: 16px;
        width: 100%;
        max-width: 780px;
        padding-bottom: 24px;
        color: var(--dsw-alias-label-primary);
      }
      .dsc-header {
        display: flex;
        justify-content: space-between;
        align-items: flex-start;
        gap: 12px;
      }
      .dsc-heading {
        margin: 0;
        font-size: 18px;
        font-weight: 600;
        line-height: 24px;
      }
      .dsc-intro {
        margin: 4px 0 0;
        font-size: 12px;
        line-height: 18px;
        color: var(--dsw-alias-label-secondary);
      }
      .dsc-cards {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(124px, 1fr));
        gap: 10px;
      }
      @media (max-width: 640px) {
        .dsc-cards { grid-template-columns: 1fr; }
      }
      .dsc-card {
        min-width: 0;
        padding: 12px 14px;
        border-radius: 10px;
        border: 1px solid var(--dsw-alias-border-l1, var(--dsw-alias-border-l2));
        background: var(--dsw-alias-bg-layer-2);
        text-align: left;
        cursor: pointer;
        transition: background-color 0.14s ease;
      }
      .dsc-card:hover {
        background: color-mix(in srgb, var(--dsw-alias-label-primary) 7%, transparent);
      }
      .dsc-card-label {
        font-size: 12px;
        color: var(--dsw-alias-label-secondary);
      }
      .dsc-card-value {
        margin-top: 4px;
        font-size: 18px;
        font-weight: 600;
        color: var(--dsw-alias-label-primary);
      }
      .dsc-card-sub {
        margin-top: 2px;
        font-size: 11px;
        color: var(--dsw-alias-label-secondary);
      }
      .dsc-toolbar {
        display: flex;
        flex-direction: column;
        gap: 8px;
      }
      .dsc-pills {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
      }
      .dsc-pill {
        border: 1px solid var(--dsw-alias-border-l2);
        background: transparent;
        color: var(--dsw-alias-label-secondary);
        border-radius: 999px;
        padding: 4px 10px;
        font-size: 12px;
        cursor: pointer;
      }
      .dsc-pill:hover {
        background: color-mix(in srgb, var(--dsw-alias-label-primary) 7%, transparent);
      }
      .dsc-pill-active {
        color: var(--dsw-alias-label-primary);
        border-color: var(--dsw-alias-brand-primary);
        background: color-mix(in srgb, var(--dsw-alias-brand-primary) 14%, transparent);
        font-weight: 500;
      }
      .dsc-controls {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
        align-items: center;
      }
      .dsc-input, .dsc-select {
        max-width: 100%;
        height: 32px;
        padding: 0 10px;
        border-radius: 7px;
        border: 1px solid var(--dsw-alias-border-l2);
        background: var(--dsw-alias-bg-layer-1);
        color: var(--dsw-alias-label-primary);
        font-size: 12px;
        outline: none;
      }
      .dsc-input {
        flex: 1 1 180px;
        min-width: 140px;
      }
      .dsc-select option {
        background: var(--dsw-alias-bg-layer-1);
        color: var(--dsw-alias-label-primary);
      }
      .dsc-bulk-bar {
        display: flex;
        justify-content: space-between;
        align-items: center;
        gap: 8px;
        flex-wrap: wrap;
        padding: 8px 10px;
        border-radius: 8px;
        border: 1px solid var(--dsw-alias-border-l1, var(--dsw-alias-border-l2));
        background: var(--dsw-alias-bg-layer-2);
        font-size: 12px;
      }
      .dsc-list {
        border: 1px solid var(--dsw-alias-border-l1, var(--dsw-alias-border-l2));
        border-radius: 10px;
        overflow: hidden;
        max-height: 380px;
        overflow-y: auto;
      }
      .dsc-row {
        display: flex;
        align-items: center;
        gap: 10px;
        padding: 9px 12px;
        border-bottom: 1px solid var(--dsw-alias-border-l1);
        font-size: 13px;
      }
      .dsc-row:last-child { border-bottom: none; }
      .dsc-row:hover {
        background: color-mix(in srgb, var(--dsw-alias-label-primary) 7%, transparent);
      }
      .dsc-row-main {
        flex: 1;
        min-width: 0;
        display: flex;
        flex-direction: column;
        gap: 2px;
      }
      .dsc-row-title-line {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 6px;
        min-width: 0;
      }
      .dsc-row-title {
        max-width: 100%;
        font-weight: 500;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .dsc-row-meta {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
        font-size: 11px;
        color: var(--dsw-alias-label-secondary);
      }
      .dsc-badge {
        display: inline-block;
        padding: 1px 6px;
        border-radius: 999px;
        font-size: 10px;
        line-height: 15px;
        border: 1px solid var(--dsw-alias-border-l2);
        color: var(--dsw-alias-label-secondary);
        flex: none;
      }
      .dsc-badge-warn {
        border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 45%, transparent);
        color: var(--dsw-alias-state-error-primary);
      }
      .dsc-row-size {
        flex: none;
        font-size: 12px;
        font-variant-numeric: tabular-nums;
        color: var(--dsw-alias-label-secondary);
        min-width: 68px;
        text-align: right;
      }
      .dsc-empty {
        padding: 28px 16px;
        text-align: center;
        font-size: 13px;
        color: var(--dsw-alias-label-secondary);
      }
      .dsc-prefs {
        border-top: 1px solid var(--dsw-alias-border-l1, var(--dsw-alias-border-l2));
        padding-top: 14px;
      }
      .dsc-prefs-title {
        margin: 0 0 4px;
        font-size: 14px;
        font-weight: 600;
      }
      .dsc-pref-row {
        display: flex;
        justify-content: space-between;
        align-items: center;
        gap: 16px;
        padding: 12px 0;
        border-bottom: 1px solid var(--dsw-alias-border-l1);
      }
      .dsc-pref-row:last-child { border-bottom: none; }
      .dsc-pref-label {
        font-size: 13px;
        line-height: 19px;
      }
      .dsc-pref-desc {
        margin-top: 2px;
        font-size: 12px;
        line-height: 17px;
        color: var(--dsw-alias-label-secondary);
      }
    `

    async function apiFetch(path, options = {}) {
      const res = await fetch(`${API_PREFIX}${path}`, {
        method: options.method || 'GET',
        headers: options.body !== undefined ? { 'content-type': 'application/json' } : undefined,
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
        credentials: 'same-origin',
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok || data?.ok === false) {
        const err = new Error(data?.error || `HTTP ${res.status}`)
        err.status = res.status
        err.code = data?.code || 'HTTP_ERROR'
        err.details = data?.details
        throw err
      }
      return data
    }

    function createStore(initial) {
      let state = initial
      const listeners = new Set()
      return {
        get: () => state,
        set(updater) {
          state = typeof updater === 'function' ? updater(state) : { ...state, ...updater }
          for (const fn of listeners) fn()
        },
        subscribe(fn) {
          listeners.add(fn)
          return () => listeners.delete(fn)
        },
      }
    }

    function safeGet(ctx, serviceName) {
      try {
        if (ctx && typeof ctx.get === 'function') return ctx.get(serviceName) ?? null
        return ctx?.[serviceName] ?? null
      } catch {
        return null
      }
    }

    function getLocaleLang(ctx) {
      try {
        const localeSvc = safeGet(ctx, 'locale')
        const snap = localeSvc?.getSnapshot?.()
        const raw = String(snap?.locale || snap?.language || (typeof navigator !== 'undefined' ? navigator.language : 'zh')).toLowerCase()
        return raw.startsWith('zh') ? 'zh' : 'en'
      } catch {
        return 'zh'
      }
    }

    const inject = ['slots']

    function apply(ctx) {
      const slots = safeGet(ctx, 'slots')
      if (!slots) return

      ctx.effect(() => {
        if (typeof document === 'undefined') return () => {}
        if (!document.getElementById(STYLE_TAG_ID)) {
          const styleEl = document.createElement('style')
          styleEl.id = STYLE_TAG_ID
          styleEl.textContent = CSS
          document.head.appendChild(styleEl)
        }
        return () => {
          const el = document.getElementById(STYLE_TAG_ID)
          if (el) el.remove()
        }
      }, `${PLUGIN_ID}: style`)

      const store = createStore({
        settings: { ...DEFAULT_SETTINGS },
        platform: 'win32',
        multiSelect: false,
        selectedIds: [],
        modal: null,
        toast: null,
        inventoryVersion: 0,
        jobs: [],
      })

      const reportStatus = (patch) => {
        apiFetch('/client-status', {
          method: 'POST',
          body: { clientVersion: CLIENT_VERSION, ...patch },
        }).catch(() => {})
      }

      let toastSeq = 0
      let toastTimer = null
      const showToast = (text, tone = undefined) => {
        toastSeq += 1
        const id = toastSeq
        store.set({ toast: { id, text, tone } })
        if (toastTimer) clearTimeout(toastTimer)
        toastTimer = setTimeout(() => {
          store.set((s) => s.toast?.id === id ? { ...s, toast: null } : s)
        }, 4000)
      }

      const loadSettings = async () => {
        try {
          const data = await apiFetch('/settings')
          if (data?.settings) {
            store.set({ settings: data.settings, platform: data.platform || 'win32' })
          }
        } catch {
          // keep defaults
        }
      }

      const saveSettings = async (patch) => {
        const prev = store.get().settings || DEFAULT_SETTINGS
        store.set({ settings: { ...prev, ...patch } })
        try {
          const data = await apiFetch('/settings', { method: 'POST', body: patch })
          if (data?.settings) {
            store.set({ settings: data.settings })
          }
          showToast(DICT[getLocaleLang(ctx)].toastSaved, 'success')
        } catch (error) {
          store.set({ settings: prev })
          showToast(String(error?.message || error))
        }
      }

      const leaveIfCurrent = (ids) => {
        const idSet = new Set(ids.map(String))
        try {
          const uiWorkspace = safeGet(ctx, 'uiWorkspace')
          const currentId = uiWorkspace?.mainReference?.sessionId
          if (currentId && idSet.has(String(currentId)) && typeof uiWorkspace.clearMain === 'function') {
            uiWorkspace.clearMain()
            return true
          }
        } catch {
          // ignore
        }
        return false
      }

      const removeFromHostSidebar = (removedIds = []) => {
        if (!removedIds || removedIds.length === 0) return
        try {
          const sessions = safeGet(ctx, 'sessions')
          if (sessions && typeof sessions.handleSessionRemoved === 'function') {
            for (const id of removedIds) {
              try { sessions.handleSessionRemoved(String(id)) } catch { /* ignore */ }
            }
          }
        } catch {
          // ignore
        }
      }

      const refreshHostSidebar = (removedIds = []) => {
        removeFromHostSidebar(removedIds)
        try {
          const sessions = safeGet(ctx, 'sessions')
          if (sessions && typeof sessions.refresh === 'function') {
            sessions.refresh()
          }
        } catch {
          // ignore
        }
      }

      const trackedJobs = new Map() // jobId -> session IDs already removed from the sidebar
      let pollInterval = null
      let earlyPollTimer = null
      let pollInFlight = false
      let previewSeq = 0
      let customDaysTimer = null

      const stopJobPolling = () => {
        if (earlyPollTimer) {
          clearTimeout(earlyPollTimer)
          earlyPollTimer = null
        }
        if (pollInterval) {
          clearInterval(pollInterval)
          pollInterval = null
        }
      }

      const text = (zh, en) => getLocaleLang(ctx) === 'zh' ? zh : en
      const activeJob = job => job.status === 'queued' || job.status === 'running'
      // Keep cancel buttons in a stable order while polling. The history limit
      // applies to finished jobs only, never to an active job's undo control.
      const orderJobs = jobs => {
        let finished = 0
        return jobs.sort((a, b) => Number(activeJob(b)) - Number(activeJob(a)) ||
          (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0) || a.id.localeCompare(b.id))
          .filter(job => activeJob(job) || ++finished <= 30)
      }
      const post = (path, body) => apiFetch(path, { method: 'POST', body })
      const jobSummary = job => {
        const n = job.deleted.length + job.deletedSubagents.length
        const size = formatBytes(job.mode === 'permanent' ? job.freedBytes : job.recycledBytes)
        const skipped = job.skipped?.length || 0
        const verb = job.mode === 'permanent' ? text('永久删除', 'Deleted') : text('移入回收站', 'Moved to trash')
        return `${verb} ${n} · ${size} · ${text('跳过', 'Skipped')} ${skipped} · ${text('失败', 'Failed')} ${job.failed.length}`
      }
      const applyJobUpdate = job => {
        const tracked = trackedJobs.get(job.id)
        if (!tracked) return
        const removed = [...job.deleted, ...job.deletedSubagents].filter(id => !tracked.has(id))
        for (const id of removed) tracked.add(id)
        if (removed.length) {
          leaveIfCurrent(removed)
          removeFromHostSidebar(removed)
        }
        const finished = !activeJob(job)
        store.set(s => ({ ...s, jobs: orderJobs([job, ...s.jobs.filter(j => j.id !== job.id)]),
          inventoryVersion: s.inventoryVersion + (finished ? 1 : 0) }))
        if (!finished) return
        trackedJobs.delete(job.id)
        if (!trackedJobs.size) stopJobPolling()
        refreshHostSidebar([])
        const cancelled = job.status === 'cancelled' ? text('已取消 · ', 'Cancelled · ') : ''
        showToast(cancelled + (job.error || jobSummary(job)), job.failed.length || job.error || job.skipped?.length ? undefined : 'success')
      }
      const pollJobsOnce = async () => {
        if (pollInFlight || !trackedJobs.size) return
        const jobIds = [...trackedJobs.keys()]
        pollInFlight = true
        try {
          const { jobs } = await post('/jobs/status', { jobIds })
          for (const job of jobs) applyJobUpdate(job)
          const seen = new Set(jobs.map(j => j.id))
          const missing = jobIds.filter(id => !seen.has(id) && trackedJobs.has(id))
          if (missing.length) {
            for (const id of missing) trackedJobs.delete(id)
            store.set(s => ({ ...s, jobs: s.jobs.filter(j => !missing.includes(j.id)), inventoryVersion: s.inventoryVersion + 1 }))
            showToast(text('任务状态已失效，请刷新核对', 'Task status expired. Refresh to verify.'))
          }
          if (!trackedJobs.size) stopJobPolling()
        } catch { /* retry transient errors without resubmitting */ }
        finally { pollInFlight = false }
      }
      const trackJob = job => {
        if (!trackedJobs.has(job.id)) trackedJobs.set(job.id, new Set())
        applyJobUpdate(job)
        if (trackedJobs.size && !pollInterval) {
          earlyPollTimer = setTimeout(pollJobsOnce, 220)
          pollInterval = setInterval(pollJobsOnce, 800)
        }
      }
      const syncHistory = jobs => {
        const known = new Set(store.get().jobs.map(j => j.id))
        const fresh = jobs.filter(j => !known.has(j.id))
        if (!fresh.length) return
        store.set(s => ({ ...s, jobs: orderJobs([...s.jobs, ...fresh]) }))
        for (const job of fresh.filter(activeJob)) trackJob(job)
      }
      const cancelJob = async jobId => {
        try { applyJobUpdate((await post('/jobs/cancel', { jobId })).job) }
        catch (err) { showToast(err.message) }
      }
      const closePreview = () => {
        previewSeq++
        clearTimeout(customDaysTimer)
        store.set({ modal: null })
      }
      const canConfirm = modal => Boolean(modal && !modal.loading && !modal.error && modal.plan?.planId &&
        modal.plan.targets.length && modal.plan.totalSessions > 0 &&
        (modal.mode !== 'permanent' || modal.confirmCount === String(modal.plan.totalSessions)))
      const submit = async modal => {
        // Recheck the current object too: an old render must not authorize a
        // stale plan, even during debounce or a double click.
        if (store.get().modal !== modal || !canConfirm(modal)) return
        const { plan } = modal
        closePreview()
        exitMultiSelect()
        try {
          const { job } = await post('/jobs', { planId: plan.planId, confirmed: true,
            confirmedCount: plan.totalSessions, stopRunning: plan.hasRunning,
            label: modal.displayTitle || plan.targets[0].title || modal.fallbackTitles?.[plan.targets[0].sessionId] || plan.targets[0].sessionId })
          trackJob(job)
        } catch (err) {
          if (err.status >= 400 && err.status < 500) return showToast(DICT[getLocaleLang(ctx)].toastError(err.message))
          // A lost response is not a failed deletion. Reconnect to any running
          // jobs without replaying the request or claiming that nothing moved.
          showToast(text('提交结果不明，请先核对最近清理记录，不要重复提交。', 'Submission uncertain. Check recent cleanup jobs before retrying.'))
          apiFetch('/jobs').then(({ jobs }) => { if (jobs) syncHistory(jobs) }).catch(() => {})
        }
      }

      const updatePreview = (next, debounce = false, quick = false) => {
        const seq = ++previewSeq
        clearTimeout(customDaysTimer)
        const workspace = next.kind === 'workspaceAge'
        const days = Number(next.customDaysInput)
        const invalid = workspace && (!String(next.customDaysInput).trim() || !Number.isInteger(days) || days < 0 || days > 3650)
        const modal = { ...next, plan: null, confirmCount: '', loading: !invalid,
          error: invalid ? text('请输入 0–3650 之间的整数天数', 'Enter a whole number of days from 0 to 3650') : null }
        store.set({ modal })
        if (invalid) return
        const scan = async () => {
          const body = { mode: modal.mode, includeSubagents: modal.includeSubagents }
          if (workspace) {
            body.scanId = modal.scanId
            body.workspaceFilter = { ungrouped: modal.ungrouped, workspaceId: modal.workspaceId,
              workspacePath: modal.workspacePath, workspaceTitle: modal.displayTitle, olderThanDays: days,
              skipPinned: modal.skipPinned, includeArchived: modal.includeArchived, keepRecent: modal.keepRecent }
          } else body.sessionIds = modal.ids
          try {
            const { plan } = await post(workspace ? '/preview-workspace' : '/preview', body)
            if (previewSeq !== seq) return
            if (!Array.isArray(plan?.targets) || !Array.isArray(plan.subagents) || plan.mode !== modal.mode ||
                plan.includeSubagents !== modal.includeSubagents || plan.totalSessions !== plan.targets.length + plan.subagents.length ||
                (plan.totalSessions && !plan.planId)) throw new Error(text('无效预览，请重新扫描或重载插件', 'Invalid preview. Rescan or reload the plugin.'))
            const ready = { ...modal, plan, scanId: plan.scanId, loading: false }
            store.set({ modal: ready })
            const first = plan.targets[0]
            if (quick && plan.totalSessions === 1 && first && !first.pinned && !first.archived && !plan.hasRunning) void submit(ready)
          } catch (err) {
            if (previewSeq === seq) store.set({ modal: { ...modal, loading: false, error: err.message } })
          }
        }
        if (debounce) customDaysTimer = setTimeout(scan, 220)
        else return scan()
      }
      const requestWorkspaceClean = ({ ungrouped, workspaceId, workspacePath, displayTitle, olderThanDays }) => {
        const settings = store.get().settings
        return updatePreview({ kind: 'workspaceAge', ungrouped, workspaceId, workspacePath, displayTitle,
          customDaysInput: String(olderThanDays), skipPinned: true, includeArchived: false,
          keepRecent: settings.keepRecent ?? 3, mode: settings.deleteMode, includeSubagents: settings.deleteSubagents })
      }
      const requestDelete = (ids, options = {}) => {
        const unique = [...new Set(ids.map(String).filter(Boolean))]
        if (!unique.length) return
        const settings = store.get().settings
        const mode = options.mode || settings.deleteMode
        const quick = mode === 'recycle' && !settings.confirmBeforeDelete && !options.forceConfirm && unique.length === 1
        return updatePreview({ kind: 'sessions', ids: unique, mode, fallbackTitles: options.fallbackTitles,
          includeSubagents: options.includeSubagents ?? settings.deleteSubagents }, false, quick)
      }

      const sidebarRows = () => Array.from(document.querySelectorAll('[data-row-key^="session:"]'))
      const rowId = row => (row.getAttribute('data-row-key') || '').slice('session:'.length)
      const protectedItem = (item, settings) => !item || !item.canDeleteOnDisk || item.pinned || item.isRunning ||
        item.archived || item.hasSchedule || item.recentRank <= (settings.keepRecent ?? 3)
      let selectionAnchor = null
      const toggleSelection = (id, range) => {
        const { selectedIds, sidebarItems, settings } = store.get()
        const next = new Set(selectedIds)
        const remove = next.has(id)
        const ids = range && selectionAnchor ? sidebarRows().map(rowId) : []
        const from = ids.indexOf(selectionAnchor), to = ids.indexOf(id)
        if (from >= 0 && to >= 0) {
          for (const key of ids.slice(Math.min(from, to), Math.max(from, to) + 1)) {
            if (remove) next.delete(key)
            else if (!protectedItem(sidebarItems?.get(key), settings)) next.add(key)
          }
        } else if (remove) next.delete(id)
        else next.add(id)
        selectionAnchor = id
        store.set({ selectedIds: [...next] })
      }
      const enterMultiSelect = initialId => {
        selectionAnchor = initialId
        store.set({ multiSelect: true, selectedIds: initialId ? [String(initialId)] : [], sidebarItems: null })
        apiFetch('/inventory').then(({ items }) => {
          if (store.get().multiSelect && items) store.set({ sidebarItems: new Map(items.map(it => [it.sessionId, it])) })
        }).catch(err => showToast(err.message))
      }
      const exitMultiSelect = () => store.set({ multiSelect: false, selectedIds: [], sidebarItems: null })

      let shiftHeld = false
      const trackKeys = () => {
        if (typeof window === 'undefined') return () => {}
        const onDown = (ev) => {
          if (ev.key === 'Shift') shiftHeld = true
          if (ev.key === 'Escape') {
            const st = store.get()
            if (st.modal) {
              closePreview()
            } else if (st.multiSelect) {
              exitMultiSelect()
            }
          }
        }
        const onUp = (ev) => { if (ev.key === 'Shift') shiftHeld = false }
        const onBlur = () => { shiftHeld = false }
        window.addEventListener('keydown', onDown)
        window.addEventListener('keyup', onUp)
        window.addEventListener('blur', onBlur)
        return () => {
          window.removeEventListener('keydown', onDown)
          window.removeEventListener('keyup', onUp)
          window.removeEventListener('blur', onBlur)
        }
      }

      const installMultiSelectDomController = () => {
        if (typeof document === 'undefined') return () => {}
        let observer, frame, previous
        const sync = () => {
          frame = null
          const { selectedIds, multiSelect, sidebarItems, settings } = store.get()
          if (!multiSelect) return
          const selected = new Set(selectedIds)
          const rows = sidebarRows()
          // Legacy hosts expose a menu slot but no per-row selection slot. Scope
          // observation to the shared list, never the streaming conversation.
          let root = rows[0]?.parentElement
          while (root && !root.contains(rows.at(-1))) root = root.parentElement
          if (root && root !== document.body && root !== document.documentElement) {
            observer.disconnect()
            observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-row-key'] })
          }
          for (const row of rows) {
            const id = rowId(row)
            let box = row.querySelector(':scope > input.dsc-row-checkbox')
            if (!box) {
              box = document.createElement('input')
              box.type = 'checkbox'
              box.className = 'dsc-row-checkbox'
              box.addEventListener('click', ev => { ev.stopPropagation(); toggleSelection(rowId(row), ev.shiftKey) })
              row.prepend(box)
            }
            const item = sidebarItems?.get(id)
            box.checked = selected.has(id)
            box.title = (item && protectedItem(item, settings) ? text('全选跳过 · ', 'Excluded from select all · ') : '') + (item?.title || id)
            box.setAttribute('aria-label', box.title)
          }
        }
        const schedule = () => { if (frame == null) frame = window.requestAnimationFrame(sync) }
        const capture = ev => {
          const row = ev.target.closest?.('[data-row-key^="session:"]')
          if (!row || ev.target.closest('button, input')) return
          ev.preventDefault()
          ev.stopPropagation()
          toggleSelection(rowId(row), ev.shiftKey)
        }
        const stop = () => {
          observer?.disconnect()
          observer = null
          if (frame != null) window.cancelAnimationFrame(frame)
          frame = null
          document.removeEventListener('click', capture, true)
          for (const box of document.querySelectorAll('input.dsc-row-checkbox')) box.remove()
        }
        const unsub = store.subscribe(() => {
          const st = store.get()
          if (st.multiSelect && !observer) {
            observer = new MutationObserver(schedule)
            document.addEventListener('click', capture, true)
            schedule()
          } else if (!st.multiSelect && observer) stop()
          else if (observer && (previous?.selectedIds !== st.selectedIds || previous?.sidebarItems !== st.sidebarItems)) schedule()
          previous = st
        })
        return () => { unsub(); stop() }
      }

      const installUngroupedContextMenuController = () => {
        if (typeof document === 'undefined') return () => {}
        const onContextMenu = (ev) => {
          const target = ev.target
          if (!(target instanceof Element)) return
          if (target.closest('[data-row-key^="session:"]')) return
          const ungroupedRow = target.closest('[data-row-key="workspace:"]')
          if (!ungroupedRow) return
          const cm = safeGet(ctx, 'contextMenus')
          if (!cm || typeof cm.open !== 'function') return
          ev.preventDefault()
          ev.stopPropagation()
          const dict = DICT[getLocaleLang(ctx)]
          const rect = ev.clientX === 0 && ev.clientY === 0 ? ungroupedRow.getBoundingClientRect() : null
          const x = rect ? rect.left : ev.clientX
          const y = rect ? rect.bottom : ev.clientY
          reportStatus({ lastEvent: 'menu:ungrouped:open', lastError: null })
          cm.open(
            { kind: UNGROUPED_TARGET_KIND, value: { ungrouped: true, displayTitle: dict.workspaceUngrouped } },
            { x, y },
          )
        }
        document.addEventListener('contextmenu', onContextMenu, true)
        return () => document.removeEventListener('contextmenu', onContextMenu, true)
      }

      // ---- Components ----

      function LegacyDeleteMenuItem({ sessionId, displayTitle, useMenuOpenState }) {
        const [, setMenuOpen] = typeof useMenuOpenState === 'function' ? useMenuOpenState() : [false, () => {}]
        const dict = DICT[getLocaleLang(ctx)]
        return h('button', {
          type: 'button',
          role: 'menuitem',
          className: 'dsc-legacy-menu-btn dsc-danger-item',
          onClick: (ev) => {
            setMenuOpen(false)
            requestDelete([String(sessionId)], {
              forceConfirm: Boolean(ev?.shiftKey || shiftHeld),
              fallbackTitles: displayTitle ? { [sessionId]: displayTitle } : {},
            })
          },
        }, h(TrashIcon, { size: 14 }), h('span', null, dict.menuDelete))
      }

      function LegacyMultiSelectMenuItem({ sessionId, useMenuOpenState }) {
        const [, setMenuOpen] = typeof useMenuOpenState === 'function' ? useMenuOpenState() : [false, () => {}]
        const state = useSyncExternalStore(store.subscribe, store.get)
        const dict = DICT[getLocaleLang(ctx)]
        return h('button', {
          type: 'button',
          role: 'menuitem',
          className: 'dsc-legacy-menu-btn',
          onClick: () => {
            setMenuOpen(false)
            if (state.multiSelect) exitMultiSelect()
            else enterMultiSelect(sessionId)
          },
        }, h(CheckSquareIcon, { size: 14 }), h('span', null, state.multiSelect ? dict.menuExitMultiSelect : dict.menuMultiSelect))
      }

      function SidebarMultiSelectBar({ wide }) {
        const state = useSyncExternalStore(store.subscribe, store.get)
        if (!state.multiSelect) return null
        const dict = DICT[getLocaleLang(ctx)]
        if (wide === false) return h('button', { className: 'dsc-btn', title: dict.menuExitMultiSelect, onClick: exitMultiSelect }, '×')
        const selected = new Set(state.selectedIds)
        const choose = invert => {
          const next = new Set(selected)
          for (const id of sidebarRows().map(rowId)) {
            if (invert && selected.has(id)) next.delete(id)
            else if (!protectedItem(state.sidebarItems?.get(id), state.settings)) next.add(id)
          }
          store.set({ selectedIds: [...next] })
        }
        const bytes = state.selectedIds.reduce((n, id) => n + cleanupBytes(state.sidebarItems?.get(id), state.settings), 0)
        return h('div', { className: 'dsc-footer-bar', 'data-dsc-batch-bar': '' },
          h('span', { className: 'dsc-footer-count' }, dict.multiSelected(selected.size), state.sidebarItems && ` · ${formatBytes(bytes)}`),
          h('button', { type: 'button', className: 'dsc-btn', onClick: exitMultiSelect }, dict.cancel),
          h('div', { className: 'dsc-footer-actions' },
            h('button', { className: 'dsc-btn', disabled: !state.sidebarItems, onClick: () => choose(false) }, text('全选可见', 'Visible')),
            h('button', { className: 'dsc-btn', disabled: !state.sidebarItems, onClick: () => choose(true) }, text('反选', 'Invert')),
            h('button', { type: 'button', className: 'dsc-btn dsc-danger-btn', disabled: !selected.size,
              onClick: () => requestDelete(state.selectedIds, { forceConfirm: true }) },
              state.settings.deleteMode === 'permanent' ? text('永久删除', 'Delete') : text('移入回收站', 'Trash'))))
      }

      function JobProgress({ job, compact = false }) {
        const queued = job.status === 'queued'
        const seconds = queued && job.undoUntil ? Math.max(0, Math.ceil((job.undoUntil - Date.now()) / 1000)) : 0
        const name = job.label || job.id
        const mode = job.mode === 'permanent' ? text('永久删除', 'Delete permanently') : text('移入回收站', 'Move to trash')
        const phase = seconds ? text(`可撤销 ${seconds} 秒`, `Undo for ${seconds}s`) : queued ? text('等待中', 'Queued') : text('进行中', 'Running')
        const cancel = queued ? text('撤销', 'Undo') : text('取消剩余', 'Cancel remaining')
        return h('div', { className: 'dsc-job' },
          !compact && h('span', { className: 'dsc-job-name', title: name }, name),
          h('div', { className: 'dsc-controls' },
            h('span', null, `${mode} · ${phase} · ${job.completedSteps}/${job.totalSteps}`),
            h('progress', { 'aria-label': `${mode} · ${name}`, max: job.totalSteps || 1, value: job.completedSteps || 0 }),
            h('button', { className: 'dsc-btn', type: 'button', 'aria-label': `${cancel} · ${name}`, onClick: () => cancelJob(job.id) }, cancel)))
      }

      function CleanupProgress() {
        const state = useSyncExternalStore(store.subscribe, store.get)
        useEffect(() => {
          let alive = true
          // Reconnect on reload, including during the 10-second undo window.
          apiFetch('/jobs').then(({ jobs }) => { if (alive && jobs) syncHistory(jobs) }).catch(() => {})
          apiFetch('/recovery').then(({ items }) => {
            if (alive && items?.length) showToast(text('有未完成的回收，请在「设置 → 会话清理」检查恢复项', 'Check Settings → Session Cleanup for incomplete transfers.'))
          }).catch(() => {})
          return () => { alive = false }
        }, [])
        const active = state.jobs.filter(activeJob)
        if (state.modal || !active.length) return null
        return h('div', { className: 'dsc-toast dsc-progress' }, active.map(job => h(JobProgress, { key: job.id, job })))
      }

      function ConfirmOverlay() {
        const state = useSyncExternalStore(store.subscribe, store.get)
        const dict = DICT[getLocaleLang(ctx)]
        const { modal, toast } = state

        useEffect(() => {
          reportStatus({ overlayMounted: true })
          return () => {
            reportStatus({ overlayMounted: false })
          }
        }, [])

        const { plan } = modal || {}
        const permanent = modal?.mode === 'permanent'
        const workspace = modal?.kind === 'workspaceAge'
        const count = plan?.totalSessions || 0
        const change = (patch, debounce) => updatePreview({ ...modal, ...patch }, debounce)
        const check = (key, label) => h('label', { className: 'dsc-modal-check' },
          h('input', { type: 'checkbox', checked: modal[key], onChange: ev => change({ [key]: ev.target.checked }) }), label)
        const title = permanent ? dict.modalTitlePermanent : dict.modalTitleRecycle
        const exclusions = plan ? [
          [plan.skippedPinnedCount, text('置顶', 'pinned')], [plan.skippedArchivedCount, dict.badgeArchived],
          [plan.skippedRunningCount, dict.badgeRunning], [plan.skippedRecentCount, text('最近保留', 'recent')],
          [plan.skippedScheduledCount, text('定时任务', 'scheduled')], [plan.skippedMissingCount, text('日志不可用', 'unavailable')],
        ].filter(([n]) => n).map(([n, key]) => `${key} ${n}`).join(' · ') : ''
        const modalNode = modal && h('div', { className: 'dsc-backdrop', role: 'presentation',
          onClick: ev => { if (ev.target === ev.currentTarget) closePreview() } },
          h('div', { className: 'dsc-modal', role: 'dialog', 'aria-modal': true, 'aria-label': title,
            onKeyDown: ev => {
              if (ev.key === 'Escape') { ev.stopPropagation(); closePreview(); return }
              if (ev.key !== 'Tab') return
              const nodes = ev.currentTarget.querySelectorAll('button:enabled,input:enabled,summary,select')
              const last = nodes[nodes.length - 1]
              if (ev.shiftKey && ev.target === nodes[0]) { ev.preventDefault(); last.focus() }
              if (!ev.shiftKey && ev.target === last) { ev.preventDefault(); nodes[0].focus() }
            } },
            h('div', { className: 'dsc-modal-header' },
              h('h3', { className: 'dsc-modal-title' }, title, count ? ` · ${count}` : ''),
              h('button', { type: 'button', className: 'dsc-modal-close', 'aria-label': dict.close, onClick: closePreview }, '×')),
            h('p', { className: permanent ? 'dsc-modal-warn' : 'dsc-modal-desc' }, permanent ? dict.modalDescPermanent : dict.prefRecycleDescOn),
            workspace && h('div', { className: 'dsc-age-controls' },
              h('strong', null, modal.displayTitle || dict.workspaceUngrouped),
              h('div', { className: 'dsc-pills' }, WORKSPACE_AGE_PRESETS.map(d => h('button', {
                key: d, type: 'button', className: `dsc-pill ${modal.customDaysInput === String(d) ? 'dsc-pill-active' : ''}`,
                onClick: () => change({ customDaysInput: String(d) }) }, dict.menuOlderThan(d)))),
              h('label', { className: 'dsc-custom-days' }, dict.modalCustomDaysLabel,
                h('input', { type: 'number', min: 0, max: 3650, step: 1, className: 'dsc-days-input',
                  value: modal.customDaysInput, onChange: ev => change({ customDaysInput: ev.target.value }, true) }), dict.modalCustomDaysUnit),
              check('skipPinned', dict.modalSkipPinned), check('includeArchived', text('包含已归档会话', 'Include archived sessions')),
              h('label', { className: 'dsc-custom-days' }, text('保留最近会话', 'Keep most recent'),
                h('select', { className: 'dsc-select', value: modal.keepRecent, onChange: ev => change({ keepRecent: Number(ev.target.value) }) },
                  [...new Set([0, 1, 3, 5, 10, modal.keepRecent])].map(n => h('option', { key: n, value: n }, n))))),
            check('includeSubagents', dict.modalIncludeSubagents),
            modal.loading && h('div', { className: 'dsc-modal-muted', role: 'status' }, dict.modalScanning),
            modal.error && h('div', { className: 'dsc-modal-warn', role: 'alert' }, modal.error),
            plan && h('div', { className: 'dsc-modal-box' },
              h('div', { className: 'dsc-modal-target-title' }, count ?
                `${text('会话', 'Sessions')} ${plan.targets.length} · ${text('子代理', 'Subagents')} ${plan.subagents.length} · ${text('合计', 'Total')} ${formatBytes(plan.totalBytes)}` : dict.emptyList),
              exclusions && h('div', { className: 'dsc-modal-muted' }, `${text('已跳过', 'Excluded')}: ${exclusions}`),
              count > 0 && h('details', { open: count <= 5 }, h('summary', null, text('查看完整清单', 'Review all sessions')),
                h('ul', { className: 'dsc-modal-list' }, [...plan.targets, ...plan.subagents].map((it, i) =>
                  h('li', { key: it.sessionId, title: it.sessionId }, [i >= plan.targets.length ? '↳' : '',
                    it.title || modal.fallbackTitles?.[it.sessionId] || it.sessionId, it.workspaceTitle,
                    it.pinned && text('置顶', 'Pinned'), it.archived && dict.badgeArchived, formatBytes(it.sizeBytes)].filter(Boolean).join(' · ')))))),
            plan?.hasRunning && h('div', { className: 'dsc-modal-warn' }, dict.modalRunningWarn(plan.runningIds.length)),
            permanent && count > 0 && h('label', { className: 'dsc-custom-days' }, text(`输入 ${count} 确认永久删除`, `Enter ${count} to delete permanently`),
              h('input', { className: 'dsc-days-input', inputMode: 'numeric', value: modal.confirmCount,
                onChange: ev => { if (store.get().modal === modal) store.set({ modal: { ...modal, confirmCount: ev.target.value } }) } })),
            h('div', { className: 'dsc-modal-footer' },
              !modal.loading && h('button', { type: 'button', className: 'dsc-btn dsc-btn-lg', onClick: () => change({ scanId: null }) }, text('重新扫描', 'Rescan')),
              h('button', { type: 'button', className: 'dsc-btn dsc-btn-lg', autoFocus: true, onClick: closePreview }, dict.cancel),
              h('button', { type: 'button', className: `dsc-btn dsc-btn-lg dsc-danger-btn ${permanent ? 'dsc-permanent' : ''}`,
                disabled: !canConfirm(modal), onClick: () => submit(modal) },
                plan?.hasRunning ? dict.modalStopAndDelete : permanent ? dict.modalConfirmPermanent : dict.modalConfirmRecycle, count ? ` · ${count}` : ''))))

        const toastNode = toast
          ? h('div', {
            key: toast.id,
            role: 'status',
            className: `dsc-toast ${toast.tone === 'success' ? 'dsc-toast-success' : ''}`,
            onClick: () => store.set({ toast: null }),
          }, toast.text)
          : null

        const overlayTree = h(Fragment, null, modalNode, toastNode)
        if (
          (modalNode || toastNode) &&
          ReactDOM &&
          typeof ReactDOM.createPortal === 'function' &&
          typeof document !== 'undefined' &&
          document.body
        ) {
          return ReactDOM.createPortal(overlayTree, document.body)
        }
        return overlayTree
      }

      function SettingsCleanupPanel() {
        const globalState = useSyncExternalStore(store.subscribe, store.get)
        const dict = DICT[getLocaleLang(ctx)]
        const settings = globalState.settings || DEFAULT_SETTINGS
        const { inventoryVersion } = globalState

        const [loading, setLoading] = useState(true)
        const [error, setError] = useState(null)
        const [items, setItems] = useState([])
        const [storage, setStorage] = useState(null)

        const [filter, setFilter] = useState('all')
        const [workspaceKey, setWorkspaceKey] = useState('all')
        const [search, setSearch] = useState('')
        const [sortBy, setSortBy] = useState('size')
        const [picked, setPicked] = useState(() => new Set())

        const [generation, setGeneration] = useState(0)
        const [pending, setPending] = useState(0)
        const [recovery, setRecovery] = useState([])
        const [restoring, setRestoring] = useState(null)
        const [largeMB, setLargeMB] = useState(10)
        const [page, setPage] = useState(0)
        const anchor = React.useRef(null)
        const fetchInventory = () => setGeneration(v => v + 1)
        useEffect(() => {
          let alive = true, timer, previousPending = Infinity
          const load = async (background = false) => {
            try {
              const data = await apiFetch('/inventory')
              if (!alive) return
              setItems(data.items)
              setStorage(data.storage)
              setPending(data.emptyPendingCount || 0)
              if (!background) setPicked(new Set())
              if (data.emptyPendingCount > 0 && data.emptyPendingCount < previousPending) {
                previousPending = data.emptyPendingCount
                timer = setTimeout(() => load(true), 800)
              }
            } catch (err) {
              if (alive) setError(err.message)
            } finally { if (alive) setLoading(false) }
          }
          setLoading(true)
          setError(null)
          load()
          apiFetch('/recovery').then(data => { if (alive) setRecovery(data.items || []) })
            .catch(err => { if (alive) setError(err.message) })
          return () => { alive = false; clearTimeout(timer) }
        }, [generation, inventoryVersion])

        useEffect(() => {
          let alive = true
          apiFetch('/jobs').then(({ jobs }) => {
            if (!alive || !jobs) return
            syncHistory(jobs)
          }).catch(err => { if (alive) setError(err.message) })
          return () => { alive = false }
        }, [generation])
        const restore = async id => {
          setRestoring(id)
          try {
            const result = await post('/recovery/restore', { id })
            showToast(result.warning || text('会话已恢复', 'Session restored'))
            refreshHostSidebar([])
            fetchInventory()
          } catch (err) { setError(err.message) }
          finally { setRestoring(null) }
        }
        const breakdown = useMemo(() => {
          const parts = [0, 0, 0]
          for (const item of items) {
            parts[item.isSubagent ? 1 : 0] += item.dirBytes || 0
            parts[2] += item.cacheBytes || 0
          }
          return [text('主会话', 'Sessions'), text('子代理', 'Subagents'), text('缓存', 'Cache')].map((label, i) => ({
            label, bytes: parts[i], color: ['var(--dsw-alias-brand-primary)', 'var(--dsw-alias-state-success-primary)', 'var(--dsw-alias-label-secondary)'][i],
          }))
        }, [items, dict])
        const summaries = useMemo(() => {
          const groups = { stale: [0, 0], empty: [0, 0], large: [0, 0], archived: [0, 0] }
          const cutoff = Date.now() - settings.staleDays * 86400000
          for (const it of items) {
            if (it.isSubagent) continue
            const bytes = cleanupBytes(it, settings)
            const add = key => { groups[key][0]++; groups[key][1] += bytes }
            if (it.lastActiveMs > 0 && it.lastActiveMs < cutoff) add('stale')
            if (it.isEmpty) add('empty')
            if (it.archived) add('archived')
            if (bytes >= largeMB * 1048576) add('large')
          }
          return groups
        }, [items, largeMB, settings.staleDays, settings.deleteSubagents])

        const visibleItems = useMemo(() => {
          const staleCutoff = Date.now() - (settings.staleDays || 30) * 24 * 60 * 60 * 1000
          const needle = search.trim().toLowerCase()
          const list = items.filter((item) => {
            if (!item || item.isSubagent) return false
            if (workspaceKey !== 'all') {
              const key = item.workspaceKey || item.workspacePath || '__ungrouped__'
              if (key !== workspaceKey) return false
            }
            if (filter === 'stale') {
              if (!(item.lastActiveMs > 0 && item.lastActiveMs < staleCutoff)) return false
            } else if (filter === 'empty') {
              if (!item.isEmpty) return false
            } else if (filter === 'archived') {
              if (!item.archived) return false
            } else if (filter === 'large') {
              if (cleanupBytes(item, settings) < largeMB * 1048576) return false
            }
            if (needle) {
              const hay = `${item.title || ''} ${item.sessionId} ${item.workspaceTitle || ''} ${item.workspacePath || ''}`.toLowerCase()
              if (!hay.includes(needle)) return false
            }
            return true
          })

          list.sort((a, b) => {
            if (sortBy === 'oldest') return (a.lastActiveMs - b.lastActiveMs) || a.sessionId.localeCompare(b.sessionId)
            if (sortBy === 'newest') return (b.lastActiveMs - a.lastActiveMs) || a.sessionId.localeCompare(b.sessionId)
            if (sortBy === 'title') return String(a.title || a.sessionId).localeCompare(String(b.title || b.sessionId))
            const sa = cleanupBytes(a, settings)
            const sb = cleanupBytes(b, settings)
            return (sb - sa) || (b.lastActiveMs - a.lastActiveMs)
          })
          return list
        }, [items, filter, workspaceKey, search, sortBy, settings.staleDays, settings.deleteSubagents, largeMB])

        const pickedList = useMemo(() => {
          const byId = new Map(items.map((it) => [it.sessionId, it]))
          const ids = []
          let bytes = 0
          for (const id of picked) {
            const it = byId.get(id)
            if (!it) continue
            ids.push(id)
            bytes += cleanupBytes(it, settings)
          }
          return { ids, bytes }
        }, [picked, items, settings.deleteSubagents])

        const visibleIds = new Set(visibleItems.map(it => it.sessionId))
        const hidden = pickedList.ids.filter(id => !visibleIds.has(id)).length
        const eligible = visibleItems.filter(it => !protectedItem(it, settings))
        const allVisiblePicked = eligible.length > 0 && eligible.every(it => picked.has(it.sessionId))
        const toggleAllVisible = () => setPicked(prev => {
          const next = new Set(prev)
          for (const it of eligible) {
            if (allVisiblePicked) next.delete(it.sessionId)
            else next.add(it.sessionId)
          }
          return next
        })
        const toggleRow = (id, range) => {
          const a = range ? visibleItems.findIndex(it => it.sessionId === anchor.current) : -1
          const b = visibleItems.findIndex(it => it.sessionId === id)
          anchor.current = id
          setPicked(prev => {
            const next = new Set(prev)
            const remove = next.has(id)
            if (a >= 0 && b >= 0) {
              for (const it of visibleItems.slice(Math.min(a, b), Math.max(a, b) + 1)) {
                if (remove) next.delete(it.sessionId)
                else if (!protectedItem(it, settings)) next.add(it.sessionId)
              }
            } else if (remove) next.delete(id)
            else next.add(id)
            return next
          })
        }
        const pageSize = 60
        const pageCount = Math.ceil(visibleItems.length / pageSize)
        const currentPage = Math.max(0, Math.min(pageCount - 1, page))
        useEffect(() => { setPage(0); anchor.current = null }, [filter, workspaceKey, search, largeMB, sortBy])

        const filterPills = [
          { id: 'all', label: dict.filterAll },
          { id: 'stale', label: dict.filterStale(settings.staleDays) },
          { id: 'empty', label: dict.filterEmpty },
          { id: 'large', label: `≥ ${largeMB} MB` },
          { id: 'archived', label: dict.filterArchived },
        ]

        const workspaces = storage?.workspaces || []

        return h('div', { className: 'dsc-settings', tabIndex: -1,
          onKeyDown: ev => {
            if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'a' && !ev.target.closest('input,textarea,select,[contenteditable]')) {
              ev.preventDefault()
              if (!allVisiblePicked) toggleAllVisible()
            }
          } },
          h('div', { className: 'dsc-header' },
            h('div', null,
              h('h2', { className: 'dsc-heading' }, dict.title),
              h('p', { className: 'dsc-intro' }, dict.intro),
            ),
            h('button', {
              type: 'button',
              className: 'dsc-btn',
              disabled: loading,
              onClick: fetchInventory,
            }, dict.refresh),
          ),

          recovery.length > 0 && h('div', { className: 'dsc-modal-warn' },
            h('strong', null, text('有未完成的回收操作', 'Incomplete transfers')),
            recovery.map(it => h('div', { className: 'dsc-report', key: it.id },
              h('div', null, it.title || it.sessionId), h('div', null, it.error),
              h('div', null, it.stagedPath),
              h('button', { className: 'dsc-btn', disabled: Boolean(restoring), onClick: () => restore(it.id) }, text('恢复到原位置', 'Restore original'))))),
          storage && h(Fragment, null,
            h('section', { 'aria-label': dict.cardTotalSpace },
              h('strong', { className: 'dsc-card-value' }, formatBytes(storage.totalBytes)),
              h('span', { className: 'dsc-modal-muted' }, ` · ${dict.cardSessionsSub(storage.topLevelCount, storage.subagentCount)}`),
              h('div', { className: 'dsc-stack', 'aria-hidden': true }, breakdown.map(it => h('div', { key: it.label,
                style: { width: `${100 * it.bytes / (storage.totalBytes || 1)}%`, background: it.color } }))),
              h('div', { className: 'dsc-legend' }, breakdown.map(it => h('span', { key: it.label },
                h('i', { style: { background: it.color } }), `${it.label} ${formatBytes(it.bytes)}`))),
              pending > 0 && h('p', { className: 'dsc-intro' }, text(`还有 ${pending} 条待检查是否空白`, `Checking ${pending} more small sessions`))),
            h('div', { className: 'dsc-cards' }, filterPills.slice(1).map(({ id, label }) =>
              h('button', { key: id, type: 'button', className: 'dsc-card', onClick: () => {
                setFilter(id); setWorkspaceKey('all'); setSearch(''); setSortBy(id === 'stale' ? 'oldest' : 'size')
              } }, h('div', { className: 'dsc-card-label' }, label),
              h('div', { className: 'dsc-card-value' }, String(summaries[id][0])),
              h('div', { className: 'dsc-card-sub' }, formatBytes(summaries[id][1])))))),
          globalState.jobs.length > 0 && h('details', { className: 'dsc-prefs' },
            h('summary', { className: 'dsc-prefs-title' }, text('最近清理记录', 'Recent cleanup jobs'), ` · ${globalState.jobs.length}`),
            globalState.jobs.map(job => h('div', { key: job.id, className: 'dsc-report' },
              h('div', { className: 'dsc-modal-muted' }, [job.label, new Date(job.createdAt).toLocaleString()].filter(Boolean).join(' · ')),
              activeJob(job) ? h(JobProgress, { job, compact: true }) : h('div', null, job.status === 'cancelled' ? text('已取消 · ', 'Cancelled · ') : '', jobSummary(job)),
              job.error && h('div', { className: 'dsc-modal-warn' }, job.error),
              (job.failed.length > 0 || job.skipped?.length > 0) && h('details', null,
                h('summary', null, text('查看原因', 'Reasons')),
                [...job.failed, ...(job.skipped || [])].map(it => h('div', { key: it.sessionId }, `${it.sessionId} · ${it.message}`))),
              !activeJob(job) && job.failed.length > 0 && h('button', { type: 'button', className: 'dsc-btn',
                onClick: () => requestDelete(job.failed.map(it => it.sessionId), { mode: job.mode, includeSubagents: false, forceConfirm: true }) },
              text('重新预览失败项', 'Preview failed items again'))))),

          h('div', { className: 'dsc-toolbar' },
            h('div', { className: 'dsc-pills' },
              filterPills.map((p) => h('button', {
                key: p.id,
                type: 'button',
                className: `dsc-pill ${filter === p.id ? 'dsc-pill-active' : ''}`,
                onClick: () => setFilter(p.id),
              }, p.label)),
            ),
            h('div', { className: 'dsc-controls' },
              h('select', { className: 'dsc-select', 'aria-label': text('大体积阈值', 'Large session threshold'),
                value: largeMB, onChange: ev => { setLargeMB(Number(ev.target.value)); setFilter('large') } },
                [1, 10, 50, 100, 500].map(n => h('option', { key: n, value: n }, `≥ ${n} MB`))),
              h('input', {
                type: 'search',
                className: 'dsc-input',
                placeholder: dict.searchPlaceholder,
                value: search,
                onChange: (ev) => setSearch(ev.target.value),
              }),
              h('select', {
                className: 'dsc-select',
                value: workspaceKey,
                onChange: (ev) => setWorkspaceKey(ev.target.value),
              },
                h('option', { value: 'all' }, dict.workspaceAll),
                workspaces.map((ws) => h('option', { key: ws.key, value: ws.key },
                  `${ws.title || (ws.key === '__ungrouped__' ? dict.workspaceUngrouped : ws.path)} (${formatBytes(ws.bytes)})`,
                )),
              ),
              h('select', {
                className: 'dsc-select',
                value: sortBy,
                onChange: (ev) => setSortBy(ev.target.value),
              },
                h('option', { value: 'size' }, dict.sortSize),
                h('option', { value: 'oldest' }, dict.sortOldest),
                h('option', { value: 'newest' }, dict.sortNewest),
                h('option', { value: 'title' }, dict.sortTitle),
              ),
            ),
          ),

          h('div', { className: 'dsc-modal-muted' }, text(`全选跳过置顶、运行中、已归档、定时任务及各工作区最近 ${settings.keepRecent ?? 3} 条会话。`, `Select all skips pinned, busy, archived, scheduled and the latest ${settings.keepRecent ?? 3} per workspace.`)),
          hidden > 0 && h('div', { className: 'dsc-modal-warn' },
            text(`已选 ${pickedList.ids.length} 条，${hidden} 条不在当前结果中。`, `${hidden} of ${pickedList.ids.length} selected sessions are outside this filter. `),
            h('button', { className: 'dsc-btn', onClick: () => setPicked(new Set(pickedList.ids.filter(id => visibleIds.has(id)))) }, text('仅保留当前结果', 'Keep matching only'))),
          h('div', { className: 'dsc-bulk-bar' },
            h('label', { className: 'dsc-modal-check' },
              h('input', {
                type: 'checkbox',
                checked: allVisiblePicked,
                disabled: eligible.length === 0 || loading,
                onChange: toggleAllVisible,
              }),
              h('span', null, dict.selectAllVisible(eligible.length, pageCount > 1)),
            ),
            h('div', { className: 'dsc-footer-actions' },
              pickedList.ids.length > 0
                ? h('button', {
                  type: 'button',
                  className: 'dsc-btn',
                  onClick: () => setPicked(new Set()),
                }, dict.clearSelection)
                : null,
              h('button', {
                type: 'button',
                className: 'dsc-btn dsc-danger-btn',
                disabled: loading || pickedList.ids.length === 0 || hidden > 0,
                onClick: () => requestDelete(pickedList.ids, { forceConfirm: true }),
              }, pickedList.ids.length > 0
                ? dict.deleteSelected(pickedList.ids.length, formatBytes(pickedList.bytes), settings.deleteMode === 'permanent')
                : dict.delete),
            ),
          ),

          error ? h('div', { className: 'dsc-modal-warn' }, error) : null,

          pageCount > 1 && h('div', { className: 'dsc-controls' },
            h('button', { className: 'dsc-btn', disabled: currentPage === 0, onClick: () => setPage(currentPage - 1) }, text('上一页', 'Previous')),
            `${currentPage + 1} / ${pageCount}`,
            h('button', { className: 'dsc-btn', disabled: currentPage + 1 >= pageCount, onClick: () => setPage(currentPage + 1) }, text('下一页', 'Next'))),
          h('div', { key: currentPage, className: 'dsc-list' },
            loading
              ? h('div', { className: 'dsc-empty' }, dict.loading)
              : visibleItems.length === 0
                ? h('div', { className: 'dsc-empty' }, dict.emptyList)
                : visibleItems.slice(currentPage * pageSize, (currentPage + 1) * pageSize).map((item) => {
                  const displayBytes = cleanupBytes(item, settings)
                  return h('div', { key: item.sessionId, className: 'dsc-row' },
                    h('input', {
                      type: 'checkbox',
                      checked: picked.has(item.sessionId),
                      'aria-label': item.title || item.sessionId,
                      disabled: item.hasSchedule || !item.canDeleteOnDisk,
                      onChange: ev => toggleRow(item.sessionId, ev.nativeEvent?.shiftKey),
                    }),
                    h('div', { className: 'dsc-row-main' },
                      h('div', { className: 'dsc-row-title-line' },
                        h('span', { className: 'dsc-row-title', title: item.sessionId },
                          item.title || dict.untitled,
                        ),
                        item.pinned && h('span', { className: 'dsc-badge' }, text('置顶', 'Pinned')),
                        item.hasSchedule && h('span', { className: 'dsc-badge' }, text('定时', 'Scheduled')),
                        item.isRunning ? h('span', { className: 'dsc-badge dsc-badge-warn' }, dict.badgeRunning) : null,
                        item.isEmpty ? h('span', { className: 'dsc-badge' }, dict.badgeEmpty) : null,
                        item.archived ? h('span', { className: 'dsc-badge' }, dict.badgeArchived) : null,
                        item.subagentCount > 0 ? h('span', { className: 'dsc-badge' }, dict.badgeSubagents(item.subagentCount)) : null,
                      ),
                      h('div', { className: 'dsc-row-meta' },
                        h('span', null, item.workspaceTitle || dict.workspaceUngrouped),
                        h('span', null, '·'),
                        h('span', null, formatRelativeTime(item.lastActiveMs, dict)),

                      ),
                    ),
                    h('span', { className: 'dsc-row-size' }, formatBytes(displayBytes)),
                    h('button', {
                      type: 'button',
                      className: 'dsc-btn', disabled: item.hasSchedule || !item.canDeleteOnDisk,
                      onClick: (ev) => requestDelete([item.sessionId], {
                        forceConfirm: ev.shiftKey,
                        fallbackTitles: item.title ? { [item.sessionId]: item.title } : {},
                      }),
                    }, dict.delete),
                  )
                }),
          ),

          h('details', { className: 'dsc-prefs' },
            h('summary', { className: 'dsc-prefs-title' }, dict.prefsHeading),
            h('label', { className: 'dsc-pref-row' }, text('每个工作区保留最近会话', 'Keep most recent per workspace'),
              h('select', { className: 'dsc-select', value: settings.keepRecent ?? 3, onChange: ev => saveSettings({ keepRecent: Number(ev.target.value) }) },
                [...new Set([0, 1, 3, 5, 10, settings.keepRecent ?? 3])].map(n => h('option', { key: n, value: n }, n)))),

            h('div', { className: 'dsc-pref-row' },
              h('div', null,
                h('div', { className: 'dsc-pref-label' }, dict.prefRecycleTitle),
                h('div', { className: 'dsc-pref-desc' },
                  settings.deleteMode === 'recycle' ? dict.prefRecycleDescOn : dict.prefRecycleDescOff,
                ),
              ),
              h(NativeSwitch, {
                checked: settings.deleteMode === 'recycle',
                label: dict.prefRecycleTitle,
                onChange: (checked) => saveSettings({ deleteMode: checked ? 'recycle' : 'permanent' }),
              }),
            ),

            h('div', { className: 'dsc-pref-row' },
              h('div', null,
                h('div', { className: 'dsc-pref-label' }, dict.prefConfirmTitle),
                h('div', { className: 'dsc-pref-desc' }, dict.prefConfirmDesc),
              ),
              h(NativeSwitch, {
                checked: settings.confirmBeforeDelete,
                label: dict.prefConfirmTitle,
                onChange: (checked) => saveSettings({ confirmBeforeDelete: checked }),
              }),
            ),

            h('div', { className: 'dsc-pref-row' },
              h('div', null,
                h('div', { className: 'dsc-pref-label' }, dict.prefSubagentsTitle),
                h('div', { className: 'dsc-pref-desc' }, dict.prefSubagentsDesc),
              ),
              h(NativeSwitch, {
                checked: settings.deleteSubagents,
                label: dict.prefSubagentsTitle,
                onChange: (checked) => saveSettings({ deleteSubagents: checked }),
              }),
            ),

            h('div', { className: 'dsc-pref-row' },
              h('div', null,
                h('div', { className: 'dsc-pref-label' }, dict.prefStaleTitle),
                h('div', { className: 'dsc-pref-desc' }, dict.prefStaleDesc),
              ),
              h('div', { className: 'dsc-pills' },
                [7, 14, 30, 90].map((d) => h('button', {
                  key: d,
                  type: 'button',
                  className: `dsc-pill ${settings.staleDays === d ? 'dsc-pill-active' : ''}`,
                  onClick: () => saveSettings({ staleDays: d }),
                }, dict.daysUnit(d))),
              ),
            ),
          ),
        )
      }

      // ---- Menu Registration (0.2.2+ contextMenus primary, 0.2.1 slot fallback) ----

      let contextMenusActivated = false
      let legacyDispose = null

      const tryRegisterContextMenus = () => {
        if (contextMenusActivated) return true
        const cm = safeGet(ctx, 'contextMenus')
        if (!cm || typeof cm.register !== 'function') return false

        try {
          // Official 0.2.2+ session order: Pin(100), Rename(200), Fork(300), CopyID(450), OpenInApp(500), Archive(600, afterContent)
          ctx.effect(() => cm.register({
            id: 'dsh-session-sweep.multi-select',
            target: 'session',
            order: 780,
            resolve: ({ sessionId }) => {
              const dict = DICT[getLocaleLang(ctx)]
              const active = store.get().multiSelect
              return [{
                id: 'multi-select',
                label: active ? dict.menuExitMultiSelect : dict.menuMultiSelect,
                icon: { key: ICON_KEY_SELECT },
                afterContent: true,
                run: () => {
                  try {
                    const id = String(sessionId || '')
                    reportStatus({ lastEvent: `menu:multi-select:${id}`, lastError: null })
                    if (store.get().multiSelect) exitMultiSelect()
                    else enterMultiSelect(id)
                  } catch (error) {
                    reportStatus({ lastError: String(error?.message || error) })
                    try { console.warn('[dsh-session-sweep] multi-select failed:', error) } catch { /* ignore */ }
                  }
                },
              }]
            },
          }), `${PLUGIN_ID}: context menu multi-select`)

          ctx.effect(() => cm.register({
            id: 'dsh-session-sweep.delete',
            target: 'session',
            order: 800,
            resolve: ({ sessionId, displayTitle }) => {
              const dict = DICT[getLocaleLang(ctx)]
              return [{
                id: 'delete',
                label: dict.menuDelete,
                icon: { key: ICON_KEY_TRASH },
                afterContent: true,
                danger: true,
                run: () => {
                  try {
                    const id = String(sessionId || '')
                    reportStatus({ lastEvent: `menu:delete:${id}`, lastError: null })
                    void requestDelete([id], {
                      forceConfirm: shiftHeld,
                      fallbackTitles: displayTitle ? { [id]: displayTitle } : {},
                    })
                  } catch (error) {
                    reportStatus({ lastError: String(error?.message || error) })
                    try { console.warn('[dsh-session-sweep] delete trigger failed:', error) } catch { /* ignore */ }
                  }
                },
              }]
            },
          }), `${PLUGIN_ID}: context menu delete`)

          // Official 0.2.2+ workspace order: Rename(100), OpenInApp(200), Delete(300)
          ctx.effect(() => cm.register({
            id: 'dsh-session-sweep.workspace-clean',
            target: 'workspace',
            order: 280,
            resolve: ({ workspaceId, path, displayTitle } = {}) => {
              const dict = DICT[getLocaleLang(ctx)]
              const labelTitle = displayTitle || (path ? String(path).split(/[\\/]/).filter(Boolean).pop() : '') || String(workspaceId || '')
              return [{
                id: 'workspace-clean-by-age',
                label: dict.menuWorkspaceClean,
                icon: { key: ICON_KEY_TRASH },
                danger: true,
                separatorBefore: true,
                children: [
                  ...WORKSPACE_AGE_PRESETS.map((days) => ({
                    id: `days:${days}`,
                    label: dict.menuOlderThan(days),
                    icon: { key: ICON_KEY_CLOCK },
                    run: () => {
                      try {
                        reportStatus({ lastEvent: `menu:workspace-clean:${workspaceId || path}:${days}d`, lastError: null })
                        void requestWorkspaceClean({
                          ungrouped: false,
                          workspaceId: workspaceId ? String(workspaceId) : null,
                          workspacePath: path ? String(path) : null,
                          displayTitle: labelTitle,
                          olderThanDays: days,
                          custom: false,
                          forceConfirm: shiftHeld,
                        })
                      } catch (error) {
                        reportStatus({ lastError: String(error?.message || error) })
                      }
                    },
                  })),
                  {
                    id: 'days:custom',
                    label: dict.menuCustomAge,
                    icon: { key: ICON_KEY_CLOCK },
                    separatorBefore: true,
                    run: () => {
                      try {
                        reportStatus({ lastEvent: `menu:workspace-clean:${workspaceId || path}:custom`, lastError: null })
                        void requestWorkspaceClean({
                          ungrouped: false,
                          workspaceId: workspaceId ? String(workspaceId) : null,
                          workspacePath: path ? String(path) : null,
                          displayTitle: labelTitle,
                          olderThanDays: 3,
                          custom: true,
                          forceConfirm: true,
                        })
                      } catch (error) {
                        reportStatus({ lastError: String(error?.message || error) })
                      }
                    },
                  },
                ],
              }]
            },
          }), `${PLUGIN_ID}: context menu workspace clean`)

          // Dedicated right-click menu for the "未分组" (ungrouped) workspace header row.
          ctx.effect(() => cm.register({
            id: 'dsh-session-sweep.ungrouped-clean',
            target: UNGROUPED_TARGET_KIND,
            order: 100,
            resolve: ({ displayTitle } = {}) => {
              const dict = DICT[getLocaleLang(ctx)]
              const labelTitle = displayTitle || dict.workspaceUngrouped
              return [
                ...WORKSPACE_AGE_PRESETS.map((days) => ({
                  id: `ungrouped-days:${days}`,
                  label: dict.menuUngroupedOlderThan(days),
                  icon: { key: ICON_KEY_TRASH },
                  danger: true,
                  run: () => {
                    try {
                      reportStatus({ lastEvent: `menu:ungrouped-clean:${days}d`, lastError: null })
                      void requestWorkspaceClean({
                        ungrouped: true,
                        workspaceId: null,
                        workspacePath: null,
                        displayTitle: labelTitle,
                        olderThanDays: days,
                        custom: false,
                        forceConfirm: shiftHeld,
                      })
                    } catch (error) {
                      reportStatus({ lastError: String(error?.message || error) })
                    }
                  },
                })),
                {
                  id: 'ungrouped-days:custom',
                  label: dict.menuUngroupedCustomAge,
                  icon: { key: ICON_KEY_CLOCK },
                  separatorBefore: true,
                  run: () => {
                    try {
                      reportStatus({ lastEvent: 'menu:ungrouped-clean:custom', lastError: null })
                      void requestWorkspaceClean({
                        ungrouped: true,
                        workspaceId: null,
                        workspacePath: null,
                        displayTitle: labelTitle,
                        olderThanDays: 3,
                        custom: true,
                        forceConfirm: true,
                      })
                    } catch (error) {
                      reportStatus({ lastError: String(error?.message || error) })
                    }
                  },
                },
              ]
            },
          }), `${PLUGIN_ID}: context menu ungrouped clean`)

          contextMenusActivated = true

          // Withdraw legacy menu items if they had been mounted before contextMenus appeared.
          if (typeof legacyDispose === 'function') {
            try { legacyDispose() } catch { /* ignore */ }
            legacyDispose = null
          }

          reportStatus({ mounted: true, menuMode: 'contextMenus', hasContextMenus: true, lastError: null })
          return true
        } catch (error) {
          reportStatus({ lastError: `contextMenus.register: ${error?.message || error}` })
          try { console.warn('[dsh-session-sweep] contextMenus.register failed:', error) } catch { /* ignore */ }
          return false
        }
      }

      // Register custom icons for 0.2.2+ contextMenu.icon and settings.section.icon.
      // Keep `register({` strictly adjacent for DSH's slot skeleton validator.
      try {
        slots.inject('contextMenu.icon', function* () {
          yield slots.register({ name: 'contextMenu.icon', key: ICON_KEY_TRASH }, () => h(TrashIcon, { size: 15 }))
          yield slots.register({ name: 'contextMenu.icon', key: ICON_KEY_SELECT }, () => h(CheckSquareIcon, { size: 15 }))
          yield slots.register({ name: 'contextMenu.icon', key: ICON_KEY_CLOCK }, () => h(ClockIcon, { size: 15 }))
        })
      } catch (error) {
        try { console.warn('[dsh-session-sweep] contextMenu.icon slot failed:', error) } catch { /* ignore */ }
      }

      try {
        slots.inject('settings.section.icon', () => slots.register({ name: 'settings.section.icon', id: 'session-sweep' }, (props) => h(TrashIcon, { size: props?.size || 16 })))
      } catch (error) {
        try { console.warn('[dsh-session-sweep] settings.section.icon slot failed:', error) } catch { /* ignore */ }
      }

      if (!tryRegisterContextMenus()) {
        // Fallback for DSH 0.2.1 or late-mounted contextMenus service.
        legacyDispose = slots.inject('sidebar.workspaces.session.menu.item', function* () {
          yield slots.register({ name: 'sidebar.workspaces.session.menu.item', id: 'session-sweep.delete', order: 410 }, LegacyDeleteMenuItem)
          yield slots.register({ name: 'sidebar.workspaces.session.menu.item', id: 'session-sweep.multi-select', order: 415 }, LegacyMultiSelectMenuItem)
        })
        ctx.effect(() => () => {
          if (typeof legacyDispose === 'function') {
            try { legacyDispose() } catch { /* ignore */ }
            legacyDispose = null
          }
        }, `${PLUGIN_ID}: legacy menu`)
        reportStatus({ mounted: true, menuMode: 'legacy-slot', hasContextMenus: false })

        // Watch briefly in case `contextMenus` registers right after our plugin boots.
        let attempts = 0
        const timer = setInterval(() => {
          attempts += 1
          if (tryRegisterContextMenus() || attempts >= 25) {
            clearInterval(timer)
          }
        }, 250)
        ctx.effect(() => () => clearInterval(timer), `${PLUGIN_ID}: contextMenus watch`)
      }

      // Clean up timers on plugin disable/unload.
      ctx.effect(() => () => {
        if (toastTimer) {
          clearTimeout(toastTimer)
          toastTimer = null
        }
        if (customDaysTimer) {
          clearTimeout(customDaysTimer)
          customDaysTimer = null
        }
        previewSeq++
        stopJobPolling()
        trackedJobs.clear()
      }, `${PLUGIN_ID}: timers`)

      // Sidebar footer batch action bar (only visible while multi-select is active).
      try {
        slots.inject('sidebar.footer.action', () => slots.register({ name: 'sidebar.footer.action', id: 'session-sweep.batch-bar', order: 10 }, SidebarMultiSelectBar))
      } catch (error) {
        reportStatus({ lastError: `sidebar.footer.action: ${error?.message || error}` })
        try { console.warn('[dsh-session-sweep] sidebar.footer.action slot failed:', error) } catch { /* ignore */ }
      }

      // Overlay Modal + Toast.
      try {
        slots.inject('shell.overlay', () => slots.register({ name: 'shell.overlay', id: 'session-sweep.overlay' }, ConfirmOverlay))
        slots.inject('shell.overlay', () => slots.register({ name: 'shell.overlay', id: 'session-sweep.progress' }, CleanupProgress))
      } catch (error) {
        reportStatus({ lastError: `shell.overlay: ${error?.message || error}` })
        try { console.warn('[dsh-session-sweep] shell.overlay slot failed:', error) } catch { /* ignore */ }
      }

      // Settings page ("Session Cleanup").
      try {
        slots.inject('settings.section', () => slots.register({ name: 'settings.section', id: 'session-sweep', order: 55, label: () => DICT[getLocaleLang(ctx)].nav }, SettingsCleanupPanel))
      } catch (error) {
        try { console.warn('[dsh-session-sweep] settings.section slot failed:', error) } catch { /* ignore */ }
      }

      // Multi-select sidebar checkboxes, ungrouped workspace right-click, & keyboard handler.
      try {
        ctx.effect(() => installMultiSelectDomController(), `${PLUGIN_ID}: multi-select dom`)
        ctx.effect(() => installUngroupedContextMenuController(), `${PLUGIN_ID}: ungrouped menu dom`)
        ctx.effect(() => trackKeys(), `${PLUGIN_ID}: key tracker`)
      } catch (error) {
        reportStatus({ lastError: `dom-controller: ${error?.message || error}` })
        try { console.warn('[dsh-session-sweep] dom controller failed:', error) } catch { /* ignore */ }
      }

      void loadSettings()
    }

    function safeApply(ctx) {
      try {
        apply(ctx)
      } catch (error) {
        try { console.warn('[dsh-session-sweep] client init failed (host unaffected):', error) } catch { /* ignore */ }
      }
    }

    module.exports = { inject, apply: safeApply }
    return module.exports
  },
})
