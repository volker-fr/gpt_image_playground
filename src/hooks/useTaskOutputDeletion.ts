import { useCallback, useEffect, useRef } from 'react'
import type { TaskRecord } from '../types'
import { removeTask, removeTaskOutput, useStore } from '../store'
import { getTopDialog } from '../lib/dialogLayers'
import { t } from '../lib/i18n'
import { getTaskOutputSlots } from '../lib/taskState'

interface Options {
  taskId: string | null
  taskOrder: TaskRecord[]
  layer?: HTMLElement | null
  fullscreen?: boolean
  setPendingTask?: (task: TaskRecord | null) => void
}

let deletingOutput = false

function getNextOutput(taskId: string, imageIndex: number, updated: TaskRecord | undefined, taskOrder: TaskRecord[], tasks: TaskRecord[]) {
  if (updated?.outputImages[imageIndex]) return { task: updated, imageIndex }

  const currentIndex = taskOrder.findIndex((item) => item.id === taskId)
  const tasksById = new Map(tasks.map((item) => [item.id, item]))
  const next = currentIndex < 0 ? undefined : taskOrder.slice(currentIndex + 1)
    .map((candidate) => tasksById.get(candidate.id))
    .find((item) => item?.outputImages.length)
  if (next) return { task: next, imageIndex: 0 }

  if (updated?.outputImages.length) return { task: updated, imageIndex: updated.outputImages.length - 1 }

  const previous = currentIndex < 0 ? undefined : taskOrder.slice(0, currentIndex).reverse()
    .map((candidate) => tasksById.get(candidate.id))
    .find((item) => item?.outputImages.length)
  return previous ? { task: previous, imageIndex: previous.outputImages.length - 1 } : null
}

function getDeletionTarget(taskId: string, fullscreen: boolean) {
  const state = useStore.getState()
  const context = state.lightboxContext
  const imageId = state.lightboxImageId
  if (fullscreen) {
    if (!imageId || context?.type !== 'task-output' || context.taskId !== taskId) return
  } else if (imageId || state.detailTaskId !== taskId) {
    return
  }

  const task = state.tasks.find((item) => item.id === taskId)
  if (task?.status !== 'done') return
  const slots = getTaskOutputSlots(task)
  const detailSlot = state.detailTaskId === taskId ? slots[Math.min(state.detailTaskImageIndex, slots.length - 1)] : undefined
  const output = fullscreen && detailSlot?.imageId !== imageId ? slots.find((slot) => slot.imageId === imageId) : detailSlot
  if (!output || (!output.imageId && slots.length === 1)) return
  return { state, task, slots, output }
}

export function useTaskOutputDeletion({ taskId, taskOrder, layer = null, fullscreen = false, setPendingTask }: Options) {
  const taskOrderRef = useRef(taskOrder)
  taskOrderRef.current = taskOrder

  const requestDeleteOutput = useCallback((event?: KeyboardEvent) => {
    if (!taskId || deletingOutput) return
    const requested = getDeletionTarget(taskId, fullscreen)
    if (!requested || requested.state.confirmDialog || (event && !requested.output.imageId)) return
    event?.preventDefault()

    const wholeTask = requested.slots.length === 1
    const deleteOutput = async () => {
      if (deletingOutput) return false
      const target = getDeletionTarget(taskId, fullscreen)
      if (!target) return true
      const { state, task, slots, output } = target
      if (state.lightboxContext !== requested.state.lightboxContext || state.detailTaskSource !== requested.state.detailTaskSource ||
        output.requestIndex !== requested.output.requestIndex || output.imageId !== requested.output.imageId ||
        output.error !== requested.output.error || output.remoteOutput?.url !== requested.output.remoteOutput?.url ||
        (slots.length === 1) !== wholeTask) return true

      const context = state.lightboxContext
      const imageId = state.lightboxImageId
      const taskOrder = taskOrderRef.current
      deletingOutput = true
      if (output.imageId) setPendingTask?.(task)
      try {
        if (wholeTask) {
          await removeTask(task)
        } else if (!await removeTaskOutput(taskId, output)) {
          return false
        }
      } catch (err) {
        console.error('删除结果失败', err)
        state.showToast(t('taskDeletion.couldNotDeleteTryAgain'), 'error')
      } finally {
        deletingOutput = false
        if (output.imageId) setPendingTask?.(null)
      }

      if (!output.imageId) return true

      const latest = useStore.getState()
      const updated = latest.tasks.find((item) => item.id === taskId)
      if (updated === task) return false
      if (fullscreen ? latest.lightboxContext !== context :
        latest.lightboxImageId || latest.detailTaskId !== taskId || latest.detailTaskSource !== state.detailTaskSource) return true

      let selectedIndex = -1
      if (fullscreen && latest.lightboxImageId && latest.lightboxImageId !== imageId) {
        selectedIndex = updated?.outputImages.indexOf(latest.lightboxImageId) ?? -1
      }
      if (!fullscreen && updated && latest.detailTaskImageIndex !== state.detailTaskImageIndex) {
        const selected = slots[latest.detailTaskImageIndex]
        if (selected?.imageId && selected.outputImageIndex !== output.outputImageIndex) {
          const index = selected.outputImageIndex - (selected.outputImageIndex > output.outputImageIndex ? 1 : 0)
          if (updated.outputImages[index] === selected.imageId) selectedIndex = index
        }
      }
      const next = updated && selectedIndex >= 0
        ? { task: updated, imageIndex: selectedIndex }
        : getNextOutput(taskId, output.outputImageIndex, updated,
          latest.detailTaskSource === state.detailTaskSource ? taskOrder : [], latest.tasks)

      if (next) {
        const slotIndex = getTaskOutputSlots(next.task).findIndex((slot) => slot.outputImageIndex === next.imageIndex)
        if (latest.detailTaskId) latest.setDetailTaskId(next.task.id, latest.detailTaskSource, slotIndex)
        if (fullscreen) latest.setLightboxImageId(next.task.outputImages[next.imageIndex], next.task.outputImages, null, {}, {
          type: 'task-output',
          taskId: next.task.id,
        })
      } else {
        if (!updated && latest.detailTaskId === taskId) latest.setDetailTaskId(null)
        if (fullscreen) latest.setLightboxImageId(null)
      }
      return true
    }

    if (requested.output.imageId && requested.state.settings.skipImageDeletionConfirmation) {
      void deleteOutput()
      return
    }
    requested.state.setConfirmDialog({
      title: t(wholeTask ? 'common.deleteTask' : 'taskMediaViewer.deleteResult'),
      message: t(wholeTask ? 'common.deleteThisTaskImagesUsedOnlyBy' : 'taskMediaViewer.deleteThisResult'),
      tone: 'danger',
      awaitAction: true,
      confirmOnEnter: Boolean(requested.output.imageId),
      busyText: t('taskMediaViewer.deleting'),
      action: deleteOutput,
    })
  }, [fullscreen, setPendingTask, taskId])

  useEffect(() => {
    if (!taskId) return

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.isComposing || event.metaKey) return
      if (event.key === 'Delete') {
        if (event.shiftKey || event.altKey || event.ctrlKey) return
      } else {
        if (event.key !== '#' || ((event.altKey || event.ctrlKey) && !event.getModifierState('AltGraph'))) return
      }
      if ((getTopDialog() ?? null) !== layer || useStore.getState().confirmDialog) return
      const target = event.target instanceof Element ? event.target : document.activeElement
      if (target?.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')) return
      requestDeleteOutput(event)
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [layer, requestDeleteOutput, taskId])

  return requestDeleteOutput
}
