import type { AgentConversation, ApiProfile, CustomProviderDefinition, FavoriteCollection, TaskRecord } from '../types'
import { isEmptyAgentConversation } from '../lib/agentConversationState'
import { commitTaskDeletion, updateAgentConversations } from '../lib/db'
import { hasSameProfileEndpoint, hasSameProfileTarget } from '../lib/defaultApiUrl'
import { ALL_FAVORITES_COLLECTION_ID, normalizeLoadedFavoriteState } from '../lib/favoriteState'
import { scheduleMissingThumbnailBackfill } from '../lib/imageCache'
import { cleanStaleAgentInputDrafts, normalizeAgentInputDrafts, restoreAgentDraftsAfterImport } from '../lib/inputDraftState'
import { getPresetProfile, getPresetProfileIds, getPresetProviderIds, isPresetConfigOnlyEnabled, isPresetConfigParamsLocked } from '../lib/presetConfig'
import { isPrivacyHiddenConversation, isPrivacyHiddenTask } from '../lib/privacyMode'
import { validateCustomProviderIds } from '../providers/customProviderSchema'
import { skipSupportPromptForImportedData } from '../store/helpers'
import { flushAgentConversations, getPersistableTask } from '../store/persistence'
import { useStore } from '../store/state'

export interface ApplyTaskDomainOptions {
  tasks: TaskRecord[]
  tasksToPut: TaskRecord[]
  deletedTaskIds?: string[]
  favoriteCollections: FavoriteCollection[]
  defaultFavoriteCollectionId: string | null
  agentConversations: AgentConversation[]
  /** 需要从数据库显式删除的会话 ID（云同步远端墓碑） */
  deletedConversationIds?: string[]
  /** 隐私模式下需自动隐藏的新拉取/新导入条目 */
  hiddenTaskIdsToAdd?: Iterable<string>
  hiddenConversationIdsToAdd?: Iterable<string>
  /** 本次变更涉及的会话子集，用于恢复草稿；未传时使用 agentConversations */
  draftSourceConversations?: AgentConversation[]
  /** 是否在当前无选中会话时优先切到新导入会话（ZIP 导入行为） */
  preferImportedActiveConversation?: boolean
  imageSourceUrlsPatch?: Record<string, string>
  importedImageIds?: string[]
  getKeptTaskIds?: (current: TaskRecord[]) => Set<string>
  getKeptConversationIds?: (current: AgentConversation[]) => Set<string>
}

