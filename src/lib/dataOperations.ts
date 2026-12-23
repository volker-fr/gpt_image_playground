import type { AgentConversation, BatchProgress, GalleryQueueJob, TaskRecord } from '../types'
import { useSettingsDataTransfer } from './dataProgress'
import { getTaskRecoveryKind, isTaskActive } from './taskState'

export type DataOperationMode = NonNullable<ReturnType<typeof useSettingsDataTransfer.getState>['mode']>

let dataTransfers = 0

export function hasActiveDataOperations(
  tasks: TaskRecord[],
  agentConversations: AgentConversation[],
  batchProgress?: BatchProgress | null,
  galleryQueue: GalleryQueueJob[] = [],
) {
  return Boolean(batchProgress)
    || galleryQueue.length > 0
    || tasks.some(isTaskActive)
    || agentConversations.some((conversation) => conversation.rounds.some((round) => round.status === 'running'))
}

/**
 * 关闭客户端会中断、且重启后无法恢复的操作：无法恢复的运行中任务、运行中的 Agent 轮次、数据操作，
 * 以及直接提交的批量中尚未开始的提示词（画廊队列的剩余提示词已保存）
 */
export function hasInterruptibleOperations(tasks: TaskRecord[], agentConversations: AgentConversation[], batchProgress: BatchProgress | null, galleryQueue: GalleryQueueJob[] = []) {
  return dataTransfers > 0
    || Boolean(batchProgress && batchProgress.started < batchProgress.total && !galleryQueue.some((job) => job.running && job.request.batchLimit))
    || tasks.some((task) => task.status === 'running' && !getTaskRecoveryKind(task))
    || agentConversations.some((conversation) => conversation.rounds.some((round) => round.status === 'running'))
}

/** 记录进行中的数据导入导出、清空、ZIP 打包和图片保存，客户端关闭窗口时据此提示 */
export async function trackDataTransfer<T>(run: () => Promise<T>) {
  dataTransfers++
  try {
    return await run()
  } finally {
    dataTransfers--
  }
}

/** 互斥执行数据导入导出、清空或云同步操作，统一处理占用标记、关窗保护与结束复位 */
export async function runExclusiveDataOperation<T>(
  mode: DataOperationMode,
  run: () => Promise<T>,
  onBusy: () => T,
): Promise<T> {
  if (useSettingsDataTransfer.getState().mode) return onBusy()
  useSettingsDataTransfer.setState({ mode })
  try {
    return await trackDataTransfer(run)
  } finally {
    useSettingsDataTransfer.setState({ mode: null })
  }
}
