import type {
  AgentConversation,
  ApiProfile,
  AppSettings,
  CustomProviderDefinition,
  FavoriteCollection,
  TaskRecord,
} from '../types'
import { isEmptyAgentConversation, normalizeAgentConversations } from '../lib/agentConversationState'
import { getPersistableAgentConversations } from '../lib/agentResponseState'
import { hasActiveDataOperations } from '../lib/dataOperations'
import { updateDataProgress } from '../lib/dataProgress'
import { getAllAgentConversations, getAllImageIds, getAllTasks, putImage } from '../lib/db'
import { getExistingImageIds, payloadToDataUrl } from '../lib/dbTauri'
import { readLocalImageBytes } from '../lib/exportImages'
import { cacheImage } from '../lib/imageCache'
import { t } from '../lib/i18n'
import { collectReferencedImageIds } from '../lib/imageReferences'
import { isTauri } from '../lib/platform'
import {
  getPresetConfig,
  getPresetProfileIds,
  isPresetConfigDeletionPrevented,
  isPresetProviderDeletionPrevented,
} from '../lib/presetConfig'
import { sha256HexAsync } from '../lib/syncCrypto'
import {
  blobHashToRemoteKey,
  diffEntityMap,
  diffSingleton,
  extractSyncSettingsPreferences,
  hashConversationContent,
  hashEntity,
  resolveEntityMap,
  resolveSingleton,
  SYNC_FORMAT_VERSION,
  upgradeConversationBaseline,
  upgradePreferenceBaseline,
  type BaselineEntry,
  type SyncBaseline,
  type SyncDeltaFile,
  type SyncEntityRecord,
  type SyncImageMeta,
} from '../lib/syncModel'
import type { LocalSyncState, MissingLocalSyncImage, SyncDeleteEntityType } from '../lib/syncStateStorage'
import type { SyncStorage } from '../lib/syncStorage'
import { isTaskActive } from '../lib/taskState'
import { isHttpUrl } from '../providers/imagePipeline'
import { BUILT_IN_PROVIDER_IDS, createDefaultOpenAIProfile, isDefaultOpenAIProfile } from '../providers/profileConfig'
import { deleteUnreferencedImageIds } from '../store/helpers'
import { getPersistableTask } from '../store/persistence'
import {
  LOCAL_ONLY_SETTING_KEYS,
  SYNC_PREFERENCE_SETTING_KEYS,
  normalizeSettings,
  pickSettingFields,
  stripProfileDefaultFlag,
} from '../store/settingsSchema'
import { useStore } from '../store/state'
import { BLOB_HASH_RE, runWithConcurrency, type RemoteDomainPull } from './cloudSyncRemote'
import {
  applyTaskDomainState,
  isSamePresetTarget,
  sanitizeIncomingTask,
  syncPresetVisibility,
  validateIncomingSettingsSafety,
} from './dataApply'

export class MissingLocalSyncImagesError extends Error {
  readonly images: MissingLocalSyncImage[]

  constructor(imageIds: string[], tasks: TaskRecord[], conversations: AgentConversation[]) {
    super(t('cloudSync.missingLocalImageAborted', { imageId: imageIds[0].slice(0, 12) }))
    const byImage = new Map<string, MissingLocalSyncImage>(imageIds.map((imageId) => [imageId, { imageId, owners: [] }]))
    for (const task of tasks) {
      for (const id of collectReferencedImageIds([task])) {
        byImage.get(id)?.owners.push({ type: 'task', id: task.id })
      }
    }
    for (const conversation of conversations) {
      for (const id of collectReferencedImageIds([], [conversation])) {
        byImage.get(id)?.owners.push({ type: 'conversation', id: conversation.id })
      }
    }
    this.images = Array.from(byImage.values())
  }
}

export interface TaskDomainApplyPayload {
  tasks: TaskRecord[]
  tasksToPut: TaskRecord[]
  deletedTaskIds: string[]
  preDownloadTasksById: Map<string, TaskRecord>
  favoriteCollections: FavoriteCollection[]
  defaultFavoriteCollectionId: string | null
  agentConversations: AgentConversation[]
  deletedConversationIds: string[]
  preDownloadConversationsById: Map<string, AgentConversation>
  remoteUpdatedTaskIds: Set<string>
  remoteUpdatedConversationIds: Set<string>
  imageSourceUrlsPatch: Record<string, string>
  importedImageIds: string[]
  getKeptTaskIds: (current: TaskRecord[]) => Set<string>
  getKeptConversationIds: (current: AgentConversation[]) => Set<string>
}

