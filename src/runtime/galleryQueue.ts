import type { GalleryQueueJob, TaskRecord } from '../types'
import { getAllTasks } from '../lib/db'
import { useSettingsDataTransfer } from '../lib/dataProgress'
import { readGalleryQueue, writeGalleryQueue, type GalleryQueueState } from '../lib/galleryQueueStorage'
import { t } from '../lib/i18n'
import { applyGalleryQueueView, isRunningGalleryTask, activeBatch, genId, useStore } from '../store/state'

const WAKE_KEY = 'playground-gallery-queue'
const LEASE_MS = 60_000
const workerId = genId()
let runJob: ((job: GalleryQueueJob) => Promise<void>) | undefined
let snapshot: GalleryQueueState | undefined
let busy = false
let loading = false
let listening = false
let retryTimer: ReturnType<typeof setTimeout> | undefined
let updatingFromQueue = false

function reportQueueError(err: unknown) {
  console.error('任务队列保存或恢复失败', err)
  useStore.getState().showToast(t('galleryQueue.storageFailed'), 'error')
}

function publishQueue(next: GalleryQueueState, tasks?: TaskRecord[]) {
  if (snapshot && next.revision < snapshot.revision) return
  snapshot = next
  if (tasks || useStore.getState().galleryQueue !== next.jobs) applyGalleryQueueView(next.jobs, tasks)
}

function notifyTabs(state: GalleryQueueState) {
  if (typeof indexedDB === 'undefined' || typeof window === 'undefined') return
  try {
    window.localStorage.setItem(WAKE_KEY, `${workerId}:${state.revision}`)
  } catch (err) {
    console.warn('无法通知其他标签页更新任务队列', err)
  }
}

async function mutateQueue(change: (state: GalleryQueueState) => GalleryQueueState, notify = true) {
  const previous = snapshot?.revision
  const next = await writeGalleryQueue(change)
  publishQueue(next)
  if (notify && next.revision !== previous) notifyTabs(next)
  return next
}

async function refreshQueue() {
  const next = await readGalleryQueue()
  if (snapshot && next.revision === snapshot.revision) {
    if (useStore.getState().galleryQueue !== snapshot.jobs) publishQueue(snapshot)
    return
  }
  if (snapshot && next.revision < snapshot.revision) return
  const ids = new Set([...(snapshot?.jobs ?? []), ...next.jobs].flatMap((job) => Object.values(job.taskIds)))
  updatingFromQueue = true
  try {
    const stored = ids.size && !busy ? (await getAllTasks()).filter((task) => ids.has(task.id)) : undefined
    const tasks = stored && [...stored, ...useStore.getState().tasks.filter((task) => !ids.has(task.id))]
    publishQueue(next, tasks)
  } finally {
    updatingFromQueue = false
  }
}

function listenForQueueChanges() {
  if (listening) return
  listening = true
  if (typeof window !== 'undefined') {
    window.addEventListener('storage', (event) => {
      if (event.key === WAKE_KEY) void refreshQueue().then(wakeGalleryQueue).catch(reportQueueError)
    })
    window.addEventListener('focus', () => void refreshQueue().then(wakeGalleryQueue).catch(reportQueueError))
  }
  useStore.subscribe((state, previous) => {
    if (!previous.privacyMode && state.privacyMode) {
      const cutoff = state.privacyMode.startedAt
      void mutateQueue((queue) => ({
        ...queue,
        jobs: queue.jobs.filter((job) => job.running || job.queuedAt >= cutoff)
          .map((job) => queue.worker?.id === workerId && job.running && job.request.batchLimit && job.queuedAt < cutoff
            ? { ...job, stopped: true }
            : job),
      })).catch(reportQueueError)
    }
    if (state.tasks !== previous.tasks || state.batchProgress !== previous.batchProgress) wakeGalleryQueue()
  })
  useSettingsDataTransfer.subscribe((state, previous) => {
    if (previous.mode === 'clear' && !state.mode) wakeGalleryQueue()
  })
}

export function bindGalleryQueueRunner(run: (job: GalleryQueueJob) => Promise<void>) {
  runJob = run
}

export async function loadGalleryQueue() {
  loading = true
  listenForQueueChanges()
  try {
    await refreshQueue()
  } catch (err) {
    reportQueueError(err)
    throw err
  }
  return new Set((snapshot?.jobs ?? []).map((job) => job.id))
}

export function resumeGalleryQueue() {
  loading = false
  wakeGalleryQueue()
}

export async function updateGalleryJob(id: string, update: (job: GalleryQueueJob) => GalleryQueueJob) {
  return mutateQueue((state) => {
    if (state.worker?.id !== workerId || !state.jobs.some((job) => job.id === id)) return state
    return { ...state, jobs: state.jobs.map((job) => job.id === id ? update(job) : job) }
  })
}

export async function moveGalleryJob(id: string, move: -1 | 1 | { targetId: string; position: 'before' | 'after' }) {
  try {
    await mutateQueue((state) => {
      const cutoff = useStore.getState().privacyMode?.startedAt ?? -Infinity
      const canMove = (job: GalleryQueueJob) => !job.running && job.queuedAt >= cutoff
      const index = state.jobs.findIndex((job) => job.id === id && canMove(job))
      if (index < 0) return state
      const target = typeof move === 'number' ? index + move : state.jobs.findIndex((job) => job.id === move.targetId)
      if (!state.jobs[target] || !canMove(state.jobs[target]) || index === target) return state
      const position = typeof move === 'number' ? (move < 0 ? 'before' : 'after') : move.position
      const insertAt = target + Number(position === 'after') - Number(index < target)
      if (insertAt === index) return state
      const jobs = [...state.jobs]
      const [job] = jobs.splice(index, 1)
      jobs.splice(insertAt, 0, job)
      return { ...state, jobs }
    })
    wakeGalleryQueue()
  } catch (err) {
    reportQueueError(err)
  }
}

