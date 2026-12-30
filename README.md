# dsh-session-sweep

面向 **DeepSeek Harness (DSH)** 的会话与存储管理插件。v0.3.0 为纯 ESM、零构建、零外部依赖，面向本机 Desktop / Web 与 JSONL 存储。已在 DSH 0.4.0-rc.2 的真实 JSONL 引擎上做隔离验证；旧版宿主只提供写句柄探测，无法提供相同的跨进程锁保证。

> Local JSONL session management for DeepSeek Harness. Preview first, then execute only the confirmed IDs. Recycle jobs wait 10 seconds before starting; permanent deletion cannot be undone.

## 核心功能 / Features

- **全链路后台静默删除（Non-blocking Background Queue）**
  - 单选删除、多选批量删除、工作区按时间清理、设置页批量清理全部走串行后台任务队列（`POST /api/dsh-session-sweep/jobs` 返回 HTTP `202`）。
  - 预览保存一次性名单（含子代理、模式与保护状态，5 分钟有效，最多 32 份）。条件改变会使旧预览失效。提交后只复查名单里的目标，不能扩大范围。侧栏仅移除已经成功处理的会话。
  - 回收任务提交后至少等待 **10 秒**，期间可撤销。开始后可取消剩余项，不撤回已完成项；页面刷新会接续仍在运行的任务，设置页保留本次插件加载期间最近 30 条已结束任务，可只重新预览失败项。卸载会取消排队和未开始的项目。
  - 永久删除须输入预览总条数（含子代理）。关闭删除确认只对单条无连带目标、非置顶、非归档且空闲的普通回收生效。
- **按工作区 /「未分组」右键快速清理旧会话（Workspace & Ungrouped Age Cleanup）**
  - 右键普通工作区 →「按时间清理会话」子菜单，或直接右键「未分组」标题行，即可一键清理 **3 / 7 / 14 / 30 / 90 天前** 或 **自定义天数** 之前的旧会话。
  - 按 `workspaceRegistry` 的 `sessionIds` 分组。默认跳过置顶、归档、运行中、关联未结束定时任务和最近 3 条；最近条数可调整。修改条件时，工作区弹窗可复用 60 秒内的同一份扫描；「重新扫描」获取最新数据。
- **侧栏单选、多选与当前会话平滑退出（Sidebar Delete & Multi-Select）**
  - 在侧栏会话菜单使用「删除会话」与「多选删除」。多选支持 Shift 范围选择、全选已渲染项、反选和选中占用统计。
- **设置页「会话清理」空间分析面板（Settings Storage Cleaner）**
  - 分开展示主会话、子代理、缓存和各类建议的数量与占用；建议可以重叠，不能相加。支持按工作区、体积阈值、久未活跃、空白、已归档与关键词筛选，每页 60 条。Ctrl+A 跨页选择当前筛选下未受保护的记录，存在筛选结果外的勾选时不能直接提交。关闭连带清理时，筛选、排序、列表与已选大小都不计子代理。
- **多重安全护栏（Safety Guarantees）**
  - **默认移入系统回收站**：Windows 自动编译缓存轻量 `.NET` `Microsoft.VisualBasic.FileIO` 助手（失败自动回退 PowerShell），macOS 使用 Finder Trash，Linux 使用 `gio trash`；可在设置页切换为永久删除。
  - **原子暂存 + 失败回滚**：在 DSH 数据目录 `cache/dsh-session-sweep/staging` 写恢复单，再移出会话目录。投递失败尝试恢复；若原位置被占用则保留暂存日志，下次打开设置页可查看路径并尝试恢复。不会覆盖现有日志。投影缓存可以重建。
  - **恢复边界**：撤销发生在投递前；投递成功后只可通过系统回收站找回文件，系统还原位置是暂存路径，并不自动恢复工作区。清空回收站才会释放空间。永久删除不可恢复。新版永久删除使用 `reserveDeletion(id).delete()`，不会调用会扩大范围的整树删除接口。
  - **三层路径守卫**：严格校验 `sessionPersistence.root` 权威根、官方编码路径与反符号链接越界，**绝不触碰任何工作区源码目录与 Git worktree**。
  - **精准血缘清理**：可选连带清理父会话派生的子代理日志，绝不误删独立分叉（`fork`）会话；同步清理投影缓存与工作区归档/置顶记录。