export interface TaskDomainReconcileResult {
  baselinePatch: Pick<SyncBaseline, 'tasks' | 'favoriteCollections' | 'favoriteMeta' | 'agentConversations'>
  applyPayload: TaskDomainApplyPayload
  outboundDelta: SyncDeltaFile | null
  uploadedTasks: number
  uploadedImages: number
  downloadedImages: number
  hasEntityChanges: boolean
  remoteChangesDeferred: boolean
  activeRemoteImages: Record<string, SyncImageMeta>
  cloudBlobsToDelete: string[]
}

export interface SettingsDomainReconcileResult {
  baselinePatch: Pick<SyncBaseline, 'profiles' | 'customProviders' | 'settingsPrefs'>
  mergedSettings: AppSettings | null
  settingsUpdated: boolean
  outboundDelta: SyncDeltaFile | null
}

function reconcileEntityMap<T>(
  domain: SyncDeleteEntityType,
  local: Record<string, T>,
  remote: Record<string, SyncEntityRecord<T>>,
  state: LocalSyncState,
  bumpHlc: () => string,
  hashValue: (value: T) => string = hashEntity,
  baselineOverride?: Record<string, BaselineEntry>,
) {
  const baseline = baselineOverride ?? state.baseline[domain]
  const diff = diffEntityMap(local, baseline, bumpHlc, state.pendingDeletes[domain], hashValue)
  return resolveEntityMap(local, baseline, diff, remote, { preferRemoteOnFirstSyncConflict: true, hashValue })
}

function hasAnyEntityRecord<T>(map: Record<string, SyncEntityRecord<T>> | undefined): boolean {
  return Boolean(map && Object.keys(map).length > 0)
}

function sanitizeRemoteProfilesMap(
  raw: Record<string, SyncEntityRecord<ApiProfile>> | undefined,
): Record<string, SyncEntityRecord<ApiProfile>> {
  if (!raw) return {}
  const out: Record<string, SyncEntityRecord<ApiProfile>> = {}
  for (const [id, rec] of Object.entries(raw)) {
    out[id] = rec.value ? { ...rec, value: stripProfileDefaultFlag(rec.value) } : rec
  }
  return out
}

function applyProfileOrder(profiles: ApiProfile[], order: string[] | undefined): ApiProfile[] {
  if (!order?.length) return profiles
  const rank = new Map(order.map((id, idx) => [id, idx]))
  return [...profiles].sort((a, b) => {
    const ra = rank.get(a.id)
    const rb = rank.get(b.id)
    if (ra !== undefined && rb !== undefined) return ra - rb
    if (ra !== undefined) return -1
    if (rb !== undefined) return 1
    return 0
  })
}

function trackLocalSyncRecords<T extends { id: string }>(live: T[], isActive: (record: T) => boolean) {
  const initial = new Map(live.map((record) => [record.id, record]))
  const activeIds = new Set(live.filter(isActive).map((record) => record.id))
  return {
    excludeActive: (stored: T[]) => {
      for (const record of stored) if (isActive(record)) activeIds.add(record.id)
      return stored.filter((record) => !activeIds.has(record.id))
    },
    deferRemote: (
      remote: Record<string, SyncEntityRecord<T>>,
      persistable: (record: T) => T | undefined,
      hashValue: (record: T) => string = hashEntity,
    ) => {
      const changes = { ...remote }
      const baseline: Record<string, BaselineEntry> = {}
      let deferred = false
      for (const id of activeIds) {
        if (!Object.prototype.hasOwnProperty.call(changes, id)) continue
        delete changes[id]
        deferred = true
        const record = initial.get(id)
        const snapshot = record && persistable(record)
        // 未同步的快照只用于判断本地记录是否变化，不能压过云端时间戳。
        if (snapshot) baseline[id] = { hlc: '', hash: hashValue(snapshot) }
      }
      return { changes, baseline, deferred }
    },
    // 保留在读取同步快照期间继续变化的本机状态。
    getKeptIds: (current: T[]) => {
      const kept = new Set(activeIds)
      const currentIds = new Set(current.map((record) => record.id))
      for (const record of current) if (initial.get(record.id) !== record) kept.add(record.id)
      for (const id of initial.keys()) if (!currentIds.has(id)) kept.add(id)
      return kept
    },
  }
}

