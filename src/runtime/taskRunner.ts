import type { ApiProfile, AppSettings, GalleryQueueJob, InputImage, TaskRecord } from '../types'
import { createSettingsForApiProfile, getActiveApiProfile, normalizeSettings } from '../store/settingsSchema'
import { getCustomProviderDefinition, getProfileById, splitModelList, validateApiProfile } from '../providers/profileConfig'
import { isPresetConfigOnlyEnabled, isPresetProfile } from '../lib/presetConfig'
import { remapImageMentionsForOrder, replaceImageMentionsForApi } from '../lib/promptImageMentions'
import { storeImage } from '../lib/db'
import { callImageApi } from '../providers/registry'
import { IMAGE_FETCH_CORS_HINT } from '../providers/imagePipeline'
import { resolveImageSpec, prepareImageRequest, usesResponsesApi } from '../domain/image'
import { getImageProfileUnsupportedReason } from '../lib/modelSupportHelpers'
import { validateMaskMatchesImage } from '../lib/canvasImage'
import { getInputImageUrls, persistTaskInputImages, toReferenceImage } from '../lib/inputImages'
import { orderInputImagesForMask } from '../lib/mask'
import { runWithConcurrency, splitBatchPrompts } from '../lib/batchPrompts'
import { cacheImage, deleteCachedImage, ensureImageCached } from '../lib/imageCache'
import { syncActiveInputDraft } from '../lib/inputDraftState'
import { getNewTaskFavoritePatch, getTaskFavoriteCollectionIds } from '../lib/favoriteState'
import { createRunningTask, createTaskErrorPatch, createTaskDonePatch, getTaskAsyncJob, getTaskLifecycle, isTaskActive } from '../lib/taskState'
import { useStore, genId, orderImagesWithMaskFirst, isAgentTask, isRunningGalleryTask, activeBatch, beginBatch, endBatch, type AppState } from '../store/state'
import { putTask } from '../store/persistence'
import {
  getTaskApiProfile, getTaskApiProfileName, updateTaskInStore, showCodexCliPrompt,
  createOpenAITimeoutError, type TimeoutStreamingHintProfile, getApiRequestNetworkErrorHint, getRawErrorPayload,
  isTaskHiddenByPrivacyMode, showTaskFailureNotification, showTaskCompletionNotification, storeGalleryResult,
  persistTaskStreamPartialImage, deleteUnreferencedImageIds,
} from '../store/helpers'
import { taskExecutions, taskRequestControllers, getTaskQueueCallbacks, stopTaskRequest, pauseTaskForRecovery } from './asyncRecovery'
import { t, translateMessage } from '../lib/i18n'

let galleryQueueTail: Promise<unknown> = Promise.resolve()

function updateGalleryJob(id: string, update: (job: GalleryQueueJob) => GalleryQueueJob) {
  useStore.setState((state) => ({ galleryQueue: state.galleryQueue.map((job) => job.id === id ? update(job) : job) }))
}

function enqueueGalleryJob(
  job: GalleryQueueJob,
  run: (waitForTurn: () => Promise<boolean>, isCanceled: () => boolean) => Promise<string[]>,
) {
  const previous = galleryQueueTail
  const isCanceled = () => !useStore.getState().galleryQueue.some((item) => item.id === job.id)
  const galleryIsBusy = () => Boolean(activeBatch) || useStore.getState().tasks.some(isRunningGalleryTask)
  const waitForTurn = async () => {
    const state = useStore.getState()
    if (!isCanceled() && (state.galleryQueue[0]?.id !== job.id || galleryIsBusy())) {
      state.showToast(t('已加入任务队列', 'Added to queue'), 'success')
    }
    await previous
    if (galleryIsBusy() && !isCanceled()) {
      await new Promise<void>((resolve) => {
        const unsubscribe = useStore.subscribe(() => {
          if (galleryIsBusy() && !isCanceled()) return
          unsubscribe()
          resolve()
        })
      })
    }
    if (isCanceled()) return false
    updateGalleryJob(job.id, (item) => ({ ...item, running: true }))
    return true
  }

  const started = Promise.resolve().then(() => run(waitForTurn, isCanceled))
  const finished = started.then(async (taskIds) => {
    await Promise.all(taskIds.map((id) => waitForTaskSettled(id, isCanceled)))
    return taskIds
  }).finally(() => {
    useStore.setState((state) => ({ galleryQueue: state.galleryQueue.filter((item) => item.id !== job.id) }))
  })
  // 准备失败的任务提前出队，后续任务仍须等前面的请求结束
  galleryQueueTail = Promise.allSettled([previous, finished]).then(() => undefined)
  useStore.setState((state) => ({ galleryQueue: [...state.galleryQueue, job] }))
  return { started, finished }
}

const syncTaskWatchdogTimers = new Map<string, ReturnType<typeof setTimeout>>()

