// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { DEFAULT_PARAMS, type TaskAsyncJob, type TaskRecord } from '../types'
import * as db from '../lib/db'
import * as registry from '../providers/registry'
import { createDefaultFalProfile, createDefaultOpenAIProfile } from '../providers/profileConfig'
import { useStore } from '../store'
import { normalizeSettings } from '../store/settingsSchema'
import { clearAllTaskRecoveries, getTaskQueueCallbacks, pauseTaskForRecovery, stopTaskRequest, taskRequestControllers } from './asyncRecovery'

afterEach(() => {
  clearAllTaskRecoveries()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('后台任务回执写入后才显示关页提示', async () => {
  const task: TaskRecord = {
    id: 'background', prompt: 'example', params: DEFAULT_PARAMS, inputImageIds: [], outputImages: [],
    apiProvider: 'example', apiModel: 'original-model', status: 'running', createdAt: 1,
    elapsed: null, finishedAt: null, error: null,
  }
  useStore.setState({ tasks: [task] })
  let finishWrite!: (key: IDBValidKey) => void
  const write = new Promise<IDBValidKey>((resolve) => { finishWrite = resolve })
  const save = vi.spyOn(db, 'putTask').mockReturnValue(write)
  const toast = vi.spyOn(useStore.getState(), 'showToast')
  const controller = new AbortController()
  taskRequestControllers.set(task.id, controller)
  try {
    const enqueued = getTaskQueueCallbacks(task.id, controller).onCustomTaskEnqueued?.({ taskId: 'job_123', background: true })
    const asyncJob = { kind: 'custom', jobId: 'job_123', background: true, recoverable: false }
    expect(save).toHaveBeenCalledWith({ ...task, asyncJob })
    expect(toast).not.toHaveBeenCalled()
    expect(useStore.getState().tasks[0].asyncJob).toBeUndefined()
    finishWrite(task.id)
    await enqueued
    expect(useStore.getState().tasks[0].asyncJob).toEqual(asyncJob)
    expect(toast).toHaveBeenCalledOnce()
  } finally {
    stopTaskRequest(task.id)
  }
})

it.each(['fal', 'custom'] as const)('使用新旧 %s 回执恢复断线任务，持久化统一回执', async (kind) => {
  vi.useFakeTimers()
  const profile = kind === 'fal' ? createDefaultFalProfile() : createDefaultOpenAIProfile()
  const settings = normalizeSettings({ profiles: [profile], activeProfileId: profile.id })
  const job: TaskAsyncJob = kind === 'fal'
    ? { kind, jobId: 'example-fal', endpoint: 'example/queue', recoverable: false }
    : { kind, jobId: 'example-custom', recoverable: false }
  const task: TaskRecord = {
    id: 'example', prompt: 'example', params: DEFAULT_PARAMS, inputImageIds: [], outputImages: [],
    apiProvider: profile.provider, apiProfileId: profile.id, status: 'running', createdAt: 1, elapsed: null, finishedAt: null, error: null,
  }
  const legacy = kind === 'fal' ? { falRequestId: job.jobId, falEndpoint: job.endpoint } : { customTaskId: job.jobId }
  useStore.setState({ tasks: [task, { ...task, id: 'legacy', ...legacy }], settings })
  const save = vi.spyOn(db, 'putTask').mockResolvedValue('example')
  const poll = vi.spyOn(registry, 'pollProviderAsyncJob').mockResolvedValue({ images: [] })

  const controller = new AbortController()
  taskRequestControllers.set(task.id, controller)
  const callbacks = getTaskQueueCallbacks(task.id, controller)
  if (kind === 'fal') callbacks.onFalRequestEnqueued?.({ requestId: job.jobId, endpoint: job.endpoint! })
  else callbacks.onCustomTaskEnqueued?.({ taskId: job.jobId })
  expect(save.mock.lastCall![0].asyncJob).toEqual(job)
  stopTaskRequest(task.id)
  callbacks.onCustomTaskEnqueued?.({ taskId: 'stale' })
  expect(save).toHaveBeenCalledTimes(1)

  for (const record of useStore.getState().tasks) {
    expect(pauseTaskForRecovery(record, new TypeError('Failed to fetch'))).toBe(true)
    const saved = save.mock.lastCall![0]
    expect(saved).toMatchObject({ id: record.id, status: 'error', asyncJob: { ...job, recoverable: true } })
    expect(saved).not.toHaveProperty('falRequestId')
    expect(saved).not.toHaveProperty('customTaskId')
  }
  await vi.advanceTimersByTimeAsync(10_000)
  expect(poll).toHaveBeenCalledTimes(2)
  expect(poll).toHaveBeenCalledWith(settings, expect.objectContaining({ id: profile.id }),
    expect.objectContaining({ ...job, recoverable: true }), DEFAULT_PARAMS, expect.any(AbortSignal))
  for (const record of useStore.getState().tasks) {
    expect(record.status).toBe('done')
    expect(record.asyncJob).toEqual(job)
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ id: record.id, status: 'done', asyncJob: job }))
  }
})
