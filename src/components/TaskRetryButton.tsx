import type { TaskRecord } from '../types'
import { t } from '../lib/i18n'
import { retryTask, useStore } from '../store'
import { RefreshIcon } from './icons'
import { TooltipButton } from './TooltipButton'

export default function TaskRetryButton({ task, inDetails = false, onRetry }: {
  task: TaskRecord
  inDetails?: boolean
  onRetry?: () => void
}) {
  const queued = useStore((s) => s.galleryQueue.some((job) => job.retrySourceIds?.includes(task.id)
    && (!s.privacyMode || job.queuedAt >= s.privacyMode.startedAt)))
  const layout = inDetails
    ? 'inline-flex items-center justify-center rounded-full border border-blue-200/80 px-3 py-1.5 dark:border-blue-400/20'
    : 'rounded-md p-1.5'
  const color = queued
    ? 'bg-tint-blue-strong text-tone-blue ring-1 ring-inset ring-blue-500/50'
    : inDetails
      ? 'bg-white/80 text-blue-500 hover:bg-tint-blue dark:bg-white/[0.04] dark:hover:bg-tint-blue'
      : 'text-fg-faint hover:bg-tint-blue hover:text-blue-500'

  return (
    <TooltipButton
      tooltip={queued ? t('galleryQueue.retryInQueue') : t('common.retryTask')}
      wrapperClassName={inDetails ? 'relative group' : undefined}
      className={`${layout} ${color} transition`}
      onClick={() => {
        void retryTask(task)
        onRetry?.()
      }}
    >
      <RefreshIcon className="h-4 w-4" />
    </TooltipButton>
  )
}