export async function reconcileTaskDomainAndImages({
  storage,
  taskPull,
  localSync,
  activeVaultId,
  needFullBlobVerify,
  concurrency,
  signal,
  bumpHlc,
  knownRemoteBlobs,
  favoriteCollections,
  defaultFavoriteCollectionId,
  imageSourceUrls,
  onLocalImagesVerified,
}: {
  storage: SyncStorage
  taskPull: RemoteDomainPull
  localSync: LocalSyncState
  activeVaultId: string | null
  needFullBlobVerify: boolean
  concurrency: number
  signal: AbortSignal
  bumpHlc: () => string
  knownRemoteBlobs: Set<string>
  favoriteCollections: FavoriteCollection[]
  defaultFavoriteCollectionId: string | null
  imageSourceUrls: Record<string, string>
  onLocalImagesVerified: () => void
}): Promise<TaskDomainReconcileResult> {
  const current = useStore.getState()
  const activeTasks = current.tasks.filter(isTaskActive)
  const activeTaskConversationIds = new Set(activeTasks.map((task) => task.agentConversationId))
  const activeRoundIds = new Set(activeTasks.map((task) => task.agentRoundId).filter(Boolean))
  for (const conversation of current.agentConversations) {
    for (const round of conversation.rounds) if (round.status === 'running') activeRoundIds.add(round.id)
  }
  const activeRoundTaskIds = new Set(current.agentConversations.flatMap((conv) => conv.rounds
    .filter((round) => activeRoundIds.has(round.id)).flatMap((round) => round.outputTaskIds)))
  const tasks = trackLocalSyncRecords(current.tasks, (task) =>
    isTaskActive(task) || activeRoundIds.has(task.agentRoundId) || activeRoundTaskIds.has(task.id),
  )
  const conversations = trackLocalSyncRecords(current.agentConversations, (conversation) =>
    activeTaskConversationIds.has(conversation.id)
    || (Array.isArray(conversation.rounds) && conversation.rounds.some((round) => round?.status === 'running')),
  )
  const storedTasks = tasks.excludeActive(await getAllTasks()).map(getPersistableTask)
  const rawConversations = (await getAllAgentConversations()).filter((conversation) => typeof conversation?.id === 'string')
  const storedConversations = getPersistableAgentConversations(
    normalizeAgentConversations(conversations.excludeActive(rawConversations))
      .filter((conv) => !isEmptyAgentConversation(conv)),
  )
  const localTaskMap = Object.fromEntries(storedTasks.map((t) => [t.id, t]))
  const preDownloadTasksById = new Map(storedTasks.map((t) => [t.id, t]))
  const localFavMap = Object.fromEntries(favoriteCollections.map((c) => [c.id, c]))
  const localConvMap = Object.fromEntries(storedConversations.map((c) => [c.id, c]))
  const preDownloadConversationsById = new Map(storedConversations.map((c) => [c.id, c]))

  const remoteTasks = tasks.deferRemote(taskPull.changes.tasks, getPersistableTask)
  const remoteConversations = conversations.deferRemote(
    taskPull.changes.agentConversations,
    (conversation) => getPersistableAgentConversations(normalizeAgentConversations([conversation]))[0],
    hashConversationContent,
  )
  const remoteChangesDeferred = remoteTasks.deferred || remoteConversations.deferred

  const taskRes = reconcileEntityMap('tasks', localTaskMap, remoteTasks.changes, localSync, bumpHlc)
  const favRes = reconcileEntityMap('favoriteCollections', localFavMap, taskPull.changes.favoriteCollections, localSync, bumpHlc)
  const localFavMetaDiff = diffSingleton(
    { defaultFavoriteCollectionId },
    localSync.baseline.favoriteMeta,
    bumpHlc,
  )
  const favMetaRes = resolveSingleton(
    { defaultFavoriteCollectionId },
    localSync.baseline.favoriteMeta,
    localFavMetaDiff,
    taskPull.changes.favoriteMeta,
  )
  const convBaseline = upgradeConversationBaseline(storedConversations, localSync.baseline.agentConversations)
  const convRes = reconcileEntityMap('agentConversations', localConvMap, remoteConversations.changes, localSync, bumpHlc, hashConversationContent, convBaseline)

  const sanitizedTasksMap: Record<string, TaskRecord> = {}
  for (const [id, task] of Object.entries(taskRes.items)) {
    sanitizedTasksMap[id] = sanitizeIncomingTask(task)
  }
  const mergedTasksList = Object.values(sanitizedTasksMap).sort((a, b) => b.createdAt - a.createdAt)
  const deletedTaskIds = Object.keys(localTaskMap).filter((id) => !(id in sanitizedTasksMap))
  const deletedConversationIds = Object.keys(localConvMap).filter((id) => !(id in convRes.items))
  const tasksToPut = Array.from(taskRes.remoteUpdatedIds)
    .map((id) => sanitizedTasksMap[id])
    .filter((task): task is TaskRecord => Boolean(task))

  const mergedFavoriteCollections = Object.values(favRes.items).sort((a, b) => a.createdAt - b.createdAt)
  const mergedAgentConversations = normalizeAgentConversations(Object.values(convRes.items))
    .filter((conv) => !isEmptyAgentConversation(conv))
    .sort((a, b) => b.updatedAt - a.updatedAt)

  const outboundTasks = Object.values(taskRes.outbound).map((r) => r.value).filter((v): v is TaskRecord => Boolean(v))
  const outboundConversations = Object.values(convRes.outbound).map((r) => r.value).filter((v): v is AgentConversation => Boolean(v))
  const outboundReferencedImageIds = collectReferencedImageIds(outboundTasks, outboundConversations)
  const allMergedReferencedIds = collectReferencedImageIds(mergedTasksList, mergedAgentConversations)
  const allReferencedList = Array.from(new Set([...outboundReferencedImageIds, ...allMergedReferencedIds]))
  const localImageIds = isTauri
    ? await getExistingImageIds(allReferencedList)
    : new Set(await getAllImageIds())

  const imageSourceUrlsPatch: Record<string, string> = {}
  for (const id of allMergedReferencedIds) {
    const remoteSourceUrl = taskPull.changes.images[id]?.sourceUrl
    // 压实快照会重复携带旧链接，本机清除后只回填远端新链接。
    if (!imageSourceUrls[id] && isHttpUrl(remoteSourceUrl) && remoteSourceUrl !== localSync.remoteImages[id]?.sourceUrl) {
      imageSourceUrlsPatch[id] = remoteSourceUrl
    }
  }

  const remoteImagesMap: Record<string, SyncImageMeta> = {
    ...localSync.remoteImages,
    ...taskPull.changes.images,
  }
  const imagesToUploadMeta: Record<string, SyncImageMeta> = {}
  const uploadSourceIds = needFullBlobVerify ? allMergedReferencedIds : outboundReferencedImageIds
  const uploadCandidates = Array.from(uploadSourceIds).filter((id) => localImageIds.has(id))
  const missingOutboundImageIds = Array.from(outboundReferencedImageIds).filter(
    (id) => !localImageIds.has(id) && !remoteImagesMap[id],
  )
  if (missingOutboundImageIds.length) {
    throw new MissingLocalSyncImagesError(missingOutboundImageIds, outboundTasks, outboundConversations)
  }

  let uploadedImages = 0
  if (uploadCandidates.length) {
    let uploadedDone = 0
    updateDataProgress('上传图片', 0, uploadCandidates.length, 'image')
    await runWithConcurrency(uploadCandidates, concurrency, signal, async (imageId, workerSignal) => {
      const binary = await readLocalImageBytes(imageId)
      if (!binary) {
        if (!remoteImagesMap[imageId]) {
          throw new MissingLocalSyncImagesError(
            [imageId],
            needFullBlobVerify ? mergedTasksList : outboundTasks,
            needFullBlobVerify ? mergedAgentConversations : outboundConversations,
          )
        }
        return
      }
      const blobHash = await sha256HexAsync(binary.bytes)
      const effectiveSourceUrl = imageSourceUrls[imageId] || imageSourceUrlsPatch[imageId]
      const meta: SyncImageMeta = {
        id: imageId,
        blobHash,
        mime: binary.mime,
        width: binary.width,
        height: binary.height,
        source: binary.source,
        createdAt: binary.createdAt,
        ...(isHttpUrl(effectiveSourceUrl) ? { sourceUrl: effectiveSourceUrl } : {}),
      }
      if (outboundReferencedImageIds.has(imageId) || !remoteImagesMap[imageId]) {
        imagesToUploadMeta[imageId] = meta
        remoteImagesMap[imageId] = meta
      }

      if (!knownRemoteBlobs.has(blobHash)) {
        const remoteKey = blobHashToRemoteKey(blobHash)
        const exists = await storage.head(remoteKey, workerSignal)
        if (!exists) {
          await storage.put(remoteKey, binary.bytes, binary.mime || 'application/octet-stream', workerSignal)
          uploadedImages++
        }
        knownRemoteBlobs.add(blobHash)
      }
      updateDataProgress('上传图片', ++uploadedDone, uploadCandidates.length, 'image')
    })
  }
  onLocalImagesVerified()

  const missingImageMetas = Array.from(allMergedReferencedIds)
    .filter((id) => !localImageIds.has(id))
    .map((id) => remoteImagesMap[id])
    .filter((meta): meta is SyncImageMeta => Boolean(meta?.blobHash))

  let downloadedImages = 0
  const importedImageIds: string[] = []
  if (missingImageMetas.length) {
    let downloadDone = 0
    updateDataProgress('下载图片', 0, missingImageMetas.length, 'image')
    await runWithConcurrency(missingImageMetas, concurrency, signal, async (meta, workerSignal) => {
      const remoteKey = blobHashToRemoteKey(meta.blobHash)
      const bytes = await storage.get(remoteKey, workerSignal)
      if (!bytes) throw new Error(t('cloudSync.missingRemoteImageAborted', { hash: meta.blobHash.slice(0, 12) }))
      const actualHash = await sha256HexAsync(bytes)
      if (actualHash !== meta.blobHash) {
        throw new Error(t('cloudSync.remoteImageChecksumFailed', { hash: meta.blobHash.slice(0, 12) }))
      }
      const dataUrl = payloadToDataUrl(meta.mime, bytes)
      await putImage({
        id: meta.id,
        dataUrl,
        createdAt: meta.createdAt,
        source: meta.source,
        width: meta.width,
        height: meta.height,
      })
      cacheImage(meta.id, dataUrl)
      if (isHttpUrl(meta.sourceUrl)) {
        imageSourceUrlsPatch[meta.id] = meta.sourceUrl
      }
      knownRemoteBlobs.add(meta.blobHash)
      importedImageIds.push(meta.id)
      downloadedImages++
      updateDataProgress('下载图片', ++downloadDone, missingImageMetas.length, 'image')
    })
  }

  const hasOutboundTasks = hasAnyEntityRecord(taskRes.outbound)
    || hasAnyEntityRecord(favRes.outbound)
    || Boolean(favMetaRes.outbound)
    || hasAnyEntityRecord(convRes.outbound)
    || Object.keys(imagesToUploadMeta).length > 0

  const outboundDelta: SyncDeltaFile | null = hasOutboundTasks
    ? {
      formatVersion: SYNC_FORMAT_VERSION,
      kind: 'delta',
      deviceId: localSync.deviceId,
      ...(activeVaultId ? { vaultId: activeVaultId } : {}),
      hlc: bumpHlc(),
      createdAt: Date.now(),
      changes: {
        tasks: taskRes.outbound,
        favoriteCollections: favRes.outbound,
        ...(favMetaRes.outbound ? { favoriteMeta: favMetaRes.outbound } : {}),
        agentConversations: convRes.outbound,
        images: imagesToUploadMeta,
      },
    }
    : null

  const latest = useStore.getState()
  const keptTaskIds = tasks.getKeptIds(latest.tasks)
  const keptConversationIds = conversations.getKeptIds(latest.agentConversations)
  const liveImageIds = collectReferencedImageIds(
    latest.tasks.filter((task) => keptTaskIds.has(task.id)),
    latest.agentConversations.filter((conversation) => keptConversationIds.has(conversation.id)),
  )
  for (const id of allMergedReferencedIds) liveImageIds.add(id)

  // 本机本次确实发出了任务或会话删除、且未丢失已有基线记录时，顺手计算已无存活引用的云端原图以便自动清理
  let cloudBlobsToDelete: string[] = []
  const hasOutboundRecordDeletion = Object.values(taskRes.outbound).some((r) => r.deleted)
    || Object.values(convRes.outbound).some((r) => r.deleted)
  if (hasOutboundRecordDeletion && !remoteChangesDeferred) {
    const allLiveBaselinePresent = Object.entries(taskRes.baseline).every(([id, entry]) => entry.deleted || id in sanitizedTasksMap)
      && Object.entries(convRes.baseline).every(([id, entry]) => entry.deleted || id in convRes.items)
    if (allLiveBaselinePresent) {
      const survivingBlobHashes = new Set<string>()
      for (const id of liveImageIds) {
        const hash = remoteImagesMap[id]?.blobHash?.toLowerCase()
        if (hash) survivingBlobHashes.add(hash)
      }
      const unreferencedHashes = new Set<string>()
      for (const meta of Object.values(localSync.remoteImages)) {
        const hash = meta?.blobHash?.toLowerCase()
        if (hash && BLOB_HASH_RE.test(hash) && !survivingBlobHashes.has(hash)) {
          unreferencedHashes.add(hash)
        }
      }
      cloudBlobsToDelete = Array.from(unreferencedHashes)
    }
  }

  const activeRemoteImages: Record<string, SyncImageMeta> = {}
  for (const id of liveImageIds) {
    if (remoteImagesMap[id]) activeRemoteImages[id] = remoteImagesMap[id]
  }

  return {
    baselinePatch: {
      tasks: { ...remoteTasks.baseline, ...taskRes.baseline },
      favoriteCollections: favRes.baseline,
      favoriteMeta: favMetaRes.baseline,
      agentConversations: { ...remoteConversations.baseline, ...convRes.baseline },
    },
    applyPayload: {
      tasks: mergedTasksList,
      tasksToPut,
      deletedTaskIds,
      preDownloadTasksById,
      favoriteCollections: mergedFavoriteCollections,
      defaultFavoriteCollectionId: favMetaRes.value.defaultFavoriteCollectionId,
      agentConversations: mergedAgentConversations,
      deletedConversationIds,
      preDownloadConversationsById,
      remoteUpdatedTaskIds: taskRes.remoteUpdatedIds,
      remoteUpdatedConversationIds: convRes.remoteUpdatedIds,
      imageSourceUrlsPatch,
      importedImageIds,
      getKeptTaskIds: tasks.getKeptIds,
      getKeptConversationIds: conversations.getKeptIds,
    },
    outboundDelta,
    uploadedTasks: Object.values(taskRes.outbound).filter((rec) => !rec.deleted).length,
    uploadedImages,
    downloadedImages,
    hasEntityChanges: taskRes.changed || favRes.changed || favMetaRes.changed || convRes.changed,
    remoteChangesDeferred,
    activeRemoteImages,
    cloudBlobsToDelete,
  }
}