/** 统一应用任务、收藏夹、Agent 会话、隐私模式视图与图片元数据（供 ZIP 导入与云同步共用） */
export async function applyTaskDomainState(options: ApplyTaskDomainOptions): Promise<{
  tasks: TaskRecord[]
  favoriteCollections: FavoriteCollection[]
  defaultFavoriteCollectionId: string | null
  deletedTaskIds: string[]
  deletedConversationIds: string[]
  updatedTaskCount: number
}> {
  const normalizedFavorites = normalizeLoadedFavoriteState(
    options.tasks,
    options.favoriteCollections,
    options.defaultFavoriteCollectionId,
  )
  const finalTasks = normalizedFavorites.tasks
  const keptTaskIdsForWrite = options.getKeptTaskIds?.(useStore.getState().tasks)
  const deletedTaskIds = (options.deletedTaskIds ?? []).filter((id) => !keptTaskIdsForWrite?.has(id))
  const incomingTasks = options.tasksToPut.filter((task) => !keptTaskIdsForWrite?.has(task.id))
  const incomingTaskIds = new Set(incomingTasks.map((task) => task.id))
  const tasksToWrite = normalizedFavorites.changed
    ? finalTasks.filter((task, index) => !keptTaskIdsForWrite?.has(task.id)
      && (!options.getKeptTaskIds || incomingTaskIds.has(task.id) || task !== options.tasks[index]))
    : incomingTasks

  if (deletedTaskIds.length || tasksToWrite.length) {
    await commitTaskDeletion(deletedTaskIds, tasksToWrite, [])
  }

  const finalFavoriteIds = new Set(normalizedFavorites.collections.map((c) => c.id))
  const isValidFavoriteViewId = (id: string | null) => Boolean(id && (id === ALL_FAVORITES_COLLECTION_ID || finalFavoriteIds.has(id)))
  let deletedConversationIds = options.deletedConversationIds ?? []

  useStore.setState((s) => {
    const keptTaskIds = options.getKeptTaskIds?.(s.tasks)
    const nextTasks = keptTaskIds?.size
      ? [...finalTasks.filter((task) => !keptTaskIds.has(task.id)), ...s.tasks.filter((task) => keptTaskIds.has(task.id))]
        .sort((a, b) => b.createdAt - a.createdAt)
      : finalTasks
    const keptConversationIds = options.getKeptConversationIds?.(s.agentConversations)
    const incomingConversations = keptConversationIds?.size
      ? options.agentConversations.filter((conv) => !keptConversationIds.has(conv.id))
      : options.agentConversations
    const mergedConversations = keptConversationIds?.size
      ? [...incomingConversations, ...s.agentConversations.filter((conv) => keptConversationIds.has(conv.id))]
        .sort((a, b) => b.updatedAt - a.updatedAt)
      : incomingConversations
    deletedConversationIds = deletedConversationIds.filter((id) => !keptConversationIds?.has(id))
    const draftSource = options.draftSourceConversations ?? incomingConversations

    // 保留用户尚未发送消息的新空对话，避免丢失正在编写的草稿
    const keptEmptyConversations = s.agentConversations.filter(
      (conv) => isEmptyAgentConversation(conv) && !mergedConversations.some((item) => item.id === conv.id),
    )
    const nextConversations = [...mergedConversations, ...keptEmptyConversations]

    const nextPrivacyMode = s.privacyMode
      ? (() => {
          const hiddenTaskIds = new Set(s.privacyMode.hiddenTaskIds)
          for (const id of options.hiddenTaskIdsToAdd ?? []) if (!keptTaskIds?.has(id)) hiddenTaskIds.add(id)
          const hiddenConversationIds = new Set(s.privacyMode.hiddenConversationIds)
          for (const id of options.hiddenConversationIdsToAdd ?? []) if (!keptConversationIds?.has(id)) hiddenConversationIds.add(id)
          const snapshotActiveId = s.privacyMode.inputSnapshot.activeAgentConversationId
          const nextSnapshotActiveId = snapshotActiveId && nextConversations.some((c) => c.id === snapshotActiveId)
            ? snapshotActiveId
            : null
          return {
            ...s.privacyMode,
            hiddenTaskIds,
            hiddenConversationIds,
            inputSnapshot: {
              ...s.privacyMode.inputSnapshot,
              activeAgentConversationId: nextSnapshotActiveId,
              ...restoreAgentDraftsAfterImport(s.privacyMode.inputSnapshot, s.agentConversations, draftSource, nextSnapshotActiveId),
            },
          }
        })()
      : null

    const visible = nextConversations.filter((item) => !isPrivacyHiddenConversation(nextPrivacyMode, item))
    const visibleIds = new Set(visible.map((item) => item.id))
    const visibleTaskIds = new Set(
      nextTasks.filter((task) => !isPrivacyHiddenTask(nextPrivacyMode, task)).map((task) => task.id),
    )
    const previousActiveId = s.activeAgentConversationId
    const activeAgentConversationId = previousActiveId && visibleIds.has(previousActiveId)
      ? previousActiveId
      : options.preferImportedActiveConversation
        ? draftSource.find((item) => visibleIds.has(item.id))?.id ?? visible[0]?.id ?? null
        : previousActiveId === null
          ? null
          : visible[0]?.id ?? null

    const draftPatch = restoreAgentDraftsAfterImport(s, s.agentConversations, draftSource, activeAgentConversationId)
    const agentInputDrafts = cleanStaleAgentInputDrafts(
      normalizeAgentInputDrafts(draftPatch.agentInputDrafts, nextConversations),
      activeAgentConversationId,
    )

    const nextSelectedTaskIds = s.selectedTaskIds.filter((id) => visibleTaskIds.has(id))
    const nextSelectedFavIds = s.selectedFavoriteCollectionIds.filter((id) => isValidFavoriteViewId(id))
    const nextFavoritePickerTaskIds = s.favoritePickerTaskIds
      ? (() => {
          const kept = s.favoritePickerTaskIds.filter((id) => visibleTaskIds.has(id))
          return kept.length ? kept : null
        })()
      : null

    const detailTaskId = s.detailTaskId && visibleTaskIds.has(s.detailTaskId) ? s.detailTaskId : null
    const shouldClearLightbox = s.lightboxContext?.type === 'task-output' && !visibleTaskIds.has(s.lightboxContext.taskId)

    return {
      tasks: nextTasks,
      favoriteCollections: normalizedFavorites.collections,
      defaultFavoriteCollectionId: normalizedFavorites.defaultFavoriteCollectionId,
      activeFavoriteCollectionId: isValidFavoriteViewId(s.activeFavoriteCollectionId)
        ? s.activeFavoriteCollectionId
        : null,
      selectedTaskIds: nextSelectedTaskIds,
      selectedFavoriteCollectionIds: nextSelectedFavIds,
      detailTaskId,
      detailTaskSource: detailTaskId ? s.detailTaskSource : null,
      detailTaskImageIndex: detailTaskId ? s.detailTaskImageIndex : 0,
      ...(shouldClearLightbox ? {
        lightboxImageId: null,
        lightboxImageList: [],
        lightboxCommentPrompt: null,
        lightboxMarkupIds: {},
        lightboxContext: null,
      } : {}),
      favoritePickerTaskIds: nextFavoritePickerTaskIds,
      agentConversations: nextConversations,
      activeAgentConversationId,
      ...draftPatch,
      agentInputDrafts,
      ...(nextPrivacyMode ? { privacyMode: nextPrivacyMode } : {}),
      ...(options.imageSourceUrlsPatch && Object.keys(options.imageSourceUrlsPatch).length
        ? { imageSourceUrls: { ...s.imageSourceUrls, ...options.imageSourceUrlsPatch } }
        : {}),
    }
  })

  await flushAgentConversations()
  if (deletedConversationIds.length) {
    await updateAgentConversations([], deletedConversationIds)
  }
  const appliedTasks = useStore.getState().tasks
  skipSupportPromptForImportedData(appliedTasks)
  if (options.importedImageIds?.length) {
    void scheduleMissingThumbnailBackfill(options.importedImageIds)
  }

  return {
    tasks: appliedTasks,
    favoriteCollections: normalizedFavorites.collections,
    defaultFavoriteCollectionId: normalizedFavorites.defaultFavoriteCollectionId,
    deletedTaskIds,
    deletedConversationIds,
    updatedTaskCount: incomingTaskIds.size,
  }
}