function isRunningSyncTask(task: TaskRecord) {
  return task.status === 'running' && (task.apiProvider ?? 'openai') !== 'fal' && !getTaskAsyncJob(task)
}

function clearSyncTaskWatchdogTimer(taskId: string) {
  const timer = syncTaskWatchdogTimers.get(taskId)
  clearTimeout(timer)
  syncTaskWatchdogTimers.delete(taskId)
}

export function clearTaskExecution(taskId: string) {
  clearSyncTaskWatchdogTimer(taskId)
  stopTaskRequest(taskId)
  activeBatch?.taskIds.delete(taskId)
}

function failSyncTaskIfStillRunning(taskId: string, error: string, now = Date.now()) {
  const task = useStore.getState().tasks.find((item) => item.id === taskId)
  if (!task || !isRunningSyncTask(task)) return false

  updateTaskInStore(taskId, {
    ...createTaskErrorPatch(task, error, now),
    elapsed: Math.max(0, now - (task.startedAt ?? task.createdAt)),
  })
  showTaskFailureNotification(task)
  return true
}

function scheduleSyncTaskWatchdog(taskId: string, timeoutSeconds: number, profile?: TimeoutStreamingHintProfile | null) {
  clearSyncTaskWatchdogTimer(taskId)
  const task = useStore.getState().tasks.find((item) => item.id === taskId)
  if (!task || !isRunningSyncTask(task)) return

  const timeoutMs = Math.max(0, timeoutSeconds * 1000)
  const remainingMs = Math.max(0, timeoutMs - (Date.now() - (task.startedAt ?? task.createdAt)))
  const timer = setTimeout(() => {
    syncTaskWatchdogTimers.delete(taskId)
    const failed = failSyncTaskIfStillRunning(taskId, createOpenAITimeoutError(timeoutSeconds, profile))
    if (failed && !isTaskHiddenByPrivacyMode(task)) useStore.getState().showToast('任务请求超时', 'error')
  }, remainingMs)
  syncTaskWatchdogTimers.set(taskId, timer)
}

function createMissingReusedProfileDialog(
  reusedProfileName: string | null | undefined,
  currentProfileName: string,
  onConfirm: () => void,
) {
  return {
    title: t('找不到 API 配置', 'API configuration unavailable'),
    message: t('找不到复用任务所使用的 API 配置「{0}」，要使用当前的 API 配置「{1}」提交任务吗？', 'The reused task’s API configuration “{0}” is missing. Submit using the current configuration “{1}”?', reusedProfileName || t('未知配置', 'Unknown configuration'), currentProfileName),
    confirmText: t('使用当前配置提交', 'Submit with current configuration'),
    cancelText: t('放弃提交', 'Cancel submission'),
    action: onConfirm,
  }
}

export interface SubmitInput {
  settings: AppSettings
  prepared: ReturnType<typeof resolveImageSpec>
  prompts: string[]
  inputImages: InputImage[]
  inputImageUrls: (string | null)[]
}

type SubmitOptions = {
  allowFullMask?: boolean
  useCurrentApiProfileWhenReusedMissing?: boolean
  input?: SubmitInput
  queue?: boolean
}

/** 提交新任务，返回已开始的任务 id；排队或批量提交时等待任务结束 */
export function submitTask(options: SubmitOptions = {}): Promise<string[]> {
  return submitTaskFromState(useStore.getState(), options)
}

