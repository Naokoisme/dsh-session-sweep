import { randomUUID } from 'node:crypto'
import { setImmediate as yieldTurn } from 'node:timers/promises'

const retainedJobs = 30
const maxPlans = 32
const planLifetime = 5 * 60_000
const isActive = job => job.status === 'queued' || job.status === 'running'

// Only immutable, host-side snapshots enter this queue. Never enumerate new
// descendants, rescan a workspace, or consult changed deletion preferences here.
export function createJobQueue({ deleteOne, validate, CleanerError, undoMs }) {
  const plans = new Map()
  const jobs = new Map()
  const controllers = new Map()
  let chain = Promise.resolve()
  let closed = false

  function remember(plan) {
    if (!plan.targets.length) return plan
    const planId = randomUUID()
    const now = Date.now()
    for (const [id, p] of plans) if (p.expiresAt <= now) plans.delete(id)
    while (plans.size >= maxPlans) plans.delete(plans.keys().next().value)
    plans.set(planId, { ...structuredClone(plan), expiresAt: now + planLifetime })
    return { ...plan, planId }
  }

  function makeJob(plan, spec) {
    const createdAt = Date.now()
    return {
      id: randomUUID(), kind: plan.workspace ? 'workspace' : 'sessions',
      label: typeof spec.label === 'string' ? spec.label.slice(0, 200) : null,
      mode: plan.mode, includeSubagents: plan.includeSubagents, stopRunning: spec.stopRunning === true,
      status: 'queued', createdAt: new Date(createdAt).toISOString(), startedAt: null, finishedAt: null,
      undoUntil: plan.mode === 'recycle' ? createdAt + undoMs : null,
      totalTargets: plan.targets.length, totalSteps: plan.totalSessions, completedSteps: 0,
      deleted: [], deletedSubagents: [], failed: [], skipped: [],
      skippedPinnedCount: plan.skippedPinnedCount || 0, skippedRunning: [...(plan.skippedRunningIds || [])],
      freedBytes: 0, recycledBytes: 0, error: null,
    }
  }

  async function execute(job, plan, signal) {
    const parents = new Map(plan.targets.map(item => [item.sessionId, item]))
    const blocked = new Set()
    job.status = 'running'
    job.startedAt = new Date().toISOString()
    for (const item of [...plan.subagents, ...plan.targets]) {
      await yieldTurn()
      if (signal?.aborted) break
      const { sessionId, rootId } = item
      const isSubagent = !parents.has(sessionId)
      try {
        if (blocked.has(rootId)) throw new CleanerError(409, 'PLAN_CHANGED', '同组会话未能安全清理')
        if (isSubagent) await validate(parents.get(rootId), { checkParentLog: true })
        const result = await deleteOne(sessionId, {
          mode: job.mode, stopRunning: job.stopRunning && item.isRunning, item,
        })
        job.freedBytes += result.freedBytes || 0
        job.recycledBytes += result.recycledBytes || 0
        ;(isSubagent ? job.deletedSubagents : job.deleted).push(sessionId)
      } catch (err) {
        const detail = { sessionId, isSubagent, status: err.status || 500, code: err.code || 'DELETE_FAILED', message: err.message }
        if (err.code === 'PLAN_CHANGED' || (job.kind === 'workspace' && err.code === 'SESSION_ACTIVE')) {
          job.skipped.push(detail)
          if (err.code === 'SESSION_ACTIVE') job.skippedRunning.push(sessionId)
        } else job.failed.push(detail)
        blocked.add(rootId)
      }
      job.completedSteps++
    }
    job.status = signal?.aborted && job.completedSteps < job.totalSteps ? 'cancelled'
      : job.failed.length && !job.deleted.length && !job.deletedSubagents.length ? 'failed' : 'completed'
    job.error = job.failed[0]?.message || null
    job.finishedAt = new Date().toISOString()
    return { ...job, ok: !job.failed.length && !job.skipped.length && job.status === 'completed' }
  }

  async function run(job, plan, controller) {
    const { signal } = controller
    try {
      await yieldTurn()
      const delay = job.undoUntil - Date.now()
      if (!signal.aborted && delay > 0) await new Promise(resolve => {
        const timer = setTimeout(resolve, delay)
        signal.addEventListener('abort', () => { clearTimeout(timer); resolve() }, { once: true })
      })
      if (!signal.aborted) await execute(job, plan, signal)
    } catch (err) {
      job.error = err.message
      job.status = 'failed'
    } finally {
      job.finishedAt ??= new Date().toISOString()
      controllers.delete(job.id)
      const finished = [...jobs.values()].filter(it => !isActive(it))
      for (const old of finished.slice(0, -retainedJobs)) jobs.delete(old.id)
    }
  }

  async function enqueueDeleteJob(spec = {}) {
    const plan = plans.get(spec?.planId)
    if (closed || !plan || plan.expiresAt <= Date.now()) {
      throw new CleanerError(409, 'PREVIEW_REQUIRED', '预览不存在、已过期或已使用，请重新扫描')
    }
    if (spec.confirmed !== true || spec.confirmedCount !== plan.totalSessions ||
        (spec.stopRunning === true) !== plan.hasRunning ||
        ['sessionIds', 'sessionId', 'workspaceFilter', 'mode', 'includeSubagents'].some(key => key in spec)) {
      throw new CleanerError(409, 'CONFIRMATION_MISMATCH', '确认信息与预览不一致，请重新扫描')
    }
    plans.delete(spec.planId)
    const job = makeJob(plan, spec)
    const controller = new AbortController()
    jobs.set(job.id, job)
    controllers.set(job.id, controller)
    chain = chain.then(() => run(job, plan, controller))
    return structuredClone(job)
  }

  function cancelJob(id) {
    const job = jobs.get(id)
    if (!job) throw new CleanerError(404, 'UNKNOWN_JOB', '任务不存在')
    controllers.get(id)?.abort()
    if (job.status === 'queued') {
      job.status = 'cancelled'
      job.finishedAt = new Date().toISOString()
    }
    return structuredClone(job)
  }

  function listJobs(ids) {
    const selected = ids ? [...new Set(ids)].map(id => jobs.get(id)).filter(Boolean) : [...jobs.values()]
    return { jobs: structuredClone(selected), activeCount: selected.filter(isActive).length }
  }

  function close() {
    closed = true
    plans.clear()
    for (const id of controllers.keys()) cancelJob(id)
    return chain
  }

  return {
    remember, enqueueDeleteJob, cancelJob, listJobs, close,
    getJob: id => structuredClone(jobs.get(id) || null), waitForAllJobs: () => chain,
    // Internal synchronous API for callers that already own the target set.
    executeNow: (plan, spec) => execute(makeJob(plan, spec), plan),
  }
}