export async function applySyncedTaskDomain(payload: TaskDomainApplyPayload): Promise<number> {
  const applied = await applyTaskDomainState({
    tasks: payload.tasks,
    tasksToPut: payload.tasksToPut,
    deletedTaskIds: payload.deletedTaskIds,
    favoriteCollections: payload.favoriteCollections,
    defaultFavoriteCollectionId: payload.defaultFavoriteCollectionId,
    agentConversations: payload.agentConversations,
    deletedConversationIds: payload.deletedConversationIds,
    hiddenTaskIdsToAdd: payload.remoteUpdatedTaskIds,
    hiddenConversationIdsToAdd: payload.remoteUpdatedConversationIds,
    imageSourceUrlsPatch: payload.imageSourceUrlsPatch,
    importedImageIds: payload.importedImageIds,
    getKeptTaskIds: payload.getKeptTaskIds,
    getKeptConversationIds: payload.getKeptConversationIds,
  })

  // 仅清理本次远端删除任务/会话释放、且本地不再被引用的图片
  if (applied.deletedTaskIds.length || applied.deletedConversationIds.length) {
    const releasedTasks = applied.deletedTaskIds
      .map((id) => payload.preDownloadTasksById.get(id))
      .filter((t): t is TaskRecord => Boolean(t))
    const releasedConvs = applied.deletedConversationIds
      .map((id) => payload.preDownloadConversationsById.get(id))
      .filter((c): c is AgentConversation => Boolean(c))
    const releasedImageIds = Array.from(collectReferencedImageIds(releasedTasks, releasedConvs))
    if (releasedImageIds.length) {
      const state = useStore.getState()
      if (hasActiveDataOperations(state.tasks, state.agentConversations, state.batchProgress)) {
        // 生成结果完成写入后，任务才会引用结果图片。
        const unsubscribe = useStore.subscribe((latest) => {
          if (hasActiveDataOperations(latest.tasks, latest.agentConversations, latest.batchProgress)) return
          unsubscribe()
          void deleteUnreferencedImageIds(releasedImageIds).catch((err) => console.warn('同步后清理本地未引用图片失败', err))
        })
      } else {
        await deleteUnreferencedImageIds(releasedImageIds)
      }
    }
  }
  return applied.updatedTaskCount
}