async function submitTaskFromState(state: AppState, options: SubmitOptions): Promise<string[]> {
  const { showToast, setConfirmDialog } = state
  const input = options.input
  const settings = input?.settings ?? state.settings
  const prompt = input ? input.prompts[0] ?? '' : state.prompt
  const inputImages = input?.inputImages ?? state.inputImages
  const maskDraft = input ? null : state.maskDraft
  const { reusedTaskApiProfileId, reusedTaskApiProfileName, reusedTaskApiProfileMissing, reusedTaskApiModel } = input
    ? { reusedTaskApiProfileId: null, reusedTaskApiProfileName: null, reusedTaskApiProfileMissing: false, reusedTaskApiModel: null }
    : state

  const normalizedSettings = input?.settings ?? normalizeSettings(settings)
  let activeProfile = getActiveApiProfile(settings)
  if (normalizedSettings.reuseTaskApiProfileTemporarily && (reusedTaskApiProfileId || reusedTaskApiProfileMissing)) {
    const reusedProfile = getProfileById(normalizedSettings, reusedTaskApiProfileId, reusedTaskApiModel)
    if (!reusedProfile) {
      if (options.useCurrentApiProfileWhenReusedMissing) {
        useStore.getState().setReusedTaskApiProfile(null)
      } else {
        setConfirmDialog(createMissingReusedProfileDialog(
          reusedTaskApiProfileName,
          activeProfile.name,
          () => {
            void submitTaskFromState(state, { ...options, useCurrentApiProfileWhenReusedMissing: true })
          },
        ))
        return []
      }
    } else {
      activeProfile = reusedProfile
    }
  }

  const customProvider = getCustomProviderDefinition(normalizedSettings, activeProfile.provider)
  const profileError = validateApiProfile(activeProfile, customProvider)
  if (profileError) {
    showToast(t('请先完善请求 API 配置：{0}', 'Complete the API configuration first: {0}', translateMessage(profileError)), 'error')
    useStore.getState().setShowSettings(true)
    return []
  }

  const unsupportedReason = getImageProfileUnsupportedReason(activeProfile, { customProvider })
  if (unsupportedReason) {
    showToast(unsupportedReason, 'error')
    return []
  }

  if (!prompt.trim()) {
    showToast('请输入提示词', 'error')
    return []
  }

  let orderedInputImages = inputImages
  if (maskDraft) {
    try {
      orderedInputImages = orderInputImagesForMask(inputImages, maskDraft.targetImageId)
    } catch (err) {
      state.clearMaskDraft()
      showToast(err instanceof Error ? err.message : String(err), 'error')
      return []
    }
  }
  const inputImageUrls = input?.inputImageUrls ?? getInputImageUrls(orderedInputImages, state.imageSourceUrls)
  const requestSettings = createSettingsForApiProfile(normalizedSettings, activeProfile)
  const prepared = input?.prepared ?? resolveImageSpec(requestSettings, activeProfile, state.params, {
    inputImageCount: orderedInputImages.length, inputImageUrls, hasMask: Boolean(maskDraft), formatPolicy: 'draft',
  })
  if (prepared.error) {
    showToast(prepared.error, 'error')
    return []
  }

  const batchPrompts = input && input.prompts.length > 1
    ? input.prompts
    : normalizedSettings.showBatchPrompt && normalizedSettings.batchPromptEnabled ? splitBatchPrompts(prompt) : []
  const queue = options.queue && !input
  if (!queue && useStore.getState().batchProgress) {
    showToast(t('批量任务进行中，请等待完成或停止后再提交', 'Wait for the current batch to finish or stop it before submitting'), 'error')
    return []
  }

  const job: GalleryQueueJob | null = queue ? {
    id: genId(),
    prompts: batchPrompts.length ? batchPrompts : [prompt.trim()],
    model: activeProfile.model,
    inputImages: orderedInputImages,
    taskIds: {},
    imageIds: orderedInputImages.flatMap((image) => image.markupImageId ? [image.id, image.markupImageId] : [image.id]),
    privacyModeEpoch: state.privacyModeEpoch,
    running: false,
  } : null
  const run = async (waitForTurn?: () => Promise<boolean>, isCanceled = () => false) => {
    // 直接调用的批量提交在准备图片前占位，画廊批量在轮到该任务时占位
    let batchId = !job && batchPrompts.length ? beginBatch(batchPrompts.length) : null
    try {
      let maskImageId: string | null = null
      let maskTargetImageId: string | null = null
      if (maskDraft) {
        const coverage = await validateMaskMatchesImage(maskDraft.maskDataUrl, orderedInputImages[0].dataUrl)
        if (isCanceled()) return []
        if (coverage === 'full' && !options.allowFullMask) {
          setConfirmDialog({
            title: t('确认编辑整张图片？', 'Edit the entire image?'),
            message: t('当前遮罩覆盖了整张图片，提交后可能会重绘全部内容。是否继续？', 'The mask covers the entire image. Continuing may regenerate all of it. Continue?'),
            confirmText: t('继续提交', 'Continue'),
            tone: 'warning',
            action: () => {
              void submitTaskFromState(state, { ...options, allowFullMask: true })
            },
          })
          return []
        }
        maskImageId = await storeImage(maskDraft.maskDataUrl, 'mask')
        cacheImage(maskImageId, maskDraft.maskDataUrl)
        maskTargetImageId = maskDraft.targetImageId
      }

      let taskInputImages: InputImage[]
      try {
        taskInputImages = await persistTaskInputImages(orderedInputImages, true)
      } catch (err) {
        console.error('保存参考图失败', err)
        throw new Error(t('保存参考图失败：{0}', 'Could not save reference image: {0}', err instanceof Error ? err.message : String(err)))
      }
      if (isCanceled() || (batchId && batchId !== activeBatch?.id)) return []

      if (!input) {
        const current = useStore.getState()
        // 保存图片期间可能已切换输入框或开始编辑下一条任务
        if (current.appMode === state.appMode && current.privacyModeEpoch === state.privacyModeEpoch
          && current.prompt === state.prompt && current.inputImages === state.inputImages
          && current.maskDraft === state.maskDraft && current.params === state.params && current.settings === state.settings) {
          if (Object.keys(prepared.draftChanges).length) current.setParams(prepared.draftChanges)
          if (settings.clearInputAfterSubmit) {
            current.setPrompt('')
            current.clearInputImages()
          }
          current.setReusedTaskApiProfile(null)
        }
      }

      if (job && waitForTurn) {
        updateGalleryJob(job.id, (item) => ({
          ...item,
          imageIds: [...item.imageIds, ...taskInputImages.map((image) => image.id), ...(maskImageId ? [maskImageId] : [])],
        }))
        if (!await waitForTurn()) return []
        if (batchPrompts.length) batchId = beginBatch(batchPrompts.length)
      }

      // 命令行提交与当前界面无关，不加入收藏夹
      const saveToFavorite = !input && normalizedSettings.saveTasksToActiveFavoriteCollection
      const taskIds: string[] = []
      const startTask = async (taskPrompt: string, idx = 0) => {
        // 按点击提交时所在的收藏夹页决定；创建时该收藏夹已被删除则加入默认收藏夹
        const favoritePatch = saveToFavorite
          ? getNewTaskFavoritePatch({
            filterFavorite: state.filterFavorite,
            activeFavoriteCollectionId: state.activeFavoriteCollectionId,
            favoriteCollections: useStore.getState().favoriteCollections,
            defaultFavoriteCollectionId: useStore.getState().defaultFavoriteCollectionId,
          })
          : null
        const task = createRunningTask(activeProfile, prepared, {
          id: genId(),
          prompt: taskPrompt,
          createdAt: Date.now(),
          inputImageIds: taskInputImages.map((i) => i.id),
          maskTargetImageId,
          maskImageId,
          markupImageId: taskInputImages[0]?.markupImageId ?? null,
          ...favoritePatch,
        })

        useStore.getState().setTasks([task, ...useStore.getState().tasks])
        if (job) {
          updateGalleryJob(job.id, (item) => ({ ...item, taskIds: { ...item.taskIds, [idx]: task.id } }))
        }
        try {
          await putTask(task)
        } catch (err) {
          useStore.setState((current) => ({ tasks: current.tasks.filter((item) => item.id !== task.id) }))
          throw err
        }
        if (activeBatch && activeBatch.id === batchId) activeBatch.taskIds.add(task.id)
        taskIds.push(task.id)
        void executeTask(task.id, activeProfile, requestSettings, prepared, inputImageUrls)
        return task.id
      }

      if (batchId) {
        showToast(t('已开始批量提交 {0} 条提示词', 'Submitting a batch of {0} prompts', batchPrompts.length), 'success')
        const limit = normalizedSettings.batchPromptMode === 'queue'
          ? 1
          : normalizedSettings.batchPromptConcurrencyLimited ? normalizedSettings.batchPromptConcurrency : batchPrompts.length
        await runBatchPrompts(batchId, batchPrompts, limit, startTask)
      } else {
        await startTask(prompt.trim())
        showToast(t('任务已提交', 'Task submitted'), 'success')
      }
      return taskIds
    } catch (err) {
      if (!isCanceled()) showToast(err instanceof Error ? err.message : String(err), 'error')
      return []
    } finally {
      endBatch(batchId)
    }
  }

  return job ? enqueueGalleryJob(job, run).finished : run()
}

