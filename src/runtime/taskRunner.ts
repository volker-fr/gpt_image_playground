import type { ApiProfile, AppSettings, GalleryQueueJob, GalleryQueueTarget, InputImage, TaskParams, TaskRecord } from '../types'
import { createSettingsForApiProfile, getActiveApiProfile, normalizeSettings } from '../store/settingsSchema'
import { getApiProfileModelGroups, getCustomProviderDefinition, getProfileById, splitModelList, validateApiProfile } from '../providers/profileConfig'
import { isPresetConfigOnlyEnabled, isPresetProfile } from '../lib/presetConfig'
import { remapImageMentionsForOrder, replaceImageMentionsForApi } from '../lib/promptImageMentions'
import { getAllTasks, hashDataUrlSync, storeImage } from '../lib/db'
import { callImageApi } from '../providers/registry'
import { IMAGE_FETCH_CORS_HINT } from '../providers/imagePipeline'
import { getInputImageProfile, resolveImageSpec, prepareImageRequest, usesResponsesApi } from '../domain/image'
import { getImageProfileUnsupportedReason } from '../lib/modelSupportHelpers'
import { validateMaskMatchesImage } from '../lib/canvasImage'
import { getInputImageUrls, persistTaskInputImages, toReferenceImage } from '../lib/inputImages'
import { orderInputImagesForMask } from '../lib/mask'
import { runWithConcurrency, splitBatchPrompts } from '../lib/batchPrompts'
import { modelComparisonKey, resolveModelComparisonTarget, type ModelComparisonTarget } from '../lib/modelComparison'
import { cacheImage, deleteCachedImage, ensureImageCached } from '../lib/imageCache'
import { syncActiveInputDraft } from '../lib/inputDraftState'
import { hashEntity } from '../lib/syncModel'
import { getNewTaskFavoritePatch, getTaskFavoriteCollectionIds } from '../lib/favoriteState'
import { createRunningTask, createTaskErrorPatch, createTaskDonePatch, getTaskAsyncJob, getTaskLifecycle, getTaskRecoveryKind, isTaskActive, markInterruptedRunningTasks } from '../lib/taskState'
import { useStore, genId, orderImagesWithMaskFirst, isAgentTask, activeBatch, beginBatch, endBatch, type AppState } from '../store/state'
import { putTask } from '../store/persistence'
import {
  getTaskApiProfile, getTaskApiProfileName, updateTaskInStore, showCodexCliPrompt,
  createOpenAITimeoutError, type TimeoutStreamingHintProfile, getApiRequestNetworkErrorHint, getRawErrorPayload,
  isTaskHiddenByPrivacyMode, showTaskFailureNotification, showTaskCompletionNotification, storeGalleryResult,
  persistTaskStreamPartialImage, deleteUnreferencedImageIds,
} from '../store/helpers'
import { taskExecutions, taskRequestControllers, getTaskQueueCallbacks, stopTaskRequest, pauseTaskForRecovery, scheduleTaskRecovery } from './asyncRecovery'
import { t, translateMessage } from '../lib/i18n'
import { getApiProfileDisplayName } from '../lib/profileDisplay'
import { bindGalleryQueueRunner, enqueueGalleryJob, getGalleryJob, stopQueuedGalleryBatch, updateGalleryJob, waitForGalleryJob, wakeGalleryQueue } from './galleryQueue'

function getGalleryRequestKey(
  settings: AppSettings,
  profile: ApiProfile,
  prepared: ReturnType<typeof resolveImageSpec>,
  request: {
    prompts: string[]
    images: { id: string; markupImageId?: string | null; url?: string | null }[]
    mask?: [targetId: string | null, imageId: string]
    batchLimit?: number
    overwriteTaskId?: string
    favoriteCollectionIds?: string[]
    comparison?: { targets: GalleryQueueTarget[]; params: TaskParams }
  },
) {
  return hashEntity({
    ...request,
    images: request.images.map(({ id, markupImageId, url }) => [id, markupImageId ?? null, url ?? null]),
    favoriteCollectionIds: request.favoriteCollectionIds?.length ? [...request.favoriteCollectionIds].sort() : undefined,
    profile: { ...profile, selectedModel: profile.model },
    customProvider: getCustomProviderDefinition(settings, profile.provider),
    params: prepared.params,
    searchPreferences: prepared.searchPreferences,
    allowPromptRewrite: settings.allowPromptRewrite,
    imagePromptHints: settings.imagePromptHints,
  })
}