export class SettingsConflictError extends Error {}

export interface ValidateIncomingSettingsSafetyOptions {
  sourceLabel?: string
  checkPresetOnly?: boolean
}

/** 清洗外部导入或云端同步的任务，避免非法的 startedAt 影响计时与重试展示 */
export function sanitizeIncomingTask(task: TaskRecord): TaskRecord {
  const normalized = getPersistableTask(task)
  return Number.isFinite(normalized.startedAt) || normalized.startedAt === undefined
    ? normalized
    : { ...normalized, startedAt: undefined }
}

export function isSamePresetTarget(preset: ApiProfile, incoming: ApiProfile): boolean {
  return hasSameProfileTarget(preset, incoming, 'link')
    || (incoming.provider === preset.provider && incoming.apiProxy === preset.apiProxy && hasSameProfileEndpoint(preset.provider, preset.baseUrl, incoming.baseUrl))
}

/** 校验导入或云端配置是否存在与内置服务商冲突或违反预置锁定策略的问题 */
export function validateIncomingSettingsSafety(
  profiles: ApiProfile[] | (() => ApiProfile[]),
  customProviders: CustomProviderDefinition[] | unknown,
  options: ValidateIncomingSettingsSafetyOptions = {},
) {
  try {
    validateCustomProviderIds(customProviders)
  } catch (err) {
    throw new SettingsConflictError(err instanceof Error ? err.message : String(err))
  }
  const paramsLocked = isPresetConfigParamsLocked()
  const presetConfigOnly = Boolean(options.checkPresetOnly && isPresetConfigOnlyEnabled())
  if (!paramsLocked && !presetConfigOnly) return
  const sourceLabel = options.sourceLabel ?? '云端配置'
  const resolvedProfiles = typeof profiles === 'function' ? profiles() : profiles
  for (const incoming of resolvedProfiles) {
    const preset = getPresetProfile(incoming.id)
    if (!preset) continue
    const sameTarget = paramsLocked
      ? isSamePresetTarget(preset, incoming)
      : preset.provider === incoming.provider
    if (!sameTarget) {
      const message = options.sourceLabel
        ? `${sourceLabel}「${incoming.name || preset.name}」与当前预置配置目标不一致`
        : `${sourceLabel}「${incoming.name || preset.name}」的服务商或接口地址与当前部署锁定的预置配置不一致，无法覆盖`
      throw new SettingsConflictError(message)
    }
  }
}

/** 同步预置配置与自定义服务商的恢复／隐藏标记（供 ZIP 导入与云同步共用） */
export function syncPresetVisibility(
  profileStates: Iterable<[string, boolean]>,
  providerStates: Iterable<[string, boolean]>,
) {
  const store = useStore.getState()
  const presetProfileIds = getPresetProfileIds()
  const presetProviderIds = getPresetProviderIds()
  for (const [id, deleted] of profileStates) {
    if (!presetProfileIds.has(id)) continue
    if (deleted) store.dismissPresetProfile(id)
    else store.restorePresetProfile(id)
  }
  for (const [id, deleted] of providerStates) {
    if (!presetProviderIds.has(id)) continue
    if (deleted) store.dismissPresetProvider(id)
    else store.restorePresetProvider(id)
  }
}