export function waitForTaskSettled(taskId: string, batchStopped?: () => boolean) {
  const isSettled = (tasks: TaskRecord[]) => {
    const task = tasks.find((item) => item.id === taskId)
    if (!task || batchStopped?.()) return true
    // 批量提交在断线时释放并发名额，命令行继续等待最终图片。
    return batchStopped ? task.status !== 'running' : !isTaskActive(task)
  }
  return new Promise<void>((resolve) => {
    if (isSettled(useStore.getState().tasks)) {
      resolve()
      return
    }
    const unsubscribe = useStore.subscribe((state) => {
      if (!isSettled(state.tasks)) return
      unsubscribe()
      resolve()
    })
  })
}

async function runBatchPrompts(batchId: symbol, prompts: string[], limit: number, startTask: (taskPrompt: string, idx: number) => Promise<string>) {
  const isStopped = () => batchId !== activeBatch?.id
  const total = prompts.length
  let started = 0
  let finished = 0
  const submittedIds = new Set<string>()
  await runWithConcurrency(prompts, limit, async (taskPrompt, idx) => {
    started += 1
    useStore.getState().setBatchProgress({ total, started, finished })
    try {
      const taskId = await startTask(taskPrompt, idx)
      submittedIds.add(taskId)
      await waitForTaskSettled(taskId, isStopped)
    } catch (err) {
      console.error('批量提交任务失败', err)
    }
    finished += 1
    if (!isStopped()) useStore.getState().setBatchProgress({ total, started, finished })
  }, isStopped)
  if (isStopped()) return

  endBatch(batchId)
  const submitted = useStore.getState().tasks.filter((task) => submittedIds.has(task.id))
  const phases = submitted.map((task) => getTaskLifecycle(task))
  const remoteCount = submitted.reduce((count, task) => count + (task.remoteOutputs?.length ?? 0), 0)
  const pending = phases.filter((phase) => phase === 'recovering' || phase === 'running').length
  const succeeded = phases.filter((phase) => phase === 'done').length
  const failed = total - submittedIds.size + phases.filter((phase) => phase === 'error').length
  const deleted = submittedIds.size - phases.length
  const title = pending ? t('批量提交结束', 'Batch submitted') : t('批量生成完成', 'Batch complete')
  const counts = [t('成功 {0} 条', '{0} succeeded', succeeded), failed && t('失败 {0} 条', '{0} failed', failed), pending && t('待恢复 {0} 条', '{0} pending recovery', pending), deleted && t('已删除 {0} 条', '{0} deleted', deleted)]
  const partialFailure = submitted.some((task) => task.outputErrors?.length)
  const summary = succeeded === total
    ? t('{0}，{1}', '{0}: {1}', title, partialFailure ? t('部分失败', 'Partially failed') : t('共 {0} 条', '{0} total', total))
    : t('{0}：{1}', '{0}: {1}', title, counts.filter(Boolean).join(t('，', ', ')))
  const message = remoteCount ? t('{0}，其中 {1} 张图片未下载', '{0}, {1} images could not be downloaded', summary, remoteCount) : summary
  useStore.getState().showToast(message, failed ? 'error' : remoteCount || partialFailure ? 'warning' : pending || deleted ? 'info' : 'success')
  showTaskCompletionNotification(title, t('{0}。', '{0}.', message))
}

