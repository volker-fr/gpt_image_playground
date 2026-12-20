import { useEffect, useState, type RefObject } from 'react'
import type { TaskRecord } from '../../types'
import { ensureImageCached, getCachedImage } from '../../lib/imageCache'
import { t } from '../../lib/i18n'
import { getTaskPromptText } from '../../lib/promptImageMentions'
import { getTaskOutputSlots } from '../../lib/taskState'
import { ChevronDownIcon, ChevronRightIcon } from '../icons'
import MarkupOverlay from '../input/markupOverlay'
import TaskParamSummary from './TaskParamSummary'

function InputPreview({ imageId, label, markupId }: { imageId: string; label: string; markupId?: string | null }) {
  const cached = getCachedImage(imageId)
  const [src, setSrc] = useState(cached)

  useEffect(() => {
    if (cached) return
    let cancelled = false
    ensureImageCached(imageId).then((url) => {
      if (!cancelled) setSrc(url || '')
    }).catch((err) => {
      console.warn('预览输入图片加载失败:', err)
      if (!cancelled) setSrc('')
    })
    return () => { cancelled = true }
  }, [cached, imageId])

  return (
    <div className="relative aspect-[4/3] overflow-hidden rounded-lg border border-line bg-fill-subtle">
      {cached || src ? (
        <img src={cached || src} alt={label} className="size-full object-contain" loading="lazy" />
      ) : (
        <span className="grid size-full place-items-center px-1 text-center text-xs text-fg-muted">
          {src === '' ? t('markdownRenderer.imageNotAvailable') : '…'}
        </span>
      )}
      {markupId && (cached || src) && <MarkupOverlay key={markupId} imageId={markupId} className="object-contain" />}
    </div>
  )
}

interface LightboxDetailsProps {
  task: TaskRecord
  imageId: string
  imageSize: string
  showAll: boolean
  panelRef: RefObject<HTMLElement | null>
  onCollapse: () => void
}

export default function LightboxDetails({ task, imageId, imageSize, showAll, panelRef, onCollapse }: LightboxDetailsProps) {
  const inputs = task.inputImageIds ?? []
  const prompt = [task.promptHints?.prefix, getTaskPromptText(task.prompt, inputs.length), task.promptHints?.suffix].filter(Boolean).join('\n')
  const slot = showAll ? getTaskOutputSlots(task).find((item) => item.imageId === imageId) : undefined

  return (
    <aside
      ref={panelRef}
      data-lightbox-control
      id="lightbox-details"
      aria-label={t('lightbox.generationInputs')}
      className="relative z-10 flex max-h-[40dvh] min-h-0 shrink-0 flex-col border-t border-line bg-card text-fg shadow-xl md:max-h-none md:w-[clamp(17rem,28vw,26rem)] md:border-l md:border-t-0"
    >
      <button
        type="button"
        className="flex w-full shrink-0 items-center justify-between gap-3 border-b border-line px-4 py-3 text-left text-sm font-semibold hover:bg-fill-subtle md:px-5"
        aria-label={t('lightbox.hideDetails')}
        aria-expanded="true"
        aria-controls="lightbox-details"
        onClick={onCollapse}
      >
        {t('lightbox.generationInputs')}
        <ChevronDownIcon className="size-4 md:hidden" />
        <ChevronRightIcon className="hidden size-4 md:block" />
      </button>
      <div className="min-h-0 select-text space-y-4 overflow-y-auto overscroll-contain px-4 pb-[max(1rem,var(--safe-area-bottom))] pt-4 [scrollbar-gutter:stable] md:px-5">
        <section>
          <h3 className="mb-1 text-sm font-semibold">{t('lightbox.prompt')}</h3>
          <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-fg-body">{prompt || t('common.noPrompt')}</p>
        </section>
        {showAll && (
          <>
            {inputs.length > 0 && (
              <section className="border-t border-line pt-4">
                <h3 className="mb-2 text-sm font-semibold">{t('common.referenceImages')}</h3>
                <div className="grid grid-cols-2 gap-2">
                  {inputs.map((id, idx) => (
                    <InputPreview key={`${task.id}:${idx}:${id}`} imageId={id} label={`${t('common.referenceImages')} ${idx + 1}`} markupId={idx === 0 ? task.markupImageId : undefined} />
                  ))}
                </div>
              </section>
            )}
            {task.maskImageId && (
              <section className="border-t border-line pt-4">
                <h3 className="mb-2 text-sm font-semibold">{t('common.mask')}</h3>
                <div className="w-1/2 pr-1">
                  <InputPreview key={task.maskImageId} imageId={task.maskImageId} label={t('common.mask')} />
                </div>
              </section>
            )}
            <TaskParamSummary task={task} slot={slot} imageSize={imageSize} isAgentTask={task.sourceMode === 'agent' || Boolean(task.agentConversationId || task.agentRoundId)} layout="rows" />
          </>
        )}
      </div>
    </aside>
  )
}
