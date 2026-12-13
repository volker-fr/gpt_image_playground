import { useEffect, useState } from 'react'
import type { TaskRecord } from '../../types'
import { removeTaskOutput, retryTask, useStore } from '../../store'
import { copyTextToClipboard, getClipboardFailureMessage } from '../../lib/clipboard'
import { downloadImageEntriesAsZip, downloadImageIds, getDownloadErrorMessage, getImageZipEntries, notifyDownloadResult } from '../../lib/downloadImages'
import type { getTaskLifecycle, getTaskOutputSlots } from '../../lib/taskState'
import { dismissAllTooltips } from '../../lib/tooltipDismiss'
import { CodeIcon, CopyIcon, DownloadIcon, ExclamationIcon, HistoryIcon, LinkIcon, RefreshIcon, SpinnerIcon, TrashIcon } from '../icons'
import { TooltipButton } from '../TooltipButton'
import { t, translateMessage } from '../../lib/i18n'

interface PaginationProps {
  imageIndex: number
  setImageIndex: (index: number) => void
}

interface TaskMediaViewerProps extends PaginationProps {
  task: TaskRecord
  phase: ReturnType<typeof getTaskLifecycle>
  outputSlots: ReturnType<typeof getTaskOutputSlots>
  previewSrc: string
  imageRatio: string
  imageSize: string
  duration: string | null
  rawImageUrls: string[]
  onShowUrls: () => void
  onShowResponse: () => void
}

function Pagination({ imageIndex, setImageIndex, count }: PaginationProps & { count: number }) {
  if (count < 2) return null
  return (
    <>
      <button
        onClick={() => setImageIndex((imageIndex - 1 + count) % count)}
        className="absolute left-2 top-1/2 -translate-y-1/2 p-1.5 rounded-full bg-scrim text-white hover:bg-scrim-strong transition"
      >
        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
        </svg>
      </button>
      <button
        onClick={() => setImageIndex((imageIndex + 1) % count)}
        className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 rounded-full bg-scrim text-white hover:bg-scrim-strong transition"
      >
        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
        </svg>
      </button>
      <span className="absolute bottom-2 left-1/2 -translate-x-1/2 bg-scrim text-white text-xs px-2 py-0.5 rounded-full">
        {imageIndex + 1} / {count}
      </span>
    </>
  )
}