/** 停止批量提交：立即结束批量状态，不再启动剩余提示词，已开始的任务继续执行 */
export function stopBatchPrompts() {
  const progress = useStore.getState().batchProgress
  if (!progress) return
  endBatch()
  useStore.getState().showToast(t('已停止批量提交，共提交 {0} / {1} 条，已开始的任务会继续完成', 'Batch stopped after submitting {0} of {1} prompts. Started tasks will finish.', progress.started, progress.total), 'info')
}

async function executeTask(taskId: string, activeProfile: ApiProfile, requestSettings: AppSettings, prepared: ReturnType<typeof prepareImageRequest>, inputImageUrls: (string | null)[]) {
  const task = useStore.getState().tasks.find((t) => t.id === taskId)
  if (!task) return
  const execution = Symbol(taskId)
  taskExecutions.set(taskId, execution)
  const requestController = new AbortController()
  taskRequestControllers.set(taskId, requestController)
  const taskProvider = activeProfile.provider
  if (taskProvider !== 'fal' && !prepared.output.request?.submit.taskIdPath && !prepared.output.concurrent) {
    scheduleSyncTaskWatchdog(taskId, activeProfile.timeout, activeProfile)
  }

  try {
    const inputDataUrls: string[] = []
    for (const imgId of task.inputImageIds) {
      const dataUrl = await ensureImageCached(imgId)
      if (!dataUrl) throw new Error('输入图片已不存在')
      inputDataUrls.push(dataUrl)
    }
    let maskDataUrl: string | undefined
    if (task.maskImageId) {
      maskDataUrl = await ensureImageCached(task.maskImageId)
      if (!maskDataUrl) throw new Error('遮罩图片已不存在')
    }
    const markupDataUrl = task.markupImageId ? await ensureImageCached(task.markupImageId) : undefined
    if (task.markupImageId && !markupDataUrl) throw new Error('标注图片已不存在')

    const requestPrompt = task.transparentOutput && task.transparentPrompt
      ? task.transparentPrompt
      : task.prompt

    const result = await callImageApi({
      settings: requestSettings,
      prepared,
      signal: requestController.signal,
      prompt: replaceImageMentionsForApi(requestPrompt, inputDataUrls.length),
      params: task.params,
      nativeTransparentBackground: task.params.transparent_output && !task.transparentOutput,
      inputImageDataUrls: inputDataUrls,
      inputImageUrls,
      maskDataUrl,
      markupDataUrl,
      agent: task.sourceMode === 'agent',
      onResultReceived: () => {
        if (taskExecutions.get(taskId) === execution) clearSyncTaskWatchdogTimer(taskId)
      },
      onPromptHintsPrepared: (promptHints) => {
        if (taskExecutions.get(taskId) !== execution) return
        updateTaskInStore(taskId, { promptHints })
      },
      ...getTaskQueueCallbacks(taskId, requestController),
      onPartialImage: (partial) => {
        if (taskExecutions.get(taskId) !== execution) return
        useStore.getState().setTaskStreamPreview(taskId, partial.image, partial.requestIndex)
        void persistTaskStreamPartialImage(taskId, partial.image, () => taskExecutions.get(taskId) === execution)
      },
    })

    const latestBeforeSuccess = useStore.getState().tasks.find((t) => t.id === taskId)
    if (taskExecutions.get(taskId) !== execution) return
    if (!latestBeforeSuccess || latestBeforeSuccess.status !== 'running') {
      useStore.getState().setTaskStreamPreview(taskId)
      return
    }

    const fields = await storeGalleryResult(latestBeforeSuccess, activeProfile, result)
    if (taskExecutions.get(taskId) === execution && usesResponsesApi(activeProfile) && !activeProfile.codexCli) {
      const returnedPrompts = [...(result.revisedPrompts ?? []), ...(fields.remoteOutputs ?? []).map((output) => output.revisedPrompt)]
      if (returnedPrompts.some((prompt) => prompt?.trim() && prompt.trim() !== requestPrompt.trim())) {
        showCodexCliPrompt()
      } else if (!returnedPrompts.some((prompt) => prompt?.trim())) {
        showCodexCliPrompt(false, t('接口没有返回官方 API 会返回的部分信息', 'The provider omitted some response details normally returned by the official API'))
      }
    }

    const latestBeforeUpdate = useStore.getState().tasks.find((t) => t.id === taskId)
    if (taskExecutions.get(taskId) !== execution || !latestBeforeUpdate || latestBeforeUpdate.status !== 'running') {
      if (taskExecutions.get(taskId) === execution) useStore.getState().setTaskStreamPreview(taskId)
      await deleteUnreferencedImageIds([...fields.outputImages, ...(fields.transparentOriginalImages ?? [])])
      return
    }
    const partialImageIdsToClean = latestBeforeUpdate.streamPartialImageIds || []
    clearSyncTaskWatchdogTimer(taskId)
    useStore.getState().setTaskStreamPreview(taskId)
    updateTaskInStore(taskId, {
      ...fields,
      ...createTaskDonePatch(latestBeforeUpdate, Date.now()),
    })
    void deleteUnreferencedImageIds(partialImageIdsToClean)

    const failedCount = result.failedRequests?.length ?? 0
    const remoteCount = result.remoteOutputs?.length ?? 0
    const count = fields.outputImages.length + remoteCount
    const completionMessage = (failedCount ? t('生成完成，部分失败', 'Generation finished with some failures') : t('生成完成，共 {0} 张图片', count === 1 ? 'Generation complete ({0} image)' : 'Generation complete ({0} images)', count))
      + (remoteCount ? t('，其中 {0} 张未下载', ', {0} could not be downloaded', remoteCount) : '')
    // 批量任务只在整批结束时统一提示
    if (!activeBatch?.taskIds.has(taskId) && !isTaskHiddenByPrivacyMode(task)) {
      useStore.getState().showToast(completionMessage, failedCount || remoteCount ? 'warning' : 'success')
      if (!isAgentTask(task)) showTaskCompletionNotification(t('图像生成完成', 'Image generation complete'), t('{0}。', '{0}.', completionMessage))
    }
    const currentMask = useStore.getState().maskDraft
    if (
      maskDataUrl &&
      currentMask &&
      currentMask.targetImageId === task.maskTargetImageId &&
      currentMask.maskDataUrl === maskDataUrl
    ) {
      useStore.getState().clearMaskDraft()
    }
  } catch (err) {
    if (taskExecutions.get(taskId) !== execution) return
    clearSyncTaskWatchdogTimer(taskId)
    const latestTask = useStore.getState().tasks.find((t) => t.id === taskId)
    if (!latestTask || latestTask.status !== 'running') return
    if (pauseTaskForRecovery(latestTask, err)) return
    useStore.getState().setTaskStreamPreview(taskId)
    let errorMessage = err instanceof Error ? err.message : String(err)
    const networkErrorHint = getApiRequestNetworkErrorHint(err, latestTask.startedAt ?? latestTask.createdAt, activeProfile.apiProxy, activeProfile)
    if (networkErrorHint && !errorMessage.includes(IMAGE_FETCH_CORS_HINT)) {
      errorMessage += `\n${networkErrorHint}`
    }
    updateTaskInStore(taskId, {
      ...createTaskErrorPatch(latestTask, errorMessage, Date.now()),
      ...getRawErrorPayload(err),
    })
    // 批量任务不自动打开失败详情，避免连续弹窗打断
    if (!activeBatch?.taskIds.has(taskId) && !isTaskHiddenByPrivacyMode(task)) useStore.getState().setDetailTaskId(taskId)
    showTaskFailureNotification(task)
  } finally {
    if (taskRequestControllers.get(taskId) === requestController) taskRequestControllers.delete(taskId)
    if (taskExecutions.get(taskId) === execution) taskExecutions.delete(taskId)
    // 释放输入图片的内存缓存（已持久化到 IndexedDB，后续按需从 DB 加载）
    if (!taskExecutions.has(taskId)) {
      for (const imgId of task.inputImageIds) deleteCachedImage(imgId)
    }
  }
}