export async function clearGalleryQueue() {
  await mutateQueue((state) => state.jobs.length ? { ...state, jobs: [] } : state)
}

export async function deleteGalleryJob(id: string) {
  try {
    await mutateQueue((state) => {
      const cutoff = useStore.getState().privacyMode?.startedAt ?? -Infinity
      if (!state.jobs.some((job) => job.id === id && !job.running && job.queuedAt >= cutoff)) return state
      return { ...state, jobs: state.jobs.filter((job) => job.id !== id) }
    })
    wakeGalleryQueue()
  } catch (err) {
    reportQueueError(err)
  }
}

function otherGalleryWork() {
  return useSettingsDataTransfer.getState().mode === 'clear' || Boolean(activeBatch)
    || useStore.getState().tasks.some((task) => !task.galleryQueueJobId && isRunningGalleryTask(task))
}

export async function enqueueGalleryJob(job: GalleryQueueJob) {
  listenForQueueChanges()
  let duplicate = false
  let waiting = false
  try {
    await mutateQueue((state) => {
      const privacy = useStore.getState().privacyMode
      if (privacy && job.queuedAt < privacy.startedAt) return state
      const match = state.jobs.find((item) => (!privacy || item.queuedAt >= privacy.startedAt) && item.requestKey === job.requestKey)
      if (!match) {
        waiting = state.jobs.length > 0 || otherGalleryWork()
        return { ...state, jobs: [...state.jobs, job] }
      }
      duplicate = true
      const retrySourceId = job.retrySourceIds?.[0]
      if (!retrySourceId || match.retrySourceIds?.includes(retrySourceId)) return state
      const updated = { ...match, retrySourceIds: [...(match.retrySourceIds ?? []), retrySourceId] }
      return { ...state, jobs: state.jobs.map((item) => item.id === match.id ? updated : item) }
    })
  } catch (err) {
    reportQueueError(err)
    return false
  }
  const state = useStore.getState()
  if (duplicate) state.showToast(t('galleryQueue.alreadyQueued'), 'info')
  else if (waiting) state.showToast(t('galleryQueue.addedToQueue'), 'success')
  return !duplicate && state.galleryQueue.some((item) => item.id === job.id)
}

export function getGalleryJob(id: string) {
  return snapshot?.jobs.find((job) => job.id === id)
}

export function stopQueuedGalleryBatch(id: string) {
  void updateGalleryJob(id, (job) => ({ ...job, stopped: true })).catch(reportQueueError)
}

export function waitForGalleryJob(id: string, untilStarted = false): Promise<string[]> {
  return new Promise((resolve) => {
    let taskIds: string[] = []
    const check = (jobs: GalleryQueueJob[]) => {
      const job = jobs.find((item) => item.id === id)
      if (job) taskIds = Object.values(job.taskIds).filter((id): id is string => Boolean(id))
      return !job || (untilStarted && taskIds.length > 0)
    }
    if (check(useStore.getState().galleryQueue)) {
      resolve(taskIds)
      return
    }
    const unsubscribe = useStore.subscribe((state) => {
      if (!check(state.galleryQueue)) return
      unsubscribe()
      resolve(taskIds)
    })
  })
}

async function drainQueue(exclusive: boolean) {
  const claimed = await mutateQueue((state) => {
    if (!state.jobs.length || (!exclusive && state.worker && state.worker.id !== workerId && state.worker.expiresAt > Date.now())) return state
    return { ...state, worker: { id: workerId, expiresAt: Date.now() + LEASE_MS } }
  }, false)
  if (claimed.worker?.id !== workerId) return
  const heartbeat = setInterval(() => {
    void mutateQueue((state) => state.worker?.id === workerId
      ? { ...state, worker: { id: workerId, expiresAt: Date.now() + LEASE_MS } }
      : state, false).catch(reportQueueError)
  }, LEASE_MS / 6)
  try {
    while (!otherGalleryWork()) {
      let selected: GalleryQueueJob | undefined
      await mutateQueue((state) => {
        if (state.worker?.id !== workerId || !state.jobs.length) return state
        const job = state.jobs.find((item) => item.running) ?? state.jobs[0]
        selected = job
        return job.running ? state : { ...state, jobs: state.jobs.map((item) => item === job ? { ...item, running: true } : item) }
      })
      if (!selected || !runJob) break
      await runJob(selected)
      const id = selected.id
      await mutateQueue((state) => state.worker?.id === workerId
        ? { ...state, jobs: state.jobs.filter((item) => item.id !== id) }
        : state)
    }
  } finally {
    clearInterval(heartbeat)
    await mutateQueue((state) => state.worker?.id === workerId ? { ...state, worker: null } : state)
  }
}

export function wakeGalleryQueue() {
  if (busy || loading || updatingFromQueue || !runJob || otherGalleryWork() || !useStore.getState().galleryQueue.length) return
  clearTimeout(retryTimer)
  busy = true
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined
  const work = locks && typeof indexedDB !== 'undefined'
    ? locks.request(WAKE_KEY, { ifAvailable: true }, (lock) => lock ? drainQueue(true) : undefined)
    : drainQueue(false)
  void work.catch(reportQueueError).finally(() => {
    busy = false
    if (!useStore.getState().galleryQueue.length || otherGalleryWork()) return
    retryTimer = setTimeout(() => void refreshQueue().then(wakeGalleryQueue).catch(reportQueueError), 1000)
  })
}