export function reconcileSettingsDomain({
  rawSettings,
  settingsPull,
  localSync,
  activeVaultId,
  bumpHlc,
}: {
  rawSettings: AppSettings
  settingsPull: RemoteDomainPull
  localSync: LocalSyncState
  activeVaultId: string | null
  bumpHlc: () => string
}): SettingsDomainReconcileResult {
  const currentSettings = normalizeSettings(rawSettings)
  const presetConfig = getPresetConfig()
  const presetProfileIds = getPresetProfileIds()
  const deletionPrevented = isPresetConfigDeletionPrevented()

  const rawRemoteProfiles = sanitizeRemoteProfilesMap(settingsPull.changes.profiles)
  const remoteProfiles: Record<string, SyncEntityRecord<ApiProfile>> = {}
  for (const [id, rec] of Object.entries(rawRemoteProfiles)) {
    if (deletionPrevented && rec.deleted && presetProfileIds.has(id)) continue
    remoteProfiles[id] = rec
  }

  const rawRemoteProviders = settingsPull.changes.customProviders ?? {}
  const remoteProviders: Record<string, SyncEntityRecord<CustomProviderDefinition>> = {}
  for (const [id, rec] of Object.entries(rawRemoteProviders)) {
    if (rec.deleted && isPresetProviderDeletionPrevented(id, currentSettings.profiles)) continue
    remoteProviders[id] = rec
  }

  const isFirstSettingsSync = Object.keys(localSync.baseline.profiles).length === 0
  const localProfiles = Object.fromEntries(currentSettings.profiles
    .filter((p) => {
      // 已同步的配置即使为空，也可能是用户主动清空了密钥。
      const entry = localSync.baseline.profiles[p.id]
      return (entry && !entry.deleted) || !isDefaultOpenAIProfile(p)
    })
    .map((p) => [p.id, stripProfileDefaultFlag(p)]))
  const localProviders = Object.fromEntries(currentSettings.customProviders.map((p) => [p.id, p]))
  const localPrefs = extractSyncSettingsPreferences(currentSettings)

  const profileRes = reconcileEntityMap('profiles', localProfiles, remoteProfiles, localSync, bumpHlc)
  const providerRes = reconcileEntityMap('customProviders', localProviders, remoteProviders, localSync, bumpHlc)
  const prefsBaseline = upgradePreferenceBaseline(localPrefs, localSync.baseline.settingsPrefs)
  const localPrefsDiff = diffSingleton(localPrefs, prefsBaseline, bumpHlc)
  const prefsRes = resolveSingleton(localPrefs, prefsBaseline, localPrefsDiff, settingsPull.changes.settingsPrefs)

  const nextProviders = Object.values(providerRes.items)
  const validProviderIds = new Set([...BUILT_IN_PROVIDER_IDS, ...nextProviders.map((p) => p.id)])
  const sanitizedProfilesMap: Record<string, ApiProfile> = {}
  for (const [id, profile] of Object.entries(profileRes.items)) {
    sanitizedProfilesMap[id] = validProviderIds.has(profile.provider)
      ? profile
      : { ...profile, provider: 'openai' }
  }
  validateIncomingSettingsSafety(Object.values(sanitizedProfilesMap), nextProviders)

  // 首次打开升级后的预置部署并同步时，同目标预置保留云端密钥与所选模型，同时保留本端最新预置参数
  let presetRefreshed = false
  if (isFirstSettingsSync && presetConfig?.profiles.length) {
    for (const preset of presetConfig.profiles) {
      const incoming = sanitizedProfilesMap[preset.id]
      if (!incoming || !isSamePresetTarget(preset, incoming)) continue
      const refreshed = {
        ...stripProfileDefaultFlag(preset),
        apiKey: incoming.apiKey,
        selectedModel: incoming.selectedModel ?? preset.selectedModel,
      }
      if (hashEntity(refreshed) !== hashEntity(incoming)) {
        sanitizedProfilesMap[preset.id] = refreshed
        presetRefreshed = true
      }
    }
  }

  const nextProfiles = applyProfileOrder(Object.values(sanitizedProfilesMap), prefsRes.value.profileOrder)
  const settingsUpdated = profileRes.changed || providerRes.changed || prefsRes.changed || presetRefreshed
  const mergedSettings = settingsUpdated
    ? normalizeSettings({
      ...currentSettings,
      ...prefsRes.value,
      customProviders: nextProviders,
      // 空数组会触发旧版配置迁移，沿用已删配置的顶层地址和密钥。
      profiles: nextProfiles.length ? nextProfiles : [createDefaultOpenAIProfile()],
      ...pickSettingFields(currentSettings, LOCAL_ONLY_SETTING_KEYS),
    })
    : null

  const hasOutboundSettings = hasAnyEntityRecord(profileRes.outbound)
    || hasAnyEntityRecord(providerRes.outbound)
    || Boolean(prefsRes.outbound)

  const outboundDelta: SyncDeltaFile | null = hasOutboundSettings
    ? {
      formatVersion: SYNC_FORMAT_VERSION,
      kind: 'delta',
      deviceId: localSync.deviceId,
      ...(activeVaultId ? { vaultId: activeVaultId } : {}),
      hlc: bumpHlc(),
      createdAt: Date.now(),
      changes: {
        tasks: {},
        favoriteCollections: {},
        agentConversations: {},
        images: {},
        profiles: profileRes.outbound,
        customProviders: providerRes.outbound,
        ...(prefsRes.outbound ? { settingsPrefs: prefsRes.outbound } : {}),
      },
    }
    : null

  return {
    baselinePatch: {
      profiles: profileRes.baseline,
      customProviders: providerRes.baseline,
      settingsPrefs: { ...prefsRes.baseline, keys: SYNC_PREFERENCE_SETTING_KEYS },
    },
    mergedSettings,
    settingsUpdated,
    outboundDelta,
  }
}