/** 按重试方式新建任务或覆盖原任务；Agent 对话中的任务始终新建 */
export async function retryTask(task: TaskRecord) {
  const state = useStore.getState()
  const { settings, tasks } = state
  const source = tasks.find((item) => item.id === task.id)
  if (!source || isTaskActive(source)) return
  const activeProfile = getActiveApiProfile(settings)
  const inputImageUrls = source.inputImageIds.map((id, idx) => idx === 0 && source.markupImageId ? null : state.imageSourceUrls[id] ?? null)
  const prepared = resolveImageSpec(settings, activeProfile, { ...source.params, ...source.searchPreferences }, {
    inputImageCount: source.inputImageIds.length, hasMask: Boolean(source.maskImageId), formatPolicy: 'retry', explicitParams: {},
    inputImageUrls,
  })
  if (prepared.error) {
    state.showToast(prepared.error, 'error')
    return
  }
  const overwrite = !isAgentTask(source) && (
    settings.retryMode === 'overwriteAll' || (settings.retryMode === 'overwriteFailed' && source.status === 'error')
  )
  if (overwrite && state.galleryQueue.some((job) => job.overwriteTaskId === source.id)) return
  const job: GalleryQueueJob = {
    id: genId(),
    prompts: [source.prompt],
    model: activeProfile.model,
    inputImages: [],
    taskIds: {},
    imageIds: [...source.inputImageIds, ...[source.markupImageId, source.maskImageId].filter((id): id is string => Boolean(id))],
    ...(overwrite ? { overwriteTaskId: source.id } : {}),
    privacyModeEpoch: state.privacyModeEpoch,
    running: false,
  }
  const { started } = enqueueGalleryJob(job, async (waitForTurn, isCanceled) => {
    try {
      if (isCanceled()) return []
      if (source.inputImageIds.length) {
        const images = await Promise.all(source.inputImageIds.map(async (id, idx) => {
          const dataUrl = await ensureImageCached(id).catch((err) => console.warn('读取参考图失败', err))
          const markupImageId = idx === 0 ? source.markupImageId : null
          return dataUrl ? { id, dataUrl, ...(markupImageId ? { markupImageId } : {}) } : null
        }))
        updateGalleryJob(job.id, (item) => ({ ...item, inputImages: images.filter((image) => image !== null) }))
      }
      if (!await waitForTurn()) return []

      const current = useStore.getState()
      const original = current.tasks.find((item) => item.id === source.id)
      if (!original || isTaskActive(original)) return []
      const taskId = overwrite ? original.id : genId()
      const startedAt = Date.now()
      const favoritePatch = !overwrite && settings.saveTasksToActiveFavoriteCollection && state.appMode === 'gallery'
        ? getNewTaskFavoritePatch({
          filterFavorite: state.filterFavorite,
          activeFavoriteCollectionId: state.activeFavoriteCollectionId,
          favoriteCollections: current.favoriteCollections,
          defaultFavoriteCollectionId: current.defaultFavoriteCollectionId,
        }, getTaskFavoriteCollectionIds(original, current.defaultFavoriteCollectionId))
        : null
      const newTask = createRunningTask(activeProfile, prepared, {
        id: taskId,
        prompt: source.prompt,
        createdAt: overwrite ? original.createdAt : startedAt,
        startedAt,
        inputImageIds: [...source.inputImageIds],
        maskTargetImageId: source.maskTargetImageId ?? null,
        maskImageId: source.maskImageId ?? null,
        markupImageId: source.markupImageId ?? null,
        ...(overwrite ? { sourceMode: original.sourceMode, isFavorite: original.isFavorite, favoriteCollectionIds: original.favoriteCollectionIds } : favoritePatch),
      })

      if (overwrite) {
        clearTaskExecution(taskId)
        useStore.getState().setTaskStreamPreview(taskId)
      }
      const tasks = useStore.getState().tasks
      useStore.getState().setTasks(overwrite
        ? tasks.map((item) => item.id === taskId ? newTask : item)
        : [newTask, ...tasks])
      updateGalleryJob(job.id, (item) => ({ ...item, taskIds: { 0: taskId } }))
      try {
        await putTask(newTask)
      } catch (err) {
        const latest = useStore.getState()
        latest.setTasks(latest.tasks.flatMap((item) => item === newTask ? (overwrite ? [original] : []) : [item]))
        throw err
      }
      if (overwrite) {
        void deleteUnreferencedImageIds([
          ...original.outputImages,
          ...(original.transparentOriginalImages ?? []),
          ...(original.streamPartialImageIds ?? []),
        ])
      }

      void executeTask(taskId, activeProfile, createSettingsForApiProfile(settings, activeProfile), prepared, inputImageUrls)
      return [taskId]
    } catch (err) {
      if (!isCanceled()) state.showToast(err instanceof Error ? err.message : String(err), 'error')
      return []
    }
  })
  await started
}

