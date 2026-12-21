import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { usePopoverDismiss } from '../../hooks/usePopoverDismiss'
import { useVerticalDragReorder } from '../../hooks/useVerticalDragReorder'
import { t } from '../../lib/i18n'
import { ensureImageCached, getCachedImage } from '../../lib/imageCache'
import { isPrivacyHiddenTask } from '../../lib/privacyMode'
import { getTaskPromptText, stripImageMentionMarkers } from '../../lib/promptImageMentions'
import { isRunningGalleryTask, useStore } from '../../store'
import { getTaskApiProfileName } from '../../store/helpers'
import { ChevronDownIcon, ChevronRightIcon, DragHandleIcon, TrashIcon } from '../icons'
import type { GalleryQueueJob } from '../../types'
import { deleteGalleryJob, moveGalleryJob } from '../../runtime/galleryQueue'
import { TooltipButton } from '../TooltipButton'
import MarkupOverlay from './markupOverlay'
import { CHIP_BASE_CLASS, CHIP_IDLE_CLASS } from './paramPopoverChip'

function QueueReferenceImage({ image }: { image: GalleryQueueJob['inputImages'][number] }) {
  const [src, setSrc] = useState(() => getCachedImage(image.id))
  useEffect(() => {
    let canceled = false
    void ensureImageCached(image.id).then((dataUrl) => {
      if (!canceled) setSrc(dataUrl)
    }).catch((err) => console.warn('读取参考图失败', err))
    return () => { canceled = true }
  }, [image.id])

  return (
    <div className="relative h-20 w-20 overflow-hidden rounded-lg border border-line">
      {src && <img src={src} alt={t('common.referenceImages')} className="h-full w-full object-contain" />}
      {image.markupImageId && <MarkupOverlay imageId={image.markupImageId} className="object-contain" />}
    </div>
  )
}

