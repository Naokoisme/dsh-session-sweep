# dsh-session-sweep

面向 **DeepSeek Harness (DSH)** 的安全、无阻塞会话删除与磁盘空间清理插件——零构建纯 ESM，零外部依赖，支持 DSH Desktop 与 Web UI（适配 DSH 0.2.2+ 原生 `contextMenus`，同时向下兼容 0.2.1）。

> Safe, non-blocking session deletion and disk-space cleanup plugin for **DeepSeek Harness (DSH)** — zero-build pure ESM, zero external dependencies, supporting DSH 0.2.2+ native `contextMenus` with 0.2.1 slot fallback.

## 核心功能 / Features

- **全链路后台静默删除（Non-blocking Background Queue）**
  - 单选删除、多选批量删除、工作区按时间清理、设置页批量清理全部走串行后台任务队列（`POST /api/dsh-session-sweep/jobs` 返回 HTTP `202`）。
  - 点击确认后弹窗立即关闭、侧边栏即时隐藏目标项；后端逐条让出事件循环（`setImmediate`）静默执行，不卡住对话流与前端交互，完成后仅底部轻提示。
- **按工作区 /「未分组」右键快速清理旧会话（Workspace & Ungrouped Age Cleanup）**
  - 右键普通工作区 →「按时间清理会话」子菜单，或直接右键「未分组」标题行，即可一键清理 **3 / 7 / 14 / 30 / 90 天前** 或 **自定义天数** 之前的旧会话。
  - 按 `workspaceRegistry` 的 `sessionIds` 精确分组（与侧边栏完全一致），默认自动跳过已置顶会话（可在预览窗取消勾选）与运行中会话。
- **侧栏单选、多选与当前会话平滑退出（Sidebar Delete & Multi-Select）**
  - 在侧栏会话菜单新增「删除会话」与「多选删除」；支持直接删除当前正在查看的会话（自动调用 `uiWorkspace.clearMain()` 平滑退出并释放空闲写锁，无需手动切换）。
- **设置页「会话清理」空间分析面板（Settings Storage Cleaner）**
  - 汇总会话总占用、超期未活跃会话、空白/已归档会话统计，支持按工作区、体积（`>1MB`）、久未活跃、空白、已归档与关键词筛选排序批量清理。
- **多重安全护栏（Safety Guarantees）**
  - **默认移入系统回收站**：Windows 自动编译缓存轻量 `.NET` `Microsoft.VisualBasic.FileIO` 助手（失败自动回退 PowerShell），macOS 使用 Finder Trash，Linux 使用 `gio trash`；可在设置页切换为永久删除。
  - **原子暂存 + 失败回滚**：先将目标会话目录原子 `rename` 出 `sessions` 根再投递回收站，投递失败自动恢复原位。
  - **三层路径守卫**：严格校验 `sessionPersistence.root` 权威根、官方编码路径与反符号链接越界，**绝不触碰任何工作区源码目录与 Git worktree**。
  - **精准血缘清理**：可选连带清理父会话派生的子代理日志，绝不误删独立分叉（`fork`）会话；同步清理投影缓存与工作区归档/置顶记录。

## 安装 / Installation

零构建纯 ESM，无需任何 `prepare` 编译权限，安装后重启 DSH 生效：

### 方式一：通过 GitHub Release 预打包文件安装（推荐）

```bash
dsh plugin --profile desktop add https://github.com/Naokoisme/dsh-session-sweep/releases/download/v0.2.4/dsh-session-sweep-0.2.4.tgz
```

### 方式二：直接从 GitHub 安装

```bash
# Desktop 端
dsh plugin --profile desktop add github:Naokoisme/dsh-session-sweep

# Web 端
dsh plugin --profile web add github:Naokoisme/dsh-session-sweep
```

> 卸载命令：`dsh plugin --profile desktop remove dsh-session-sweep`

## HTTP 接口概览 / Loopback API

宿主仅监听本机回环（`127.0.0.1` / `::1`）并校验同源 `Origin`：

- `GET /api/dsh-session-sweep/settings` / `POST /api/dsh-session-sweep/settings` — 读写清理偏好（`deleteMode`、`confirmBeforeDelete`、`deleteSubagents`、`staleDays`）
- `GET /api/dsh-session-sweep/inventory` — 扫描会话列表与磁盘占用统计
- `POST /api/dsh-session-sweep/preview` — 预览指定会话列表的删除体积、子代理与运行状态
- `POST /api/dsh-session-sweep/preview-workspace` — 预览指定工作区或「未分组」按天数筛选的清理计划
- `POST /api/dsh-session-sweep/jobs` — 入队后台静默删除任务（立即返回 `202 Accepted`）
- `GET /api/dsh-session-sweep/jobs` — 查询后台任务进度与结果
- `POST /api/dsh-session-sweep/delete` / `POST /api/dsh-session-sweep/delete-batch` — 兼容同步删除接口

## 目录结构 / Structure

- `index.js` — Cordis 宿主入口与本机回环 HTTP API（`/api/dsh-session-sweep/*`）
- `client.js` — 侧栏会话/工作区/未分组右键菜单、多选批删条、确认弹窗与设置页「会话清理」面板
- `src/delete-service.js` — 会话盘点、工作区时间筛选、安全删盘编排与异步静默任务队列
- `src/path-guard.js` — 三层路径守卫与官方编码规则
- `src/trash.js` — Windows 系统回收站 / macOS Trash / Linux `gio trash` / 永久删除驱动
- `src/lineage.js` — 子代理血缘树（排除独立 fork）与空白会话判定
- `src/storage-stats.js` — 磁盘占用聚合与多维度筛选排序
- `src/config-store.js` — `~/.dsh/dsh-session-sweep/settings.json` 原子读写
- `tests/` — `node --test` 自动化测试套件

## 开发与测试 / Development & Tests

```bash
node --test tests/*.test.js
```

## License

[MIT](./LICENSE)