let galleryPreparation = Promise.resolve()

function reserveGallerySubmission() {
  const previous = galleryPreparation
  let release!: () => void
  galleryPreparation = new Promise((resolve) => { release = resolve })
  return { previous, release }
}

function getQueuedProfile(profile: ApiProfile): GalleryQueueTarget['profile'] {
  const { apiKey, providerDrafts, ...snapshot } = profile
  return snapshot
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
  currentProfile: Pick<ApiProfile, 'id' | 'name'>,
  onConfirm: () => void,
) {
  return {
    title: t('taskRunner.apiConfigurationUnavailable'),
    message: t('taskRunner.theReusedTaskSApiConfigurationIs', {
      value: reusedProfileName || t('taskRunner.unknownConfiguration'),
      currentProfileName: getApiProfileDisplayName(currentProfile),
    }),
    confirmText: t('taskRunner.submitWithCurrentConfiguration'),
    cancelText: t('taskRunner.cancelSubmission'),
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
  comparison?: { targets: ModelComparisonTarget[]; includeHiddenProfiles: boolean }
}

/** 提交新任务，返回已开始的任务 id；排队或批量提交时等待任务结束 */
export function submitTask(options: SubmitOptions = {}): Promise<string[]> {
  return submitTaskFromState(useStore.getState(), options)
}

async function submitTaskFromState(state: AppState, options: SubmitOptions): Promise<string[]> {
  const { showToast, setConfirmDialog } = state
  const { input, comparison } = options
  if (comparison && (input || state.appMode !== 'gallery' || !comparison.targets.length)) return []
  const settings = input?.settings ?? state.settings
  const prompt = input ? input.prompts[0] ?? '' : state.prompt
  const inputImages = input?.inputImages ?? state.inputImages
  const maskDraft = input ? null : state.maskDraft
  const { reusedTaskApiProfileId, reusedTaskApiProfileName, reusedTaskApiProfileMissing, reusedTaskApiModel } = input
    ? { reusedTaskApiProfileId: null, reusedTaskApiProfileName: null, reusedTaskApiProfileMissing: false, reusedTaskApiModel: null }
    : state

  const normalizedSettings = input?.settings ?? normalizeSettings(settings)
  let activeProfile = getActiveApiProfile(settings)
  if (!comparison && normalizedSettings.reuseTaskApiProfileTemporarily && (reusedTaskApiProfileId || reusedTaskApiProfileMissing)) {
    const reusedProfile = getProfileById(normalizedSettings, reusedTaskApiProfileId, reusedTaskApiModel)
    if (!reusedProfile) {
      if (options.useCurrentApiProfileWhenReusedMissing) {
        useStore.getState().setReusedTaskApiProfile(null)
      } else {
        const missingProfileName = reusedTaskApiProfileId && reusedTaskApiProfileName
          ? getApiProfileDisplayName({ id: reusedTaskApiProfileId, name: reusedTaskApiProfileName })
          : reusedTaskApiProfileName
        setConfirmDialog(createMissingReusedProfileDialog(
          missingProfileName,
          activeProfile,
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
  if (!comparison) {
    const profileError = validateApiProfile(activeProfile, customProvider)
    if (profileError) {
      showToast(t('taskRunner.completeTheApiConfigurationFirst', { profileError: translateMessage(profileError) }), 'error')
      useStore.getState().setShowSettings(true)
      return []
    }

    const unsupportedReason = getImageProfileUnsupportedReason(activeProfile, { customProvider })
    if (unsupportedReason) {
      showToast(unsupportedReason, 'error')
      return []
    }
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
  const context = { inputImageCount: orderedInputImages.length, inputImageUrls, hasMask: Boolean(maskDraft), formatPolicy: 'draft' as const }
  let firstPrepared: ReturnType<typeof resolveImageSpec> | undefined
  let comparisonTargets: GalleryQueueTarget[] | undefined
  if (comparison) {
    const currentProfile = getInputImageProfile({ ...state, settings: normalizedSettings })
    const groups = getApiProfileModelGroups(
      { ...normalizedSettings, showAllProfilesInModelList: comparison.includeHiddenProfiles },
      currentProfile.id, currentProfile.id === activeProfile.id,
    )
    comparisonTargets = []
    const seen = new Set<string>()
    for (const target of comparison.targets) {
      const key = modelComparisonKey(target)
      if (seen.has(key)) continue
      seen.add(key)
      const inScope = groups.some((group) => group.profileId === target.profileId && group.models.includes(target.model))
      const resolved = inScope
        ? resolveModelComparisonTarget(normalizedSettings, target, state.params, context)
        : { error: t('modelPicker.modelUnavailable') }
      if (resolved.error !== null) {
        showToast(t('modelPicker.comparisonUnavailable', { model: target.model, reason: resolved.error }), 'error')
        return []
      }
      if (!firstPrepared) {
        activeProfile = resolved.profile
        firstPrepared = resolved.prepared
      }
      comparisonTargets.push({
        profile: getQueuedProfile(resolved.profile),
        customProvider: getCustomProviderDefinition(normalizedSettings, resolved.profile.provider) ?? undefined,
      })
    }
  }

  const requestSettings = createSettingsForApiProfile(normalizedSettings, activeProfile)
  const prepared = input?.prepared ?? firstPrepared ?? resolveImageSpec(requestSettings, activeProfile, state.params, context)
  if (prepared.error) {
    showToast(prepared.error, 'error')
    return []
  }

  const batchPrompts = input && input.prompts.length > 1
    ? input.prompts
    : normalizedSettings.showBatchPrompt && normalizedSettings.batchPromptEnabled ? splitBatchPrompts(prompt) : []
  const queue = (options.queue || comparisonTargets) && !input
  if (!queue && useStore.getState().batchProgress) {
    showToast(t('taskRunner.waitForTheCurrentBatchToFinish'), 'error')
    return []
  }

  const prompts = batchPrompts.length ? batchPrompts : [prompt.trim()]
  const batchLimit = normalizedSettings.batchPromptMode === 'queue'
    ? 1
    : normalizedSettings.batchPromptConcurrencyLimited ? normalizedSettings.batchPromptConcurrency : prompts.length * (comparisonTargets?.length ?? 1)
  const queuedBatchLimit = batchPrompts.length || comparisonTargets ? batchLimit : undefined
  const queuedAt = Date.now()
  const run = async () => {
    const reservation = queue ? reserveGallerySubmission() : null
    const batchId = !queue && batchPrompts.length ? beginBatch(batchPrompts.length) : null
    try {
      if (reservation) await reservation.previous
      let maskImageId: string | null = null
      let maskTargetImageId: string | null = null
      if (maskDraft) {
        const coverage = await validateMaskMatchesImage(maskDraft.maskDataUrl, orderedInputImages[0].dataUrl)
        if (coverage === 'full' && !options.allowFullMask) {
          setConfirmDialog({
            title: t('taskRunner.editTheEntireImage'),
            message: t('taskRunner.theMaskCoversTheEntireImageContinuing'),
            confirmText: t('taskRunner.continue'),
            tone: 'warning',
            action: () => {
              const confirmed = comparison ? { ...state, settings: useStore.getState().settings } : state
              void submitTaskFromState(confirmed, { ...options, allowFullMask: true })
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
        throw new Error(t('taskRunner.couldNotSaveReferenceImage'))
      }
      if (batchId && batchId !== activeBatch?.id) return []

      const saveToFavorite = !input && normalizedSettings.saveTasksToActiveFavoriteCollection
      const job: GalleryQueueJob | null = queue ? {
        id: genId(),
        requestKey: getGalleryRequestKey(requestSettings, activeProfile, prepared, {
          prompts,
          batchLimit: queuedBatchLimit,
          comparison: comparisonTargets ? { targets: comparisonTargets, params: state.params } : undefined,
          images: orderedInputImages.map((image, idx) => ({ id: image.id, markupImageId: image.markupImageId, url: inputImageUrls[idx] })),
          mask: maskDraft ? [maskDraft.targetImageId, hashDataUrlSync(maskDraft.maskDataUrl)] : undefined,
          favoriteCollectionIds: saveToFavorite ? getNewTaskFavoritePatch(state)?.favoriteCollectionIds : undefined,
        }),
        prompts,
        model: activeProfile.model,
        inputImages: taskInputImages.map(({ id, markupImageId }) => ({ id, markupImageId })),
        imageIds: [...taskInputImages.flatMap((image) => image.markupImageId ? [image.id, image.markupImageId] : [image.id]), ...(maskImageId ? [maskImageId] : [])],
        taskIds: {},
        queuedAt,
        running: false,
        request: {
          ...(comparisonTargets ? { comparisonTargets } : {
            profile: getQueuedProfile(activeProfile),
            customProvider: customProvider ?? undefined,
          }),
          params: state.params,
          inputImageUrls,
          maskImageId,
          maskTargetImageId,
          allowPromptRewrite: requestSettings.allowPromptRewrite,
          imagePromptHints: requestSettings.imagePromptHints,
          batchLimit: queuedBatchLimit,
          favoriteCollectionId: saveToFavorite && state.filterFavorite ? state.activeFavoriteCollectionId : undefined,
        },
      } : null
      if (job && !await enqueueGalleryJob(job)) return []

      if (!input) {
        const current = useStore.getState()
        // 保存图片期间可能已切换输入框或开始编辑下一条任务
        if (current.appMode === state.appMode && current.privacyModeEpoch === state.privacyModeEpoch
          && current.prompt === state.prompt && current.inputImages === state.inputImages
          && current.maskDraft === state.maskDraft && current.params === state.params && current.settings === state.settings) {
          if (!comparison && Object.keys(prepared.draftChanges).length) current.setParams(prepared.draftChanges)
          if (settings.clearInputAfterSubmit) {
            current.setPrompt('')
            current.clearInputImages()
          }
          if (!comparison || settings.clearInputAfterSubmit) current.setReusedTaskApiProfile(null)
        }
      }

      if (job) {
        const finished = waitForGalleryJob(job.id)
        reservation?.release()
        wakeGalleryQueue()
        return finished
      }

      const taskIds: string[] = []
      const startTask = async (taskPrompt: string) => {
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
        showToast(t('taskRunner.submittingABatchOfPrompts', { count: batchPrompts.length }), 'success')
        await runBatchPrompts(batchId, batchPrompts, batchLimit, startTask)
      } else {
        await startTask(prompt.trim())
        showToast(t('taskRunner.taskSubmitted'), 'success')
      }
      return taskIds
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 'error')
      return []
    } finally {
      reservation?.release()
      endBatch(batchId)
    }
  }

  return run()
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
  const title = pending ? t('taskRunner.batchSubmitted') : t('taskRunner.batchComplete')
  const counts = [t('taskRunner.succeeded', { succeeded }), failed && t('taskRunner.failed', { failed }), pending && t('taskRunner.pendingRecovery', { pending }), deleted && t('taskRunner.deleted', { deleted })]
  const partialFailure = submitted.some((task) => task.outputErrors?.length)
  const summary = succeeded === total
    ? t('taskRunner.titleValue', { title, value: partialFailure ? t('common.partiallyFailed') : t('taskRunner.total', { total }) })
    : t('taskRunner.titleValue2', { title, value: counts.filter(Boolean).join(t('common.separator3')) })
  const message = remoteCount ? t('taskRunner.imagesCouldNotBeDownloaded', { summary, count: remoteCount }) : summary
  useStore.getState().showToast(message, failed ? 'error' : remoteCount || partialFailure ? 'warning' : pending || deleted ? 'info' : 'success')
  showTaskCompletionNotification(title, t('common.message', { message }))
}

/** 停止批量提交：立即结束批量状态，不再启动剩余提示词，已开始的任务继续执行 */
export function stopBatchPrompts() {
  const progress = useStore.getState().batchProgress
  if (!progress) return
  const queuedBatch = useStore.getState().galleryQueue.find((job) => job.running && job.request.batchLimit)
  if (queuedBatch) stopQueuedGalleryBatch(queuedBatch.id)
  endBatch()
  useStore.getState().showToast(t('taskRunner.batchStoppedAfterSubmittingOfPromptsStarted', { started: progress.started, count: progress.total }), 'info')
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
        showCodexCliPrompt(false, t('common.theProviderOmittedSomeResponseDetailsNormally'))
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
    const completionMessage = (failedCount ? t('taskRunner.generationFinishedWithSomeFailures') : t('taskRunner.generationCompleteImages', { count }))
      + (remoteCount ? t('taskRunner.couldNotBeDownloaded', { remoteCount }) : '')
    // 批量任务只在整批结束时统一提示
    if (!activeBatch?.taskIds.has(taskId) && !isTaskHiddenByPrivacyMode(task)) {
      useStore.getState().showToast(completionMessage, failedCount || remoteCount ? 'warning' : 'success')
      if (!isAgentTask(task)) showTaskCompletionNotification(t('common.imageGenerationComplete'), t('taskRunner.completionmessage', { completionMessage }))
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
  const normalizedSettings = normalizeSettings(settings)
  const usesCurrentProfile = !source.apiProfileId || source.apiProfileId === normalizedSettings.activeProfileId
  const savedProfile = usesCurrentProfile || !source.apiModel ? null : getTaskApiProfile(normalizedSettings, source)
  const activeProfile = savedProfile && savedProfile.model === source.apiModel && (!isPresetConfigOnlyEnabled() || isPresetProfile(savedProfile.id))
    ? savedProfile
    : getActiveApiProfile(settings, normalizedSettings, usesCurrentProfile ? source.apiModel : undefined)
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
  const requestSettings = createSettingsForApiProfile(settings, activeProfile)
  const saveToFavorite = !overwrite && settings.saveTasksToActiveFavoriteCollection && state.appMode === 'gallery'
  const prompts = [source.prompt]
  const job: GalleryQueueJob = {
    id: genId(),
    prompts,
    model: activeProfile.model,
    inputImages: source.inputImageIds.map((id, idx) => ({
      id, ...(idx === 0 && source.markupImageId ? { markupImageId: source.markupImageId } : {}),
    })),
    taskIds: {},
    imageIds: [...source.inputImageIds, ...[source.markupImageId, source.maskImageId].filter((id): id is string => Boolean(id))],
    requestKey: getGalleryRequestKey(requestSettings, activeProfile, prepared, {
      prompts,
      images: source.inputImageIds.map((id, idx) => ({
        id, markupImageId: idx === 0 ? source.markupImageId : null, url: inputImageUrls[idx],
      })),
      mask: source.maskImageId ? [source.maskTargetImageId ?? source.inputImageIds[0] ?? null, source.maskImageId] : undefined,
      overwriteTaskId: overwrite ? source.id : undefined,
      favoriteCollectionIds: saveToFavorite
        ? getNewTaskFavoritePatch(state, getTaskFavoriteCollectionIds(source, state.defaultFavoriteCollectionId))?.favoriteCollectionIds
        : undefined,
    }),
    retrySourceIds: [source.id],
    queuedAt: Date.now(),
    running: false,
    request: {
      profile: getQueuedProfile(activeProfile),
      customProvider: getCustomProviderDefinition(settings, activeProfile.provider) ?? undefined,
      params: { ...source.params, ...source.searchPreferences },
      inputImageUrls,
      maskImageId: source.maskImageId ?? null,
      maskTargetImageId: source.maskTargetImageId ?? null,
      allowPromptRewrite: requestSettings.allowPromptRewrite,
      imagePromptHints: requestSettings.imagePromptHints,
      favoriteCollectionId: saveToFavorite && state.filterFavorite ? state.activeFavoriteCollectionId : undefined,
      retry: { taskId: source.id, overwrite },
    },
  }
  const reservation = reserveGallerySubmission()
  try {
    await reservation.previous
    if (!await enqueueGalleryJob(job)) return
  } finally {
    reservation.release()
  }
  const started = waitForGalleryJob(job.id, true)
  wakeGalleryQueue()
  await started
}

async function runQueuedGalleryJob(job: GalleryQueueJob) {
  const request = job.request
  const isCanceled = () => !getGalleryJob(job.id)
  let batchId: symbol | null = null
  try {
    const linkedIds = Object.values(job.taskIds)
    const retryId = request.retry?.taskId
    let state = useStore.getState()
    if (job.running || linkedIds.length || (retryId && !state.tasks.some((task) => task.id === retryId))) {
      const stored = await getAllTasks()
      const related = stored.filter((task) => task.id === retryId || task.galleryQueueJobId === job.id)
      const interrupted = markInterruptedRunningTasks(related.filter((task) => linkedIds.includes(task.id) && task.galleryQueueJobId === job.id), Date.now())
      await Promise.all(interrupted.interruptedTasks.map(putTask))
      const recovered = related.map((task) => interrupted.tasks.find((item) => item.id === task.id) ?? task)
      state = useStore.getState()
      if (recovered.length) state.setTasks([...recovered, ...state.tasks.filter((task) => !recovered.some((item) => item.id === task.id))])
      for (const task of interrupted.tasks) {
        if (getTaskRecoveryKind(task)) scheduleTaskRecovery(task.id, 0)
      }
    }

    const active = getActiveApiProfile(state.settings)
    const targets = (request.comparisonTargets ?? [request]).map((target) => {
      const snapshot = target.profile
      if (!snapshot) throw new Error(t('galleryQueue.apiConfigurationUnavailable'))
      const profile = active.id === snapshot.id ? active : getProfileById(state.settings, snapshot.id)
      if (!profile?.apiKey || profile.provider !== snapshot.provider || profile.baseUrl !== snapshot.baseUrl) {
        throw new Error(t('galleryQueue.apiConfigurationUnavailable'))
      }
      const requestProfile = { ...snapshot, apiKey: profile.apiKey }
      const requestSettings = createSettingsForApiProfile({
        ...state.settings,
        allowPromptRewrite: request.allowPromptRewrite,
        imagePromptHints: request.imagePromptHints,
        customProviders: target.customProvider
          ? [...state.settings.customProviders.filter((provider) => provider.id !== target.customProvider?.id), target.customProvider]
          : state.settings.customProviders,
      }, requestProfile)
      const prepared = resolveImageSpec(requestSettings, requestProfile, request.params, {
        inputImageCount: job.inputImages.length,
        inputImageUrls: request.inputImageUrls,
        hasMask: Boolean(request.maskImageId),
        formatPolicy: request.retry ? 'retry' : 'draft',
        ...(request.retry ? { explicitParams: {} } : {}),
      })
      if (prepared.error) throw new Error(prepared.error)
      return { requestProfile, requestSettings, prepared }
    })
    const prompts = request.comparisonTargets ? job.prompts.flatMap((prompt) => targets.map(() => prompt)) : job.prompts

    const startedIds: string[] = []
    const startTask = async (prompt: string, idx = 0) => {
      const current = useStore.getState()
      const original = request.retry ? current.tasks.find((task) => task.id === request.retry?.taskId) : undefined
      const dispatched = job.taskIds[idx]
      if (dispatched) return dispatched
      const staged = current.tasks.find((task) => task.galleryQueueJobId === job.id && task.galleryQueuePromptIndex === idx)
      if (isCanceled() || getGalleryJob(job.id)?.stopped || (!staged && request.retry && (!original || isTaskActive(original)))) return ''
      const { requestProfile, requestSettings, prepared } = targets[idx % targets.length]
      const taskId = staged?.id ?? (request.retry?.overwrite && original ? original.id : genId())
      const startedAt = Date.now()
      const favoritePatch = request.favoriteCollectionId !== undefined
        ? getNewTaskFavoritePatch({
          filterFavorite: true,
          activeFavoriteCollectionId: request.favoriteCollectionId,
          favoriteCollections: current.favoriteCollections,
          defaultFavoriteCollectionId: current.defaultFavoriteCollectionId,
        }, original ? getTaskFavoriteCollectionIds(original, current.defaultFavoriteCollectionId) : [])
        : null
      const task: TaskRecord = {
        ...createRunningTask(requestProfile, prepared, {
          id: taskId,
          prompt,
          createdAt: staged?.createdAt ?? (taskId === original?.id ? original.createdAt : startedAt),
          startedAt,
          inputImageIds: job.inputImages.map((image) => image.id),
          maskTargetImageId: request.maskTargetImageId,
          maskImageId: request.maskImageId,
          markupImageId: job.inputImages[0]?.markupImageId ?? null,
          ...(taskId === original?.id
            ? { sourceMode: original.sourceMode, isFavorite: original.isFavorite, favoriteCollectionIds: original.favoriteCollectionIds }
            : favoritePatch),
        }),
        galleryQueueJobId: job.id,
        galleryQueuePromptIndex: idx,
      }

      if (taskId === original?.id) {
        clearTaskExecution(taskId)
        current.setTaskStreamPreview(taskId)
      }
      await putTask(task)
      const latest = useStore.getState()
      latest.setTasks(staged || taskId === original?.id
        ? latest.tasks.map((item) => item.id === taskId ? task : item)
        : [task, ...latest.tasks])
      const next = await updateGalleryJob(job.id, (item) => ({ ...item, taskIds: { ...item.taskIds, [idx]: taskId } }))
      if (!next.jobs.some((item) => item.id === job.id && item.taskIds[idx] === taskId)) return ''
      if (activeBatch && activeBatch.id === batchId) activeBatch.taskIds.add(taskId)

      if (taskId === original?.id) {
        void deleteUnreferencedImageIds([...original.outputImages, ...(original.transparentOriginalImages ?? []), ...(original.streamPartialImageIds ?? [])])
      }
      startedIds.push(taskId)
      void executeTask(taskId, requestProfile, requestSettings, prepared, request.inputImageUrls)
      return taskId
    }

    if (request.batchLimit && !job.stopped) {
      batchId = beginBatch(prompts.length)
      useStore.getState().showToast(t(request.comparisonTargets ? 'modelPicker.submittingJobs' : 'taskRunner.submittingABatchOfPrompts', { count: prompts.length }), 'success')
      await runBatchPrompts(batchId, prompts, request.batchLimit, startTask)
    } else if (!request.batchLimit && await startTask(job.prompts[0]) && !request.retry && !job.running) {
      useStore.getState().showToast(t('taskRunner.taskSubmitted'), 'success')
    }
    await Promise.all(startedIds.map((id) => waitForTaskSettled(id, isCanceled)))
    if (!isCanceled()) {
      const finished = useStore.getState().tasks.filter((task) => task.galleryQueueJobId === job.id)
      await Promise.all(finished.map(putTask))
    }
  } catch (err) {
    if (!isCanceled()) useStore.getState().showToast(err instanceof Error ? err.message : String(err), 'error')
  } finally {
    endBatch(batchId)
  }
}

bindGalleryQueueRunner(runQueuedGalleryJob)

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
  const taskProfileName = matchedProfile ? getApiProfileDisplayName(matchedProfile) : getTaskApiProfileName(task)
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
      currentProfile,
      () => {
        void submitTask({ queue: true, useCurrentApiProfileWhenReusedMissing: true })
      },
    ))
    return
  }

  showToast(
    temporaryProfile
      ? t('taskRunner.temporarilyUsingTheTaskSApiConfiguration', { name: getApiProfileDisplayName(temporaryProfile) })
      : t('taskRunner.taskSettingsRestored'),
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
  showToast(t('taskRunner.addedOutputImagesAsReferences', { count: added }), 'success')
}
