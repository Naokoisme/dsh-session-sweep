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
      useCallback,
      useEffect,
      useMemo,
      useState,
      useSyncExternalStore,
    } = React

    const PLUGIN_ID = 'dsh-session-sweep'
    const CLIENT_VERSION = '0.2.4'
    const WORKSPACE_AGE_PRESETS = Object.freeze([3, 7, 14, 30, 90])
    const DEFAULT_SETTINGS = Object.freeze({
      deleteMode: 'recycle',
      confirmBeforeDelete: true,
      deleteSubagents: true,
      staleDays: 30,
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
        intro: '释放一次性或陈年历史会话占用的磁盘空间。所有新旧会话均适用；仅清理 ~/.dsh 下的会话日志与缓存，绝不触碰项目目录与 Git 仓库。',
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
        cardSessionsSub: (top, sub) => sub > 0 ? `${top} 条会话 · 含 ${sub} 个子代理` : `${top} 条会话`,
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
        selectAllVisible: (n) => `全选当前列表 (${n})`,
        clearSelection: '清空选择',
        deleteSelected: (n, size) => `删除选中 (${n} · ${size})`,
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
        prefRecycleDescOn: '删除后移入系统回收站，误删可从桌面回收站还原；清空回收站即释放磁盘空间。',
        prefRecycleDescOff: '关闭后，确认删除将直接从硬盘永久移除，立即释放空间且不可恢复。',
        prefConfirmTitle: '删除前弹出确认框',
        prefConfirmDesc: '建议保持开启。即使关闭，按住 Shift 点击删除仍会强制弹出确认框。',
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
        intro: 'Reclaim disk space from one-off or stale sessions (works for all legacy and new sessions). Only ~/.dsh logs and caches are removed — project directories and Git worktrees are never touched.',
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
        selectAllVisible: (n) => `Select visible (${n})`,
        clearSelection: 'Clear',
        deleteSelected: (n, size) => `Delete selected (${n} · ${size})`,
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
        prefRecycleDescOn: 'Deleted sessions go to the OS Recycle Bin / Trash so accidental deletes can be restored.',
        prefRecycleDescOff: 'When off, confirmed deletes are permanently removed from disk right away.',
        prefConfirmTitle: 'Ask before deleting',
        prefConfirmDesc: 'Recommended. Holding Shift while clicking Delete always forces a confirmation dialog.',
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
        color: var(--dsw-alias-state-error-primary, #e5484d) !important;
      }
      .dsc-danger-btn {
        color: var(--dsw-alias-state-error-primary, #e5484d) !important;
        border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary, #e5484d) 45%, transparent) !important;
      }
      .dsc-danger-btn:hover:not(:disabled) {
        background: color-mix(in srgb, var(--dsw-alias-state-error-primary, #e5484d) 12%, transparent) !important;
      }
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
        color: var(--dsw-alias-label-primary, inherit);
      }
      .dsc-legacy-menu-btn:hover {
        background: var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,0.1));
      }
      .dsc-footer-bar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        padding: 6px 8px;
        margin: 4px 0;
        border-radius: 8px;
        border: 1px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.22));
        background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,0.08)));
        font-size: 12px;
      }
      .dsc-footer-count {
        color: var(--dsw-alias-label-primary, inherit);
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
        border: 1px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.28));
        background: var(--dsw-alias-bg-layer-1, transparent);
        color: var(--dsw-alias-label-primary, inherit);
        border-radius: 7px;
        font-size: 12px;
        line-height: 18px;
        cursor: pointer;
        white-space: nowrap;
      }
      .dsc-btn:hover:not(:disabled) {
        background: var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,0.12));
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
        accent-color: var(--dsw-alias-brand-primary, var(--dsw-alias-state-business-primary, #4d6bfe));
      }
      .dsc-backdrop {
        position: fixed;
        inset: 0;
        z-index: 9999;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 16px;
        background: rgba(0, 0, 0, 0.48);
        backdrop-filter: blur(2px);
      }
      .dsc-modal {
        width: min(460px, 100%);
        max-height: 85vh;
        overflow: auto;
        border-radius: 14px;
        border: 1px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.24));
        background: var(--dsw-alias-bg-layer-1, var(--dsw-alias-bg-elevated, #1e1e20));
        color: var(--dsw-alias-label-primary, inherit);
        box-shadow: 0 16px 48px rgba(0, 0, 0, 0.35);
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
        color: var(--dsw-alias-label-secondary, inherit);
        font-size: 16px;
      }
      .dsc-modal-close:hover {
        background: var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,0.12));
      }
      .dsc-modal-desc {
        margin: 0;
        font-size: 13px;
        line-height: 19px;
        color: var(--dsw-alias-label-secondary, rgba(127,127,127,0.88));
      }
      .dsc-modal-box {
        padding: 10px 12px;
        border-radius: 8px;
        border: 1px solid var(--dsw-alias-border-l1, var(--dsw-alias-border-l2, rgba(127,127,127,0.2)));
        background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,0.06)));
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
        color: var(--dsw-alias-label-secondary, rgba(127,127,127,0.85));
        font-size: 12px;
        line-height: 18px;
      }
      .dsc-modal-warn {
        padding: 8px 10px;
        border-radius: 8px;
        background: color-mix(in srgb, var(--dsw-alias-state-error-primary, #e5484d) 12%, transparent);
        color: var(--dsw-alias-state-error-primary, #e5484d);
        font-size: 12px;
        line-height: 18px;
      }
      .dsc-modal-list {
        max-height: 140px;
        overflow: auto;
        margin: 4px 0 0;
        padding-left: 16px;
        font-size: 12px;
        color: var(--dsw-alias-label-secondary, inherit);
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
        color: var(--dsw-alias-label-secondary, inherit);
      }
      .dsc-days-input {
        width: 78px;
        height: 28px;
        padding: 0 8px;
        border-radius: 7px;
        border: 1px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.28));
        background: var(--dsw-alias-bg-layer-1, transparent);
        color: var(--dsw-alias-label-primary, inherit);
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
        border: 1px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.28));
        background: var(--dsw-alias-bg-layer-1, #222);
        color: var(--dsw-alias-label-primary, #fff);
        box-shadow: 0 8px 28px rgba(0, 0, 0, 0.28);
        font-size: 13px;
        line-height: 19px;
        max-width: min(520px, 90vw);
        pointer-events: auto;
      }
      .dsc-toast-success {
        border-color: color-mix(in srgb, var(--dsw-alias-state-success-primary, #22c55e) 50%, transparent);
      }
      .dsc-switch {
        all: unset;
        position: relative;
        display: inline-block;
        width: 40px;
        height: 22px;
        min-width: 40px;
        border-radius: 11px;
        border: 1px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.32));
        background: var(--dsw-alias-bg-layer-2, rgba(127,127,127,0.22));
        cursor: pointer;
        transition: background-color 0.16s ease, border-color 0.16s ease;
        flex: none;
      }
      .dsc-switch-on {
        background: var(--dsw-alias-brand-primary, var(--dsw-alias-state-business-primary, #4d6bfe)) !important;
        border-color: transparent !important;
      }
      .dsc-switch-knob {
        position: absolute;
        top: 2px;
        left: 2px;
        width: 16px;
        height: 16px;
        border-radius: 50%;
        background: #fff;
        box-shadow: 0 1px 3px rgba(0, 0, 0, 0.3);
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
        color: var(--dsw-alias-label-primary, inherit);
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
        color: var(--dsw-alias-label-secondary, rgba(127,127,127,0.85));
      }
      .dsc-cards {
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        gap: 10px;
      }
      @media (max-width: 640px) {
        .dsc-cards { grid-template-columns: 1fr; }
      }
      .dsc-card {
        padding: 12px 14px;
        border-radius: 10px;
        border: 1px solid var(--dsw-alias-border-l1, var(--dsw-alias-border-l2, rgba(127,127,127,0.2)));
        background: var(--dsw-alias-bg-layer-2, transparent);
        text-align: left;
        cursor: pointer;
        transition: background-color 0.14s ease;
      }
      .dsc-card:hover {
        background: var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,0.1));
      }
      .dsc-card-label {
        font-size: 12px;
        color: var(--dsw-alias-label-secondary, rgba(127,127,127,0.85));
      }
      .dsc-card-value {
        margin-top: 4px;
        font-size: 18px;
        font-weight: 600;
        color: var(--dsw-alias-label-primary, inherit);
      }
      .dsc-card-sub {
        margin-top: 2px;
        font-size: 11px;
        color: var(--dsw-alias-label-tertiary, rgba(127,127,127,0.75));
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
        border: 1px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.22));
        background: transparent;
        color: var(--dsw-alias-label-secondary, inherit);
        border-radius: 999px;
        padding: 4px 10px;
        font-size: 12px;
        cursor: pointer;
      }
      .dsc-pill:hover {
        background: var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,0.08));
      }
      .dsc-pill-active {
        color: var(--dsw-alias-label-primary, inherit);
        border-color: var(--dsw-alias-brand-primary, var(--dsw-alias-state-business-primary, #4d6bfe));
        background: color-mix(in srgb, var(--dsw-alias-brand-primary, var(--dsw-alias-state-business-primary, #4d6bfe)) 14%, transparent);
        font-weight: 500;
      }
      .dsc-controls {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
        align-items: center;
      }
      .dsc-input, .dsc-select {
        height: 32px;
        padding: 0 10px;
        border-radius: 7px;
        border: 1px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.28));
        background: var(--dsw-alias-bg-layer-1, transparent);
        color: var(--dsw-alias-label-primary, inherit);
        font-size: 12px;
        outline: none;
      }
      .dsc-input {
        flex: 1 1 180px;
        min-width: 140px;
      }
      .dsc-select option {
        background: var(--dsw-alias-bg-layer-1, #1e1e20);
        color: var(--dsw-alias-label-primary, #fff);
      }
      .dsc-bulk-bar {
        display: flex;
        justify-content: space-between;
        align-items: center;
        gap: 8px;
        flex-wrap: wrap;
        padding: 8px 10px;
        border-radius: 8px;
        border: 1px solid var(--dsw-alias-border-l1, var(--dsw-alias-border-l2, rgba(127,127,127,0.2)));
        background: var(--dsw-alias-bg-layer-2, rgba(127,127,127,0.05));
        font-size: 12px;
      }
      .dsc-list {
        border: 1px solid var(--dsw-alias-border-l1, var(--dsw-alias-border-l2, rgba(127,127,127,0.2)));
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
        border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(127,127,127,0.14));
        font-size: 13px;
      }
      .dsc-row:last-child { border-bottom: none; }
      .dsc-row:hover {
        background: var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,0.06));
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
        align-items: center;
        gap: 6px;
        min-width: 0;
      }
      .dsc-row-title {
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
        color: var(--dsw-alias-label-tertiary, rgba(127,127,127,0.8));
      }
      .dsc-badge {
        display: inline-block;
        padding: 1px 6px;
        border-radius: 999px;
        font-size: 10px;
        line-height: 15px;
        border: 1px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.24));
        color: var(--dsw-alias-label-secondary, inherit);
        flex: none;
      }
      .dsc-badge-warn {
        border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary, #e5484d) 45%, transparent);
        color: var(--dsw-alias-state-error-primary, #e5484d);
      }
      .dsc-row-size {
        flex: none;
        font-size: 12px;
        font-variant-numeric: tabular-nums;
        color: var(--dsw-alias-label-secondary, inherit);
        min-width: 68px;
        text-align: right;
      }
      .dsc-empty {
        padding: 28px 16px;
        text-align: center;
        font-size: 13px;
        color: var(--dsw-alias-label-tertiary, rgba(127,127,127,0.8));
      }
      .dsc-prefs {
        border-top: 1px solid var(--dsw-alias-border-l1, var(--dsw-alias-border-l2, rgba(127,127,127,0.2)));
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
        border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(127,127,127,0.14));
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
        color: var(--dsw-alias-label-secondary, rgba(127,127,127,0.85));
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
      if (!res.ok) {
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

      const trackedJobs = new Map() // jobId -> { meta, removedIds: Set<string> }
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

      const notifyJobFinished = (job, meta) => {
        const dict = DICT[getLocaleLang(ctx)]
        const okCount = Array.isArray(job.deleted) ? job.deleted.length : 0
        const subCount = Array.isArray(job.deletedSubagents) ? job.deletedSubagents.length : 0
        const failCount = Array.isArray(job.failed) ? job.failed.length : 0
        const skippedRunningCount = Array.isArray(job.skippedRunning) ? job.skippedRunning.length : 0
        const sizeLabel = formatBytes(job.freedBytes || 0)

        if (job.status === 'failed' && okCount === 0 && subCount === 0) {
          const firstMsg = job.error || job.failed?.[0]?.message || 'Unknown error'
          showToast(dict.toastError(firstMsg))
          return
        }
        if (failCount > 0 && (okCount > 0 || subCount > 0)) {
          showToast(dict.toastPartial(okCount, failCount, sizeLabel))
          return
        }
        if (okCount === 0 && subCount === 0) {
          if (meta?.workspaceLabel !== undefined) {
            let msg = dict.toastNoMatches(meta.workspaceLabel, meta.olderThanDays || 0)
            if (skippedRunningCount > 0) msg += dict.toastSkippedRunningSuffix(skippedRunningCount)
            showToast(msg)
          }
          return
        }
        let msg = job.mode === 'permanent'
          ? dict.toastPermanent(okCount, subCount, sizeLabel)
          : dict.toastRecycled(okCount, subCount, sizeLabel)
        if (skippedRunningCount > 0) {
          msg += dict.toastSkippedRunningSuffix(skippedRunningCount)
        }
        showToast(msg, 'success')
      }

      const applyJobUpdate = (job) => {
        if (!job || !job.id) return
        const tracked = trackedJobs.get(job.id)
        if (!tracked) return

        const newlyRemoved = []
        for (const id of [...(job.deleted || []), ...(job.deletedSubagents || [])]) {
          const sid = String(id)
          if (!tracked.removedIds.has(sid)) {
            tracked.removedIds.add(sid)
            newlyRemoved.push(sid)
          }
        }
        if (newlyRemoved.length > 0) {
          removeFromHostSidebar(newlyRemoved)
        }

        if (job.status === 'completed' || job.status === 'failed') {
          trackedJobs.delete(job.id)
          store.set((s) => ({ ...s, inventoryVersion: (s.inventoryVersion || 0) + 1 }))
          refreshHostSidebar([])
          notifyJobFinished(job, tracked.meta)
        }
      }

      const pollJobsOnce = async () => {
        if (pollInFlight) return
        if (trackedJobs.size === 0) {
          stopJobPolling()
          return
        }
        pollInFlight = true
        try {
          const data = await apiFetch('/jobs')
          const list = Array.isArray(data?.jobs) ? data.jobs : []
          const seen = new Set()
          for (const job of list) {
            if (!job || !job.id) continue
            seen.add(job.id)
            if (trackedJobs.has(job.id)) {
              applyJobUpdate(job)
            }
          }
          // If a tracked job was pruned before we saw it, drop tracking cleanly.
          if (Number(data?.activeCount || 0) === 0 && trackedJobs.size > 0) {
            for (const id of [...trackedJobs.keys()]) {
              if (!seen.has(id)) trackedJobs.delete(id)
            }
          }
          if (trackedJobs.size === 0) {
            stopJobPolling()
          }
        } catch {
          // keep polling briefly if transient error
        } finally {
          pollInFlight = false
        }
      }

      const startJobPolling = () => {
        if (trackedJobs.size === 0) return
        if (!earlyPollTimer) {
          earlyPollTimer = setTimeout(() => {
            earlyPollTimer = null
            void pollJobsOnce()
          }, 220)
        }
        if (!pollInterval) {
          pollInterval = setInterval(() => {
            void pollJobsOnce()
          }, 800)
        }
      }

      const executeLegacyFallbackSilent = async ({ ids, mode, includeSubagents, stopRunning }) => {
        const dict = DICT[getLocaleLang(ctx)]
        const endpoint = ids.length === 1 ? '/delete' : '/delete-batch'
        const payload = ids.length === 1
          ? { sessionId: ids[0], mode, includeSubagents, stopRunning: Boolean(stopRunning) }
          : { sessionIds: ids, mode, includeSubagents, stopRunning: Boolean(stopRunning) }
        try {
          const res = await apiFetch(endpoint, { method: 'POST', body: payload })
          const removedIds = [
            ...(Array.isArray(res.deleted) ? res.deleted : []),
            ...(Array.isArray(res.deletedSubagents) ? res.deletedSubagents : []),
          ]
          store.set((s) => ({ ...s, inventoryVersion: (s.inventoryVersion || 0) + 1 }))
          refreshHostSidebar(removedIds)
          notifyJobFinished({
            status: res.ok ? 'completed' : 'failed',
            mode,
            deleted: res.deleted || [],
            deletedSubagents: res.deletedSubagents || [],
            failed: res.failed || [],
            skippedRunning: [],
            freedBytes: res.freedBytes || 0,
            error: res.failed?.[0]?.message || null,
          }, null)
        } catch (error) {
          refreshHostSidebar([])
          showToast(dict.toastError(error?.message || String(error)))
        }
      }

      const enqueueBackgroundDelete = ({
        ids = [],
        workspaceFilter = null,
        optimisticIds = [],
        mode,
        includeSubagents,
        stopRunning = false,
        label = null,
        meta = null,
      }) => {
        const uniqueIds = [...new Set((ids || []).map(String).filter(Boolean))]
        const knownIds = [...new Set([...uniqueIds, ...(optimisticIds || []).map(String).filter(Boolean)])]
        if (!workspaceFilter && uniqueIds.length === 0) return

        // Close modal and clear multi-select immediately so frontend stays 100% responsive.
        const leftMain = knownIds.length > 0 ? leaveIfCurrent(knownIds) : false
        store.set((s) => ({
          ...s,
          modal: null,
          multiSelect: false,
          selectedIds: [],
        }))
        if (knownIds.length > 0) {
          removeFromHostSidebar(knownIds)
        }

        const payload = workspaceFilter
          ? { workspaceFilter, mode, includeSubagents, stopRunning: Boolean(stopRunning), label }
          : { sessionIds: uniqueIds, mode, includeSubagents, stopRunning: Boolean(stopRunning), label }

        const dispatch = async () => {
          if (leftMain) {
            await new Promise((r) => setTimeout(r, 120))
          }
          try {
            const data = await apiFetch('/jobs', { method: 'POST', body: payload })
            const job = data?.job
            if (job && job.id) {
              trackedJobs.set(job.id, { meta, removedIds: new Set(knownIds) })
              if (job.status === 'completed' || job.status === 'failed') {
                applyJobUpdate(job)
              } else {
                startJobPolling()
              }
            }
          } catch (error) {
            const dict = DICT[getLocaleLang(ctx)]
            // Graceful fallback when running client HMR against a pre-restart host without /jobs.
            if (error?.status === 404 && !workspaceFilter && uniqueIds.length > 0) {
              await executeLegacyFallbackSilent({ ids: uniqueIds, mode, includeSubagents, stopRunning })
              return
            }
            if (error?.status === 404 && workspaceFilter) {
              refreshHostSidebar([])
              showToast(dict.toastHostRestartNeeded)
              return
            }
            reportStatus({ lastError: `enqueueBackgroundDelete: ${error?.message || error}` })
            refreshHostSidebar([])
            showToast(dict.toastError(error?.message || String(error)))
          }
        }

        void dispatch()
      }

      const fetchWorkspacePreview = async (modalSnapshot) => {
        const seq = ++previewSeq
        const days = Number(modalSnapshot.olderThanDays)
        if (!Number.isFinite(days) || days < 0 || days > 3650) {
          store.set((s) => s.modal?.kind === 'workspaceAge'
            ? { ...s, modal: { ...s.modal, loading: false, plan: null, error: '请输入 0–3650 之间的有效天数' } }
            : s)
          return
        }
        try {
          const data = await apiFetch('/preview-workspace', {
            method: 'POST',
            body: {
              workspaceFilter: {
                ungrouped: Boolean(modalSnapshot.ungrouped),
                workspaceId: modalSnapshot.workspaceId || null,
                workspacePath: modalSnapshot.workspacePath || null,
                workspaceTitle: modalSnapshot.displayTitle || null,
                olderThanDays: days,
                skipPinned: modalSnapshot.skipPinned !== false,
                includeArchived: true,
              },
              includeSubagents: modalSnapshot.includeSubagents,
              mode: modalSnapshot.mode,
            },
          })
          if (seq !== previewSeq) return
          store.set((s) => s.modal?.kind === 'workspaceAge'
            ? { ...s, modal: { ...s.modal, loading: false, error: null, plan: data.plan || null } }
            : s)
        } catch (error) {
          if (seq !== previewSeq) return
          const dict = DICT[getLocaleLang(ctx)]
          const msg = error?.status === 404 ? dict.toastHostRestartNeeded : (error?.message || String(error))
          store.set((s) => s.modal?.kind === 'workspaceAge'
            ? { ...s, modal: { ...s.modal, loading: false, plan: null, error: msg } }
            : s)
        }
      }

      const requestWorkspaceClean = async ({
        ungrouped = false,
        workspaceId = null,
        workspacePath = null,
        displayTitle = null,
        olderThanDays = 3,
        custom = false,
        forceConfirm = false,
      }) => {
        try {
          const dict = DICT[getLocaleLang(ctx)]
          const settings = store.get().settings || DEFAULT_SETTINGS
          const mode = settings.deleteMode
          const includeSubagents = settings.deleteSubagents
          const labelTitle = displayTitle || (ungrouped ? dict.workspaceUngrouped : (workspacePath ? String(workspacePath).split(/[\\/]/).filter(Boolean).pop() : String(workspaceId || '')))
          const needConfirm = forceConfirm === true || custom === true || settings.confirmBeforeDelete

          if (!needConfirm) {
            enqueueBackgroundDelete({
              workspaceFilter: {
                ungrouped: Boolean(ungrouped),
                workspaceId: workspaceId || null,
                workspacePath: workspacePath || null,
                workspaceTitle: labelTitle,
                olderThanDays,
                skipPinned: true,
                includeArchived: true,
              },
              mode,
              includeSubagents,
              stopRunning: false,
              label: dict.modalWorkspaceScope(labelTitle, olderThanDays),
              meta: { workspaceLabel: labelTitle, olderThanDays },
            })
            return
          }

          const modalState = {
            kind: 'workspaceAge',
            ungrouped: Boolean(ungrouped),
            workspaceId: workspaceId || null,
            workspacePath: workspacePath || null,
            displayTitle: labelTitle,
            olderThanDays,
            customDaysInput: String(olderThanDays),
            skipPinned: true,
            mode,
            includeSubagents,
            loading: true,
            error: null,
            plan: null,
          }
          store.set({ modal: modalState })
          await fetchWorkspacePreview(modalState)
        } catch (error) {
          const msg = error?.message || String(error)
          reportStatus({ lastError: `requestWorkspaceClean: ${msg}` })
          showToast(DICT[getLocaleLang(ctx)].toastError(msg))
        }
      }

      const requestDelete = async (ids, options = {}) => {
        try {
          const uniqueIds = [...new Set((ids || []).map(String).filter(Boolean))]
          if (uniqueIds.length === 0) return
          const settings = store.get().settings || DEFAULT_SETTINGS
          const mode = options.mode || settings.deleteMode
          const includeSubagents = typeof options.includeSubagents === 'boolean'
            ? options.includeSubagents
            : settings.deleteSubagents
          const forceConfirm = options.forceConfirm === true || settings.confirmBeforeDelete

          if (!forceConfirm) {
            enqueueBackgroundDelete({
              ids: uniqueIds,
              mode,
              includeSubagents,
              stopRunning: false,
            })
            return
          }

          const fallbackTitles = options.fallbackTitles || {}
          const seq = ++previewSeq
          store.set({
            modal: {
              kind: 'sessions',
              ids: uniqueIds,
              mode,
              includeSubagents,
              loading: true,
              error: null,
              plan: null,
              fallbackTitles,
            },
          })

          try {
            const data = await apiFetch('/preview', {
              method: 'POST',
              body: { sessionIds: uniqueIds, includeSubagents, mode },
            })
            if (seq !== previewSeq) return
            store.set((s) => s.modal?.kind === 'sessions'
              ? { ...s, modal: { ...s.modal, loading: false, plan: data.plan || null } }
              : s)
          } catch (error) {
            if (seq !== previewSeq) return
            store.set((s) => s.modal?.kind === 'sessions'
              ? { ...s, modal: { ...s.modal, loading: false, error: error?.message || String(error) } }
              : s)
          }
        } catch (error) {
          const msg = error?.message || String(error)
          reportStatus({ lastError: `requestDelete: ${msg}` })
          try { console.warn('[dsh-session-sweep] requestDelete failed:', error) } catch { /* ignore */ }
          showToast(DICT[getLocaleLang(ctx)].toastError(msg))
        }
      }

      const toggleSelection = (sessionId) => {
        const id = String(sessionId)
        store.set((s) => {
          const exists = s.selectedIds.includes(id)
          return {
            ...s,
            selectedIds: exists ? s.selectedIds.filter((x) => x !== id) : [...s.selectedIds, id],
          }
        })
      }

      const enterMultiSelect = (initialId) => {
        store.set((s) => ({
          ...s,
          multiSelect: true,
          selectedIds: initialId ? [String(initialId)] : s.selectedIds,
        }))
      }

      const exitMultiSelect = () => {
        store.set({ multiSelect: false, selectedIds: [] })
      }

      let shiftHeld = false
      const trackKeys = () => {
        if (typeof window === 'undefined') return () => {}
        const onDown = (ev) => {
          if (ev.key === 'Shift') shiftHeld = true
          if (ev.key === 'Escape') {
            const st = store.get()
            if (st.modal) {
              store.set({ modal: null })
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

        const cleanupDom = () => {
          for (const box of document.querySelectorAll('input.dsc-row-checkbox')) {
            box.remove()
          }
        }

        const syncDom = () => {
          const { multiSelect, selectedIds } = store.get()
          if (!multiSelect) {
            cleanupDom()
            return
          }
          const selectedSet = new Set(selectedIds)
          const rows = document.querySelectorAll('[data-row-key^="session:"]')
          for (const row of rows) {
            const rawKey = row.getAttribute('data-row-key') || ''
            const sessionId = rawKey.slice('session:'.length)
            if (!sessionId) continue
            let box = row.querySelector(':scope > input.dsc-row-checkbox')
            if (!box) {
              box = document.createElement('input')
              box.type = 'checkbox'
              box.className = 'dsc-row-checkbox'
              box.dataset.dscSessionId = sessionId
              box.addEventListener('click', (ev) => {
                ev.stopPropagation()
                toggleSelection(sessionId)
              })
              row.prepend(box)
            }
            box.checked = selectedSet.has(sessionId)
          }
        }

        const onCaptureClick = (ev) => {
          if (!store.get().multiSelect) return
          const target = ev.target
          if (!(target instanceof Element)) return
          if (target.classList.contains('dsc-row-checkbox')) return
          const row = target.closest('[data-row-key^="session:"]')
          if (!row) return
          if (target.closest('button')) return
          const sessionId = (row.getAttribute('data-row-key') || '').slice('session:'.length)
          if (!sessionId) return
          ev.preventDefault()
          ev.stopPropagation()
          toggleSelection(sessionId)
        }

        const observer = new MutationObserver(() => {
          if (store.get().multiSelect) syncDom()
        })
        observer.observe(document.body, { childList: true, subtree: true })

        const unsub = store.subscribe(syncDom)
        document.addEventListener('click', onCaptureClick, true)

        return () => {
          observer.disconnect()
          unsub()
          document.removeEventListener('click', onCaptureClick, true)
          cleanupDom()
        }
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
        if (!state.multiSelect || wide === false) return null
        const dict = DICT[getLocaleLang(ctx)]
        const count = state.selectedIds.length

        return h('div', { className: 'dsc-footer-bar', 'data-dsc-batch-bar': '' },
          h('span', { className: 'dsc-footer-count' }, dict.multiSelected(count)),
          h('div', { className: 'dsc-footer-actions' },
            h('button', { type: 'button', className: 'dsc-btn', onClick: exitMultiSelect }, dict.cancel),
            h('button', {
              type: 'button',
              className: 'dsc-btn dsc-danger-btn',
              disabled: count === 0,
              onClick: () => requestDelete(state.selectedIds, { forceConfirm: true }),
            }, dict.delete),
          ),
        )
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

        const onToggleSubagents = async (checked) => {
          if (!modal) return
          if (modal.kind === 'workspaceAge') {
            const nextModal = { ...modal, includeSubagents: checked, loading: true, error: null }
            store.set({ modal: nextModal })
            await fetchWorkspacePreview(nextModal)
            return
          }
          const seq = ++previewSeq
          store.set((s) => s.modal ? { ...s, modal: { ...s.modal, includeSubagents: checked, loading: true } } : s)
          try {
            const data = await apiFetch('/preview', {
              method: 'POST',
              body: { sessionIds: modal.ids, includeSubagents: checked, mode: modal.mode },
            })
            if (seq !== previewSeq) return
            store.set((s) => s.modal ? { ...s, modal: { ...s.modal, loading: false, plan: data.plan || null } } : s)
          } catch (error) {
            if (seq !== previewSeq) return
            store.set((s) => s.modal ? { ...s, modal: { ...s.modal, loading: false, error: error?.message || String(error) } } : s)
          }
        }

        const onToggleSkipPinned = async (checked) => {
          if (!modal || modal.kind !== 'workspaceAge') return
          const nextModal = { ...modal, skipPinned: checked, loading: true, error: null }
          store.set({ modal: nextModal })
          await fetchWorkspacePreview(nextModal)
        }

        const onSelectPresetDays = async (days) => {
          if (!modal || modal.kind !== 'workspaceAge') return
          if (customDaysTimer) {
            clearTimeout(customDaysTimer)
            customDaysTimer = null
          }
          const nextModal = {
            ...modal,
            olderThanDays: days,
            customDaysInput: String(days),
            loading: true,
            error: null,
          }
          store.set({ modal: nextModal })
          await fetchWorkspacePreview(nextModal)
        }

        const onCustomDaysChange = (raw) => {
          if (!modal || modal.kind !== 'workspaceAge') return
          const trimmed = String(raw).trim()
          const parsed = trimmed === '' ? Number.NaN : Number(trimmed)
          const valid = Number.isFinite(parsed) && parsed >= 0 && parsed <= 3650
          const nextModal = {
            ...modal,
            customDaysInput: raw,
            olderThanDays: valid ? parsed : modal.olderThanDays,
            loading: valid,
            error: valid ? null : '请输入 0–3650 之间的天数',
          }
          store.set({ modal: nextModal })
          if (customDaysTimer) clearTimeout(customDaysTimer)
          if (valid) {
            customDaysTimer = setTimeout(() => {
              customDaysTimer = null
              const cur = store.get().modal
              if (cur && cur.kind === 'workspaceAge') {
                void fetchWorkspacePreview(cur)
              }
            }, 220)
          }
        }

        const onClose = () => {
          store.set({ modal: null })
        }

        const onConfirm = () => {
          if (!modal || modal.loading) return
          if (modal.kind === 'workspaceAge') {
            const matchedTargets = modal.plan?.targets || []
            if (matchedTargets.length === 0) return
            enqueueBackgroundDelete({
              workspaceFilter: {
                ungrouped: Boolean(modal.ungrouped),
                workspaceId: modal.workspaceId || null,
                workspacePath: modal.workspacePath || null,
                workspaceTitle: modal.displayTitle || null,
                olderThanDays: modal.olderThanDays,
                skipPinned: modal.skipPinned !== false,
                includeArchived: true,
              },
              optimisticIds: matchedTargets.map((t) => t.sessionId),
              mode: modal.mode,
              includeSubagents: modal.includeSubagents,
              stopRunning: false,
              label: dict.modalWorkspaceScope(modal.displayTitle, modal.olderThanDays),
              meta: { workspaceLabel: modal.displayTitle, olderThanDays: modal.olderThanDays },
            })
            return
          }
          enqueueBackgroundDelete({
            ids: modal.ids,
            mode: modal.mode,
            includeSubagents: modal.includeSubagents,
            stopRunning: Boolean(modal.plan?.hasRunning),
          })
        }

        let modalNode = null
        if (modal) {
          const isPermanent = modal.mode === 'permanent'
          const isWorkspaceAge = modal.kind === 'workspaceAge'
          const plan = modal.plan
          const sizeText = plan ? formatBytes(plan.totalBytes) : '…'
          const subCount = plan?.subagents?.length || 0
          const subBytes = (plan?.subagents || []).reduce((acc, x) => acc + (x.sizeBytes || 0), 0)
          const hasRunning = Boolean(plan?.hasRunning)
          const matchedTargets = plan?.targets || []
          const skippedPinnedCount = Number(plan?.skippedPinnedCount || 0)
          const skippedRunningCount = Number(plan?.skippedRunningCount || 0)

          const modalTitle = isWorkspaceAge
            ? (isPermanent ? dict.modalTitleWorkspacePermanent : dict.modalTitleWorkspaceRecycle)
            : (isPermanent ? dict.modalTitlePermanent : dict.modalTitleRecycle)
          const modalDesc = isWorkspaceAge
            ? (isPermanent ? dict.modalDescWorkspacePermanent : dict.modalDescWorkspaceRecycle)
            : (isPermanent ? dict.modalDescPermanent : dict.modalDescRecycle)

          const confirmLabel = hasRunning && !isWorkspaceAge
            ? dict.modalStopAndDelete
            : isPermanent
              ? dict.modalConfirmPermanent
              : dict.modalConfirmRecycle

          const isSingle = !isWorkspaceAge && modal.ids.length === 1
          const singleId = !isWorkspaceAge ? modal.ids[0] : ''
          const singleTitle = !isWorkspaceAge
            ? (plan?.targets?.[0]?.title || modal.fallbackTitles?.[singleId] || dict.untitled)
            : ''
          const parsedCustomDays = Number(String(modal.customDaysInput ?? '').trim())
          const invalidCustomDays = isWorkspaceAge && (!Number.isFinite(parsedCustomDays) || parsedCustomDays < 0 || parsedCustomDays > 3650)
          const confirmDisabled = modal.loading || (isWorkspaceAge && (matchedTargets.length === 0 || invalidCustomDays))

          modalNode = h('div', {
            className: 'dsc-backdrop',
            role: 'presentation',
            onClick: (ev) => { if (ev.target === ev.currentTarget) onClose() },
          },
          h('div', {
            className: 'dsc-modal',
            role: 'dialog',
            'aria-modal': 'true',
            'aria-label': modalTitle,
          },
            h('div', { className: 'dsc-modal-header' },
              h('h3', { className: 'dsc-modal-title' }, modalTitle),
              h('button', {
                type: 'button',
                className: 'dsc-modal-close',
                'aria-label': dict.close,
                onClick: onClose,
              }, '×'),
            ),
            h('p', { className: 'dsc-modal-desc' }, modalDesc),
            isWorkspaceAge
              ? h('div', { className: 'dsc-age-controls' },
                h('div', { className: 'dsc-pills' },
                  WORKSPACE_AGE_PRESETS.map((d) => h('button', {
                    key: d,
                    type: 'button',
                    className: `dsc-pill ${!invalidCustomDays && modal.olderThanDays === d ? 'dsc-pill-active' : ''}`,
                    onClick: () => onSelectPresetDays(d),
                  }, dict.menuOlderThan(d))),
                ),
                h('label', { className: 'dsc-custom-days' },
                  h('span', null, dict.modalCustomDaysLabel),
                  h('input', {
                    type: 'number',
                    min: 0,
                    max: 3650,
                    step: 1,
                    className: 'dsc-days-input',
                    value: modal.customDaysInput ?? String(modal.olderThanDays),
                    onChange: (ev) => onCustomDaysChange(ev.target.value),
                  }),
                  h('span', null, dict.modalCustomDaysUnit),
                ),
              )
              : null,
            h('div', { className: 'dsc-modal-box' },
              isWorkspaceAge
                ? h(Fragment, null,
                  h('div', { className: 'dsc-modal-target-title' }, dict.modalWorkspaceScope(modal.displayTitle, modal.olderThanDays)),
                  modal.loading
                    ? h('div', { className: 'dsc-modal-muted' }, dict.modalScanning)
                    : matchedTargets.length === 0
                      ? h('div', { className: 'dsc-modal-muted' }, dict.modalNoMatches(modal.displayTitle, modal.olderThanDays))
                      : h(Fragment, null,
                        h('div', { className: 'dsc-modal-muted' }, dict.modalBatchSummary(matchedTargets.length, sizeText)),
                        h('ul', { className: 'dsc-modal-list' },
                          matchedTargets.slice(0, 8).map((item) => h('li', { key: item.sessionId },
                            `${item.title || dict.untitled} (${formatRelativeTime(item.lastActiveMs, dict)} · ${formatBytes(item.sizeBytes)})`,
                          )),
                          matchedTargets.length > 8
                            ? h('li', { key: '__more' }, `… +${matchedTargets.length - 8}`)
                            : null,
                        ),
                      ),
                  skippedPinnedCount > 0 || skippedRunningCount > 0
                    ? h('div', { className: 'dsc-modal-muted' }, [
                      skippedPinnedCount > 0 ? dict.modalSkippedPinned(skippedPinnedCount) : null,
                      skippedRunningCount > 0 ? dict.modalSkippedRunning(skippedRunningCount) : null,
                    ].filter(Boolean).join(' · '))
                    : null,
                )
                : isSingle
                  ? h(Fragment, null,
                    h('div', { className: 'dsc-modal-target-title' }, singleTitle),
                    h('div', { className: 'dsc-modal-muted' }, `${singleId} · ${dict.modalSingleSize(sizeText)}`),
                  )
                  : h(Fragment, null,
                    h('div', { className: 'dsc-modal-target-title' }, dict.modalBatchSummary(modal.ids.length, sizeText)),
                    plan?.targets?.length
                      ? h('ul', { className: 'dsc-modal-list' },
                        plan.targets.slice(0, 8).map((item) => h('li', { key: item.sessionId },
                          `${item.title || dict.untitled} (${formatBytes(item.sizeBytes)})`,
                        )),
                        plan.targets.length > 8
                          ? h('li', { key: '__more' }, `… +${plan.targets.length - 8}`)
                          : null,
                      )
                      : null,
                  ),
            ),
            subCount > 0
              ? h('div', { className: 'dsc-modal-muted' }, dict.modalSubagentNotice(subCount, formatBytes(subBytes)))
              : null,
            isWorkspaceAge
              ? h('label', { className: 'dsc-modal-check' },
                h('input', {
                  type: 'checkbox',
                  checked: modal.skipPinned !== false,
                  onChange: (ev) => onToggleSkipPinned(ev.target.checked),
                }),
                h('span', null, dict.modalSkipPinned),
              )
              : null,
            h('label', { className: 'dsc-modal-check' },
              h('input', {
                type: 'checkbox',
                checked: modal.includeSubagents,
                onChange: (ev) => onToggleSubagents(ev.target.checked),
              }),
              h('span', null, dict.modalIncludeSubagents),
            ),
            hasRunning && !isWorkspaceAge
              ? h('div', { className: 'dsc-modal-warn' }, dict.modalRunningWarn(plan?.runningIds?.length || 1))
              : null,
            modal.error
              ? h('div', { className: 'dsc-modal-warn' }, modal.error)
              : null,
            h('div', { className: 'dsc-modal-muted' }, dict.modalSafeNote),
            h('div', { className: 'dsc-modal-footer' },
              h('button', {
                type: 'button',
                className: 'dsc-btn dsc-btn-lg',
                onClick: onClose,
              }, dict.cancel),
              h('button', {
                type: 'button',
                className: 'dsc-btn dsc-btn-lg dsc-danger-btn',
                disabled: confirmDisabled,
                onClick: onConfirm,
              }, confirmLabel),
            ),
          ))
        }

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

        const fetchInventory = useCallback(async () => {
          setLoading(true)
          setError(null)
          try {
            const data = await apiFetch('/inventory')
            setItems(Array.isArray(data.items) ? data.items : [])
            setStorage(data.storage || null)
            if (data.settings) {
              store.set({ settings: data.settings, platform: data.platform || 'win32' })
            }
            setPicked(new Set())
          } catch (err) {
            setError(err?.message || String(err))
          } finally {
            setLoading(false)
          }
        }, [])

        useEffect(() => {
          fetchInventory()
        }, [fetchInventory, inventoryVersion])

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
              if ((item.totalSizeBytes || item.sizeBytes || 0) < 1024 * 1024) return false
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
            const sa = a.totalSizeBytes ?? a.sizeBytes ?? 0
            const sb = b.totalSizeBytes ?? b.sizeBytes ?? 0
            return (sb - sa) || (b.lastActiveMs - a.lastActiveMs)
          })
          return list
        }, [items, filter, workspaceKey, search, sortBy, settings.staleDays])

        const pickedList = useMemo(() => {
          const byId = new Map(items.map((it) => [it.sessionId, it]))
          const ids = []
          let bytes = 0
          for (const id of picked) {
            const it = byId.get(id)
            if (!it) continue
            ids.push(id)
            bytes += settings.deleteSubagents ? (it.totalSizeBytes ?? it.sizeBytes ?? 0) : (it.sizeBytes ?? 0)
          }
          return { ids, bytes }
        }, [picked, items, settings.deleteSubagents])

        const allVisiblePicked = visibleItems.length > 0 && visibleItems.every((it) => picked.has(it.sessionId))

        const toggleAllVisible = () => {
          setPicked((prev) => {
            const next = new Set(prev)
            if (allVisiblePicked) {
              for (const it of visibleItems) next.delete(it.sessionId)
            } else {
              for (const it of visibleItems) next.add(it.sessionId)
            }
            return next
          })
        }

        const toggleRow = (id) => {
          setPicked((prev) => {
            const next = new Set(prev)
            if (next.has(id)) next.delete(id)
            else next.add(id)
            return next
          })
        }

        const filterPills = [
          { id: 'all', label: dict.filterAll },
          { id: 'stale', label: dict.filterStale(settings.staleDays) },
          { id: 'empty', label: dict.filterEmpty },
          { id: 'large', label: dict.filterLarge },
          { id: 'archived', label: dict.filterArchived },
        ]

        const workspaces = storage?.workspaces || []

        return h('div', { className: 'dsc-settings' },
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

          storage
            ? h('div', { className: 'dsc-cards' },
              h('button', {
                type: 'button',
                className: 'dsc-card',
                onClick: () => { setFilter('all'); setSortBy('size') },
              },
                h('div', { className: 'dsc-card-label' }, dict.cardTotalSpace),
                h('div', { className: 'dsc-card-value' }, formatBytes(storage.totalBytes)),
                h('div', { className: 'dsc-card-sub' }, dict.cardSessionsSub(storage.topLevelCount, storage.subagentCount)),
              ),
              h('button', {
                type: 'button',
                className: 'dsc-card',
                onClick: () => { setFilter('stale'); setSortBy('oldest') },
              },
                h('div', { className: 'dsc-card-label' }, dict.cardStale(settings.staleDays)),
                h('div', { className: 'dsc-card-value' }, String(storage.staleCount)),
                h('div', { className: 'dsc-card-sub' }, dict.cardStaleHint),
              ),
              h('button', {
                type: 'button',
                className: 'dsc-card',
                onClick: () => setFilter(storage.emptyCount > 0 ? 'empty' : 'archived'),
              },
                h('div', { className: 'dsc-card-label' }, dict.cardEmptyArchive),
                h('div', { className: 'dsc-card-value' }, `${storage.emptyCount} / ${storage.archivedCount}`),
                h('div', { className: 'dsc-card-sub' }, dict.cardEmptyArchiveSub(storage.emptyCount, storage.archivedCount)),
              ),
            )
            : null,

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

          h('div', { className: 'dsc-bulk-bar' },
            h('label', { className: 'dsc-modal-check' },
              h('input', {
                type: 'checkbox',
                checked: allVisiblePicked,
                disabled: visibleItems.length === 0,
                onChange: toggleAllVisible,
              }),
              h('span', null, dict.selectAllVisible(visibleItems.length)),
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
                disabled: pickedList.ids.length === 0,
                onClick: () => requestDelete(pickedList.ids, { forceConfirm: true }),
              }, pickedList.ids.length > 0
                ? dict.deleteSelected(pickedList.ids.length, formatBytes(pickedList.bytes))
                : dict.delete),
            ),
          ),

          error ? h('div', { className: 'dsc-modal-warn' }, error) : null,

          h('div', { className: 'dsc-list' },
            loading
              ? h('div', { className: 'dsc-empty' }, dict.loading)
              : visibleItems.length === 0
                ? h('div', { className: 'dsc-empty' }, dict.emptyList)
                : visibleItems.map((item) => {
                  const displayBytes = settings.deleteSubagents
                    ? (item.totalSizeBytes ?? item.sizeBytes ?? 0)
                    : (item.sizeBytes ?? 0)
                  return h('div', { key: item.sessionId, className: 'dsc-row' },
                    h('input', {
                      type: 'checkbox',
                      checked: picked.has(item.sessionId),
                      onChange: () => toggleRow(item.sessionId),
                    }),
                    h('div', { className: 'dsc-row-main' },
                      h('div', { className: 'dsc-row-title-line' },
                        h('span', { className: 'dsc-row-title', title: item.title || item.sessionId },
                          item.title || dict.untitled,
                        ),
                        item.isRunning ? h('span', { className: 'dsc-badge dsc-badge-warn' }, dict.badgeRunning) : null,
                        item.isEmpty ? h('span', { className: 'dsc-badge' }, dict.badgeEmpty) : null,
                        item.archived ? h('span', { className: 'dsc-badge' }, dict.badgeArchived) : null,
                        item.subagentCount > 0 ? h('span', { className: 'dsc-badge' }, dict.badgeSubagents(item.subagentCount)) : null,
                      ),
                      h('div', { className: 'dsc-row-meta' },
                        h('span', null, item.workspaceTitle || dict.workspaceUngrouped),
                        h('span', null, '·'),
                        h('span', null, formatRelativeTime(item.lastActiveMs, dict)),
                        h('span', null, '·'),
                        h('span', null, item.sessionId.slice(0, 12)),
                      ),
                    ),
                    h('span', { className: 'dsc-row-size' }, formatBytes(displayBytes)),
                    h('button', {
                      type: 'button',
                      className: 'dsc-btn dsc-danger-btn',
                      onClick: (ev) => requestDelete([item.sessionId], {
                        forceConfirm: ev.shiftKey,
                        fallbackTitles: item.title ? { [item.sessionId]: item.title } : {},
                      }),
                    }, dict.delete),
                  )
                }),
          ),

          h('div', { className: 'dsc-prefs' },
            h('h3', { className: 'dsc-prefs-title' }, dict.prefsHeading),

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