export async function reuseConfig(task: TaskRecord) {
  const imgs: InputImage[] = []
  for (const [idx, imgId] of task.inputImageIds.entries()) {
    const dataUrl = await ensureImageCached(imgId)
    if (!dataUrl) continue
    // 标注层始终属于第一张参考图
    const markupImageId = idx === 0 && task.markupImageId && await ensureImageCached(task.markupImageId) ? task.markupImageId : undefined
    imgs.push(markupImageId ? { id: imgId, dataUrl, markupImageId } : { id: imgId, dataUrl })
  }
  const target = task.maskTargetImageId ?? task.inputImageIds[0]
  const maskDataUrl = task.maskImageId && imgs.some((img) => img.id === target) ? await ensureImageCached(task.maskImageId) : undefined
  const maskDraft = maskDataUrl ? { targetImageId: target, maskDataUrl, updatedAt: Date.now() } : null
  const inputImages = orderImagesWithMaskFirst(imgs, maskDraft?.targetImageId)
  const prompt = remapImageMentionsForOrder(task.prompt, task.inputImageIds.map((id) => ({ id, dataUrl: '' })), inputImages)

  const { settings, showToast, setConfirmDialog } = useStore.getState()
  const normalizedSettings = normalizeSettings(settings)
  const currentProfile = getActiveApiProfile(settings)
  const taskProfile = normalizedSettings.reuseTaskApiProfileTemporarily ? getTaskApiProfile(normalizedSettings, task) : null
  const matchedProfile = taskProfile && (!isPresetConfigOnlyEnabled() || isPresetProfile(taskProfile.id)) ? taskProfile : null
  const temporaryProfile = matchedProfile?.id !== currentProfile.id ? matchedProfile : null
  const missingReusedProfile = normalizedSettings.reuseTaskApiProfileTemporarily && !matchedProfile
  const taskProfileName = matchedProfile?.name || getTaskApiProfileName(task)
  // 复用当前配置时，任务所用模型仍在模型列表中则同步切换首页选中的模型；临时复用其他配置时模型只随复用状态生效
  const currentProfileRecord = normalizedSettings.profiles.find((item) => item.id === currentProfile.id)
  if (!temporaryProfile && task.apiModel && currentProfileRecord && currentProfileRecord.selectedModel !== task.apiModel && splitModelList(currentProfileRecord.model).includes(task.apiModel)) {
    useStore.getState().setSettings({
      profiles: normalizedSettings.profiles.map((item) => item.id === currentProfile.id ? { ...item, selectedModel: task.apiModel } : item),
    })
  }
  const reuseSettings = normalizeSettings(useStore.getState().settings)
  const paramsSettings = temporaryProfile ? createSettingsForApiProfile(reuseSettings, temporaryProfile) : reuseSettings

  // 同时恢复参数和输入，让编辑任务始终按已恢复的参考图及遮罩计算。
  const requested = { ...task.params, ...task.searchPreferences }
  const restored = resolveImageSpec(paramsSettings, getActiveApiProfile(paramsSettings), requested, {
    inputImageCount: inputImages.length, hasMask: Boolean(maskDraft), formatPolicy: 'draft',
  })
  useStore.setState((state) => {
    const params = { ...restored.params }
    for (const key of ['google_search', 'image_search'] as const) {
      if (requested[key] === undefined || params[key] === undefined || restored.output.valueReason(key, !params[key])) params[key] = state.params[key] ?? false
    }
    return {
      ...syncActiveInputDraft(state, { inputImages, maskDraft, prompt, maskEditorImageId: null }),
      params,
      reusedTaskApiProfileId: temporaryProfile?.id ?? null,
      reusedTaskApiModel: temporaryProfile?.model ?? null,
      reusedTaskApiProfileMissing: missingReusedProfile,
      reusedTaskApiProfileName: taskProfileName,
    }
  })
  if (missingReusedProfile) {
    setConfirmDialog(createMissingReusedProfileDialog(
      taskProfileName,
      currentProfile.name,
      () => {
        void submitTask({ queue: true, useCurrentApiProfileWhenReusedMissing: true })
      },
    ))
    return
  }

  showToast(
    temporaryProfile
      ? t('已临时复用该任务的 API 配置「{0}」', 'Temporarily using the task’s API configuration “{0}”', temporaryProfile.name)
      : t('已复用配置到输入框', 'Task settings restored'),
    'success',
  )
}

export async function editOutputs(task: TaskRecord) {
  const { inputImages, addInputImage, showToast } = useStore.getState()
  if (!task.outputImages?.length) return

  let added = 0
  for (const imgId of task.outputImages) {
    const dataUrl = await ensureImageCached(imgId)
    if (!dataUrl) continue
    const image = await toReferenceImage(imgId, dataUrl)
    if (inputImages.some((i) => i.id === image.id)) continue
    addInputImage(image)
    added++
  }
  showToast(t('已添加 {0} 张输出图到输入', added === 1 ? 'Added {0} output image as a reference' : 'Added {0} output images as references', added), 'success')
}