export default function TaskMediaViewer({
  task, phase, outputSlots, imageIndex, setImageIndex, previewSrc, imageRatio,
  imageSize, duration, rawImageUrls, onShowUrls, onShowResponse,
}: TaskMediaViewerProps) {
  const setDetailTaskId = useStore((s) => s.setDetailTaskId)
  const setLightboxImageId = useStore((s) => s.setLightboxImageId)
  const setConfirmDialog = useStore((s) => s.setConfirmDialog)
  const showToast = useStore((s) => s.showToast)
  const zipDownloadRoutes = useStore((s) => s.settings.zipDownloadRoutes)
  const streamPreviewSrc = useStore((s) => s.streamPreviews[task.id])
  const streamPreviewSlots = useStore((s) => s.streamPreviewSlots[task.id])
  const [streamPreviewLoaded, setStreamPreviewLoaded] = useState(false)

  const currentOutputSlot = outputSlots[imageIndex]
  const currentOutputImageId = currentOutputSlot?.imageId || ''
  const originalIndex = currentOutputSlot?.outputImageIndex ?? -1
  const currentOriginalOutputImageId = originalIndex >= 0 ? task.transparentOriginalImages?.[originalIndex] : ''
  const remoteOutput = currentOutputSlot?.remoteOutput
  const remoteUrl = remoteOutput?.url
  const currentOutputError = currentOutputSlot?.error || ''
  const outputLen = outputSlots.length
  const streamPartialImageIds = task.streamPartialImageIds ?? []
  const streamPreviewLen = Math.max(
    task.status === 'running' ? task.params.n : 0,
    streamPreviewSrc ? 1 : 0,
    ...Object.entries(streamPreviewSlots ?? {}).filter(([, src]) => src).map(([index]) => Number(index) + 1),
  )
  const currentStreamPreviewSrc = streamPreviewSlots?.[imageIndex] || (imageIndex === 0 ? streamPreviewSrc : '')
  const count = task.status === 'running' ? streamPreviewLen : outputLen

  useEffect(() => {
    if (count > 0 && imageIndex >= count) setImageIndex(count - 1)
  }, [count, imageIndex, setImageIndex])

  useEffect(() => {
    setStreamPreviewLoaded(false)
  }, [currentStreamPreviewSrc, task.id, imageIndex])

  const openOutputImage = () => {
    setLightboxImageId(currentOutputImageId, task.outputImages, null, {}, {
      type: 'output',
      originTaskId: task.id,
      index: originalIndex,
      outputs: task.outputImages.map((_, outputImageIndex) => ({ taskId: task.id, outputImageIndex })),
    })
  }

  const copyImageUrl = async (url: string) => {
    try {
      await copyTextToClipboard(url)
      showToast(t('图片链接已复制', 'Image link copied'), 'success')
    } catch (err) {
      showToast(getClipboardFailureMessage(t('复制失败', 'Copy failed'), err), 'error')
    }
  }

  const handleCopyError = async () => {
    const errorText = task.error || t('生成失败', 'Generation failed')
    try {
      await copyTextToClipboard(errorText)
      showToast(t('完整报错已复制', 'Error details copied'), 'success')
    } catch (err) {
      showToast(getClipboardFailureMessage(t('复制报错失败', 'Could not copy the error details'), err), 'error')
    }
  }

  const downloadOutput = async (e: React.MouseEvent, original = false) => {
    e.stopPropagation()
    const id = original ? currentOriginalOutputImageId : currentOutputImageId
    if (!id) return
    try {
      const result = await downloadImageIds([id], `task-${task.id}${original ? '-orig' : ''}`)
      notifyDownloadResult(result, showToast, original ? t('原图下载成功', 'Original image downloaded') : t('下载成功', 'Download complete'))
    } catch (err) {
      console.error(err)
      showToast(getDownloadErrorMessage(err), 'error')
    }
  }

  const downloadBatch = async (route: 'task-detail-all' | 'task-detail-partial') => {
    const partial = route === 'task-detail-partial'
    const ids = partial ? streamPartialImageIds : task.outputImages
    if (!ids.length) return
    try {
      const fileNameBase = `task-${task.id}${partial ? '-partial' : ''}`
      const result = zipDownloadRoutes.includes(route)
        ? await downloadImageEntriesAsZip(getImageZipEntries(ids, fileNameBase), fileNameBase)
        : await downloadImageIds(ids, fileNameBase)
      notifyDownloadResult(result, showToast, partial ? (n) => t('下载成功：{0} 张中间步骤图', 'Downloaded {0} intermediate images', n) : undefined)
    } catch (err) {
      console.error(err)
      showToast(getDownloadErrorMessage(err), 'error')
    }
  }

  return (
    <div className="md:w-1/2 w-full h-64 md:h-auto bg-sunken relative flex items-center justify-center flex-shrink-0 min-h-[16rem]">
      {task.status === 'done' && outputLen > 0 && (
        <div className="absolute right-3 top-[15px] z-20 flex items-center gap-1.5">
          {currentOutputSlot && outputLen > 1 && (
            <TooltipButton
              tooltip={t('删除结果', 'Delete result')}
              wrapperClassName="relative group flex"
              onClick={() => {
                setConfirmDialog({
                  title: t('删除结果', 'Delete result'),
                  message: t('确定要删除这个结果吗？', 'Delete this result?'),
                  awaitAction: true,
                  busyText: t('删除中…', 'Deleting…'),
                  action: () => removeTaskOutput(task.id, currentOutputSlot),
                })
              }}
              className="scrim-btn px-1.5 py-0.5 hover:text-red-400 transition-colors"
            >
              <TrashIcon className="h-4 w-4" />
            </TooltipButton>
          )}
          {currentOutputImageId && (
            <TooltipButton
              tooltip={t('下载图片', 'Download image')}
              wrapperClassName="relative group flex"
              onClick={(e) => void downloadOutput(e)}
              className="scrim-btn px-1.5 py-0.5"
            >
              <DownloadIcon className="h-4 w-4" />
            </TooltipButton>
          )}
          {task.outputImages.length > 1 && (
            <TooltipButton
              tooltip={t('下载全部', 'Download all')}
              wrapperClassName="relative group flex"
              stopPropagation
              onClick={() => void downloadBatch('task-detail-all')}
              className="scrim-btn pl-1.5 pr-2 py-0.5 gap-0.5"
            >
              <DownloadIcon className="h-4 w-4" />
              <span className="text-[9px] font-bold leading-none mt-[1px]">ALL</span>
            </TooltipButton>
          )}
        </div>
      )}
      {task.status === 'done' && outputLen > 0 && previewSrc && (
        <>
          <img
            src={previewSrc}
            data-image-id={currentOutputImageId}
            className="saveable-image max-w-[calc(100%-2rem)] max-h-[calc(100%-2rem)] object-contain cursor-pointer"
            onClick={openOutputImage}
            alt=""
          />
          <div data-selectable-text className="absolute left-4 top-[15px] flex items-center gap-1.5">
            {imageRatio && imageSize ? (
              <>
                <span className="scrim-chip text-xs px-2 py-0.5 font-mono">
                  {imageRatio}
                </span>
                <span className="scrim-chip text-white/90 text-xs px-2 py-0.5 font-medium">
                  {imageSize}
                </span>
              </>
            ) : (
              duration && (
                <span className="scrim-chip flex items-center gap-1 text-xs px-2 py-0.5 font-mono">
                  <HistoryIcon className="w-3 h-3" />
                  {duration}
                </span>
              )
            )}
          </div>
          <Pagination count={outputLen} imageIndex={imageIndex} setImageIndex={setImageIndex} />
          {currentOriginalOutputImageId && (
            <TooltipButton
              tooltip={t('下载原图', 'Download original')}
              wrapperClassName="absolute bottom-4 right-4 z-20 flex"
              onClick={(e) => void downloadOutput(e, true)}
              className="scrim-btn gap-0.5 py-0.5 pl-1.5 pr-2"
            >
              <DownloadIcon className="h-4 w-4" />
              <span className="text-[9px] font-bold leading-none mt-[1px] uppercase">orig</span>
            </TooltipButton>
          )}
        </>
      )}
      {task.status === 'done' && currentOutputSlot && (remoteUrl || currentOutputError) && (
        <div className={`w-full max-w-md px-4 text-center ${remoteUrl ? 'text-tone-amber' : 'text-red-500'}`}>
          <ExclamationIcon className="w-10 h-10 mx-auto mb-2" />
          <p className="text-sm font-medium">{remoteUrl ? t('图片已生成，未能下载', 'Image generated but could not be downloaded') : t('第 {0} 张生成失败', 'Image {0} failed', currentOutputSlot.requestIndex + 1)}</p>
          {remoteOutput?.downloadError && <p className="mt-2 whitespace-pre-line break-words text-sm">{translateMessage(remoteOutput.downloadError)}</p>}
          {remoteUrl ? (
            <button
              type="button"
              className="mt-2 inline-flex items-center gap-1 text-sm text-tone-blue hover:underline"
              onClick={() => rawImageUrls.length > 1 ? onShowUrls() : copyImageUrl(remoteUrl)}
            >
              <LinkIcon className="h-4 w-4" />{rawImageUrls.length > 1 ? t('查看图片链接（{0}）', 'View image links ({0})', rawImageUrls.length) : t('复制图片链接', 'Copy image link')}
            </button>
          ) : (
            <p className="mt-2 line-clamp-[8] whitespace-pre-line text-sm leading-relaxed break-words">{currentOutputError && translateMessage(currentOutputError)}</p>
          )}
          <Pagination count={outputLen} imageIndex={imageIndex} setImageIndex={setImageIndex} />
        </div>
      )}
      {(phase === 'running' || phase === 'recovering') && (
        <>
          <div className="scrim-chip absolute left-4 top-4 flex items-center gap-1 text-xs px-2 py-0.5 font-mono">
            <HistoryIcon className="w-3 h-3" />
            {duration}
          </div>
          {task.status === 'running' && (
            <>
              {currentStreamPreviewSrc ? (
                <img
                  src={currentStreamPreviewSrc}
                  className={`max-w-[calc(100%-2rem)] max-h-[calc(100%-2rem)] object-contain ${streamPreviewLoaded ? '' : 'hidden'}`}
                  alt=""
                  onLoad={() => setStreamPreviewLoaded(true)}
                  onError={() => setStreamPreviewLoaded(false)}
                />
              ) : null}
              {(!currentStreamPreviewSrc || !streamPreviewLoaded) && (
                <SpinnerIcon className="w-10 h-10 text-blue-400 animate-spin" />
              )}
              {streamPreviewLoaded && (
                <span className="absolute top-4 right-4 flex items-center gap-1 rounded bg-blue-500 px-2 py-0.5 text-xs font-medium text-white backdrop-blur-sm">
                  {t('流式预览', 'Streaming preview')}
                </span>
              )}
              <Pagination count={streamPreviewLen} imageIndex={imageIndex} setImageIndex={setImageIndex} />
            </>
          )}
        </>
      )}
      {phase === 'recovering' && (
        <div className="w-full max-w-md px-4 text-center">
          <RefreshIcon className="w-10 h-10 text-yellow-400 mx-auto mb-2" />
          <p className="text-sm font-medium text-yellow-500">{t('重连中', 'Reconnecting')}</p>
        </div>
      )}
      {phase === 'error' && (
        <div className="w-full max-w-md px-4 text-center">
          <ExclamationIcon className="w-10 h-10 text-red-400 mx-auto mb-2" />
          <p
            className="overflow-hidden whitespace-pre-line text-sm leading-relaxed text-red-500 break-words"
            style={{
              display: '-webkit-box',
              WebkitBoxOrient: 'vertical',
              WebkitLineClamp: 10,
            }}
          >
            {task.error ? translateMessage(task.error) : t('生成失败', 'Generation failed')}
          </p>
          <div className="mt-3 flex items-center justify-center gap-2">
            <TooltipButton
              tooltip={t('复制完整报错', 'Copy error details')}
              wrapperClassName="relative group"
              onClick={handleCopyError}
              className="inline-flex items-center justify-center rounded-full border border-red-200/80 bg-white/80 px-3 py-1.5 text-red-500 transition hover:bg-danger-hover dark:border-red-400/20 dark:bg-white/[0.04]"
            >
              <CopyIcon className="h-4 w-4" />
            </TooltipButton>
            {task.rawResponsePayload && (
              <TooltipButton
                tooltip={t('查看原始响应', 'View raw response')}
                wrapperClassName="relative group"
                onClick={() => {
                  dismissAllTooltips()
                  onShowResponse()
                }}
                className="inline-flex items-center justify-center rounded-full border border-purple-200/80 bg-tint-purple px-3 py-1.5 text-tone-purple transition hover:bg-tint-purple-strong dark:border-purple-500/20"
              >
                <CodeIcon className="h-4 w-4" />
              </TooltipButton>
            )}
            {rawImageUrls.length > 0 && (
              <TooltipButton
                tooltip={t('复制图片链接', 'Copy image link')}
                wrapperClassName="relative group"
                onClick={async () => {
                  if (rawImageUrls.length === 1) {
                    await copyImageUrl(rawImageUrls[0])
                  } else {
                    dismissAllTooltips()
                    onShowUrls()
                  }
                }}
                className="inline-flex items-center justify-center rounded-full border border-green-200/80 bg-tint-green px-3 py-1.5 text-tone-green transition hover:bg-tint-green-strong dark:border-green-500/20"
              >
                <LinkIcon className="h-4 w-4" />
              </TooltipButton>
            )}
            {streamPartialImageIds.length > 0 && (
              <TooltipButton
                tooltip={t('下载中间步骤图', 'Download intermediate images')}
                wrapperClassName="relative group"
                onClick={() => void downloadBatch('task-detail-partial')}
                className="inline-flex items-center justify-center rounded-full border border-amber-200/80 bg-tint-amber px-3 py-1.5 text-tone-amber transition hover:bg-tint-amber-strong dark:border-amber-500/20"
              >
                <DownloadIcon className="h-4 w-4" />
              </TooltipButton>
            )}
            <TooltipButton
              tooltip={t('重试任务', 'Retry task')}
              wrapperClassName="relative group"
              onClick={() => {
                retryTask(task)
                setDetailTaskId(null)
              }}
              className="inline-flex items-center justify-center rounded-full border border-blue-200/80 bg-white/80 px-3 py-1.5 text-blue-500 transition hover:bg-tint-blue dark:border-blue-400/20 dark:bg-white/[0.04] dark:hover:bg-tint-blue"
            >
              <RefreshIcon className="h-4 w-4" />
            </TooltipButton>
          </div>
        </div>
      )}
    </div>
  )
}