## 安装 / Installation

从旧版升级后，请重新加载插件并刷新页面，确保前后端同时更新。v0.3.0 移除了旧版直接删除接口，所有删除操作都必须先预览。

### 方式一：安装 [v0.3.0 发布包](https://github.com/Naokoisme/dsh-session-sweep/releases/tag/v0.3.0)

```bash
dsh plugin --profile desktop add https://github.com/Naokoisme/dsh-session-sweep/releases/download/v0.3.0/dsh-session-sweep-0.3.0.tgz
```

### 方式二：直接从 GitHub 安装

```bash
# Desktop 端
dsh plugin --profile desktop add github:Naokoisme/dsh-session-sweep

# Web 端
dsh plugin --profile web add github:Naokoisme/dsh-session-sweep
```

本地开发时，也可在「插件 → 添加插件」选择克隆后的仓库目录。

> 卸载命令：`dsh plugin --profile desktop remove dsh-session-sweep`

## HTTP 接口概览 / Loopback API

宿主仅监听本机回环（`127.0.0.1` / `::1`）并校验同源 `Origin`：

- `GET /api/dsh-session-sweep/settings` / `POST /api/dsh-session-sweep/settings` — 读写清理偏好（`deleteMode`、`confirmBeforeDelete`、`deleteSubagents`、`staleDays`、`keepRecent`）
- `GET /api/dsh-session-sweep/inventory` — 扫描会话列表与磁盘占用统计
- `POST /api/dsh-session-sweep/preview` — 预览指定会话列表的删除体积、子代理与运行状态
- `POST /api/dsh-session-sweep/preview-workspace` — 预览指定工作区或「未分组」按天数筛选的清理计划
- `POST /api/dsh-session-sweep/jobs` — 仅接受 `{ planId, confirmed: true, confirmedCount, stopRunning, label? }`，条数与停止授权须对应最新预览（返回 `202 Accepted`）。不可再传筛选条件或 ID 列表。
- `GET /api/dsh-session-sweep/jobs` — 查询后台任务进度与结果
- `POST /api/dsh-session-sweep/jobs/status` / `jobs/cancel` — 按 `jobIds` 查询进度、按 `jobId` 取消。
- `GET /api/dsh-session-sweep/recovery` / `POST /api/dsh-session-sweep/recovery/restore` — 列出异常暂存、按恢复单 `id` 尝试还原。
- **破坏性变更**：移除绕开预览的 `/delete`、`/delete-batch` HTTP 入口。旧前端必须刷新，不要自动重试提交结果不明的任务。

## 目录结构 / Structure

- `index.js` — Cordis 宿主入口与本机回环 HTTP API（`/api/dsh-session-sweep/*`）
- `client.js` — 侧栏会话/工作区/未分组右键菜单、多选批删条、确认弹窗与设置页「会话清理」面板
- `src/delete-service.js` — 会话盘点、筛选、写锁与安全删除编排
- `src/job-queue.js` — 一次性计划、延迟撤销、串行队列与进度
- `src/recovery.js` — 暂存、校验、回滚与重启恢复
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

在 DSH Desktop 的 PowerShell 中还可运行隔离的原生 JSONL 测试（临时目录模拟回收站，覆盖永久删除、投递冲突与重建服务后恢复，不加载真实 profile）：

```powershell
$env:ELECTRON_RUN_AS_NODE='1'
& $env:DSH_NODE_EXECUTABLE .\tests\native-smoke.mjs | Out-String
```

## License

[MIT](./LICENSE)