export function applySyncedSettingsAndCalibrateBaseline(
  mergedSettings: AppSettings,
  baseline: SyncBaseline,
): SyncBaseline {
  syncPresetVisibility(
    Object.entries(baseline.profiles).map(([id, entry]) => [id, Boolean(entry.deleted)]),
    Object.entries(baseline.customProviders).map(([id, entry]) => [id, Boolean(entry.deleted)]),
  )
  useStore.getState().setSettings(mergedSettings)
  const settled = normalizeSettings(useStore.getState().settings)

  const calibratedProfiles = { ...baseline.profiles }
  for (const profile of settled.profiles) {
    const existing = calibratedProfiles[profile.id]
    if (existing && !existing.deleted) {
      calibratedProfiles[profile.id] = { hlc: existing.hlc, hash: hashEntity(stripProfileDefaultFlag(profile)) }
    }
  }
  const calibratedProviders = { ...baseline.customProviders }
  for (const provider of settled.customProviders) {
    const existing = calibratedProviders[provider.id]
    if (existing) {
      calibratedProviders[provider.id] = { hlc: existing.hlc, hash: hashEntity(provider) }
    }
  }
  return {
    ...baseline,
    profiles: calibratedProfiles,
    customProviders: calibratedProviders,
    settingsPrefs: baseline.settingsPrefs
      ? { ...baseline.settingsPrefs, hash: hashEntity(extractSyncSettingsPreferences(settled)) }
      : undefined,
  }
}