export default function GalleryQueue() {
  const jobs = useStore((s) => s.galleryQueue)
  const tasks = useStore((s) => s.tasks)
  const privacyMode = useStore((s) => s.privacyMode)
  const setDetailTaskId = useStore((s) => s.setDetailTaskId)
  const [open, setOpen] = useState(false)
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const rootRef = useRef<HTMLElement>(null)
  const keyboardMoveRef = useRef<HTMLButtonElement | null>(null)
  const panelId = useId()

  const visible = privacyMode ? jobs.filter((job) => job.queuedAt >= privacyMode.startedAt) : jobs
  const waitingIds = visible.filter((job) => !job.running).map((job) => job.id)
  const reorder = useVerticalDragReorder({
    disabled: !open || waitingIds.length < 2,
    onReorder: (id, targetId, position) => void moveGalleryJob(id, { targetId, position }),
  })
  useLayoutEffect(() => {
    const button = keyboardMoveRef.current
    keyboardMoveRef.current = null
    if (button && button === document.activeElement) button.scrollIntoView({ block: 'nearest' })
  }, [jobs])
  const queuedTaskIds = new Set(visible.flatMap((job) => Object.values(job.taskIds)))
  const linkedTasks = new Map(tasks
    .filter((task) => queuedTaskIds.has(task.id) && !isPrivacyHiddenTask(privacyMode, task))
    .map((task) => [task.id, task]))
  const running = tasks
    .filter((task) => isRunningGalleryTask(task) && !queuedTaskIds.has(task.id) && !isPrivacyHiddenTask(privacyMode, task))
    .map((task) => ({ id: task.id, prompt: task.prompt, model: task.apiModel, running: true, taskId: task.id, job: null }))
  const rows = [...running, ...visible.map((job) => ({
    id: job.id,
    prompt: job.prompts[0],
    model: job.request.comparisonTargets ? t('modelPicker.modelCount', { count: job.request.comparisonTargets.length }) : job.model,
    running: job.running,
    taskId: job.prompts.length === 1 && (job.request.comparisonTargets?.length ?? 1) === 1
      ? linkedTasks.get(job.taskIds[0] ?? '')?.id : undefined,
    job,
  }))]
  const close = () => {
    setOpen(false)
    setExpandedId(null)
  }
  usePopoverDismiss(open && rows.length > 0, [rootRef], close)
  if (!rows.length) {
    if (open) close()
    return null
  }

  const openTask = (id: string) => {
    close()
    setDetailTaskId(id)
  }

  return (
    <section ref={rootRef} aria-label={t('galleryQueue.jobQueue')} className="shrink-0">
      <button
        type="button"
        aria-controls={open ? panelId : undefined}
        aria-expanded={open}
        className={`flex items-center gap-1.5 ${CHIP_BASE_CLASS} ${CHIP_IDLE_CLASS} focus-visible:ring-2 focus-visible:ring-blue-500`}
        onClick={() => open ? close() : setOpen(true)}
      >
        <span>{t('galleryQueue.jobQueue')}</span>
        <span className="font-semibold tabular-nums">{rows.length}</span>
        <ChevronDownIcon aria-hidden="true" className={`h-3.5 w-3.5 ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <ol
          id={panelId}
          aria-live="polite"
          className="popover-panel custom-scrollbar absolute bottom-full right-0 z-40 mb-2 max-h-[min(24rem,45dvh)] w-[min(24rem,calc(100vw-3.25rem))] space-y-1 overflow-y-auto overscroll-contain rounded-xl p-1.5 text-xs animate-dropdown-up"
        >
          {rows.map(({ id, prompt, model, running, taskId, job }) => {
            const movable = Boolean(job && !running && waitingIds.length > 1)
            return (
              <li
                key={id}
                {...(movable ? reorder.getItemProps(id) : {})}
                className={`relative ${reorder.draggedId === id ? 'opacity-40' : ''}`}
              >
                {movable && reorder.overId === id && (
                  <div aria-hidden="true" className={`pointer-events-none absolute inset-x-0 z-10 h-0.5 rounded-full bg-blue-500 ${reorder.dropPosition === 'before' ? 'top-0' : 'bottom-0'}`} />
                )}
                <div className="flex items-center">
                  <button
                    type="button"
                    aria-expanded={taskId ? undefined : expandedId === id}
                    aria-keyshortcuts={movable ? 'ArrowUp ArrowDown' : undefined}
                    onClick={() => taskId ? openTask(taskId) : setExpandedId(expandedId === id ? null : id)}
                    onKeyDown={movable ? (e) => {
                      if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return
                      e.preventDefault()
                      const direction = e.key === 'ArrowUp' ? -1 : 1
                      if (!waitingIds[waitingIds.indexOf(id) + direction]) return
                      keyboardMoveRef.current = e.currentTarget
                      void moveGalleryJob(id, direction)
                    } : undefined}
                    className={`flex min-w-0 flex-1 items-center gap-2 rounded-lg px-2 py-2 text-left hover:bg-fill focus-visible:outline-blue-500 ${movable ? 'focus:bg-fill' : ''}`}
                  >
                    <span className={running ? 'shrink-0 font-medium text-tone-blue' : 'shrink-0 text-fg-muted'}>
                      {running ? t('galleryQueue.running') : t('galleryQueue.waiting')}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-fg-body">{stripImageMentionMarkers(prompt)}</span>
                    {job && job.prompts.length > 1 && <span className="shrink-0 text-fg-muted">{t('galleryQueue.batchPrompts', { promptCount: job.prompts.length })}</span>}
                    <span className="hidden max-w-[25%] truncate text-fg-muted sm:block">{model}</span>
                    <ChevronRightIcon aria-hidden="true" className={`h-3.5 w-3.5 shrink-0 text-fg-muted ${expandedId === id ? 'rotate-90' : ''}`} />
                  </button>
                  {movable && (
                    <div className="flex shrink-0 items-center">
                      <div
                        {...reorder.getHandleProps(id)}
                        aria-label={t('common.dragToReorder')}
                        className="touch-none select-none rounded p-1.5 text-fg-muted cursor-grab hover:bg-fill active:cursor-grabbing"
                      >
                        <DragHandleIcon aria-hidden="true" className="h-3.5 w-3.5" />
                      </div>
                      <TooltipButton
                        tooltip={t('galleryQueue.moveUp')}
                        className="rounded p-1.5 text-fg-muted hover:bg-fill disabled:opacity-30"
                        disabled={waitingIds[0] === id}
                        onClick={() => void moveGalleryJob(id, -1)}
                      >
                        <ChevronDownIcon aria-hidden="true" className="h-3.5 w-3.5 rotate-180" />
                      </TooltipButton>
                      <TooltipButton
                        tooltip={t('galleryQueue.moveDown')}
                        className="rounded p-1.5 text-fg-muted hover:bg-fill disabled:opacity-30"
                        disabled={waitingIds[waitingIds.length - 1] === id}
                        onClick={() => void moveGalleryJob(id, 1)}
                      >
                        <ChevronDownIcon aria-hidden="true" className="h-3.5 w-3.5" />
                      </TooltipButton>
                    </div>
                  )}
                  {job && !running && (
                    <TooltipButton
                      tooltip={t('galleryQueue.deleteJob')}
                      wrapperClassName="relative inline-flex shrink-0"
                      className="rounded p-1.5 text-fg-muted hover:bg-danger-hover hover:text-tone-red"
                      onClick={() => void deleteGalleryJob(id)}
                    >
                      <TrashIcon aria-hidden="true" className="h-3.5 w-3.5" />
                    </TooltipButton>
                  )}
                </div>
                {job && expandedId === id && (
                  <div className="space-y-2 rounded-lg bg-fill px-2 py-2">
                    {job.prompts.map((text, idx) => {
                      const targetCount = job.request.comparisonTargets?.length ?? 1
                      const results = Array.from({ length: targetCount }, (_, targetIdx) =>
                        linkedTasks.get(job.taskIds[idx * targetCount + targetIdx] ?? '')).filter((task) => task !== undefined)
                      return (
                        <div key={idx} className="flex items-start gap-2">
                          <p data-selectable-text className="min-w-0 flex-1 whitespace-pre-wrap break-words text-fg-body">
                            {getTaskPromptText(text, job.inputImages.length)}
                          </p>
                          {results.length > 0 && (
                            <div className="flex max-w-[48%] shrink-0 flex-col items-end">
                              {results.map((task) => {
                                const label = job.request.comparisonTargets
                                  ? [task.apiModel, task.apiProfileName && getTaskApiProfileName(task)].filter(Boolean).join(' · ')
                                  : t('galleryQueue.openTask')
                                return (
                                  <button
                                    key={task.id}
                                    type="button"
                                    aria-label={job.request.comparisonTargets ? `${t('galleryQueue.openTask')} · ${label}` : undefined}
                                    className="max-w-full truncate rounded px-1.5 text-tone-blue hover:bg-fill-hover"
                                    onClick={() => openTask(task.id)}
                                  >
                                    {label}
                                  </button>
                                )
                              })}
                            </div>
                          )}
                        </div>
                      )
                    })}
                    {job.inputImages.length > 0 && (
                      <div>
                        <p className="mb-1 text-fg-muted">{t('common.referenceImages')}</p>
                        <div className="flex flex-wrap gap-1.5">
                          {job.inputImages.map((image) => <QueueReferenceImage key={image.id} image={image} />)}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </li>
            )
          })}
        </ol>
      )}
    </section>
  )
}
