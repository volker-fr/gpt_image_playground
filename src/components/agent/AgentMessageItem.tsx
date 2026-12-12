import { Fragment, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import type { AgentConversation, AgentMessage, AgentRound, TaskRecord } from '../../types'
import {
  deleteAgentAssistantMessage, deleteAgentRound,
  editAgentRoundMessage, editOutputs, removeTask, retryAgentMessage, reuseConfig, useStore,
} from '../../store'
import { getAgentRoundPath, getAgentSiblingRounds } from '../../lib/agentConversationState'
import { ensureImageCached, getCachedImage } from '../../lib/imageCache'
import { getImageComments, getPromptMentionParts } from '../../lib/promptImageMentions'
import { replaceAgentPromptImageReferencesForApi } from '../../lib/agentImageReferences'
import { copyTextToClipboard, getClipboardFailureMessage } from '../../lib/clipboard'
import type { AgentWebSearchStatus } from '../../lib/agentWebSearch'
import { getAgentAssistantBlocks, getAgentAssistantCopyContent, getRoundTaskSlots } from '../../lib/agentAssistantBlocks'
import { createMaskPreviewDataUrl } from '../../lib/canvasImage'
import { downloadImageEntriesAsZip, downloadImageIds, getDownloadErrorMessage, getImageZipEntries, notifyDownloadResult } from '../../lib/downloadImages'
import { useTooltip } from '../../hooks/useTooltip'
import TaskCard from '../TaskCard'
import { CommentBadge } from '../CommentMarks'
import MarkdownRenderer from '../MarkdownRenderer'
import ViewportTooltip from '../ViewportTooltip'
import { TooltipButton as AgentActionButton } from '../TooltipButton'
import { CloseIcon, CopyIcon, DownloadIcon, EditIcon, FavoriteIcon, RefreshIcon, TrashIcon } from '../icons'
import { t, translateMessage } from '../../lib/i18n'

function ChatImageThumb({ imageId, imageIndex, maskImageId, round }: { imageId: string; imageIndex: number; maskImageId?: string | null; round: AgentRound }) {
  const [src, setSrc] = useState<string>(() => getCachedImage(imageId) || '')
  const setLightboxImageId = useStore((s) => s.setLightboxImageId)
  const commentCount = getImageComments(round.prompt, imageIndex).length

  useEffect(() => {
    let cancelled = false

    if (maskImageId) {
      Promise.all([ensureImageCached(imageId), ensureImageCached(maskImageId)])
        .then(async ([baseUrl, maskUrl]) => {
          if (!baseUrl || !maskUrl) return baseUrl || ''
          return createMaskPreviewDataUrl(baseUrl, maskUrl)
        })
        .then((url) => {
          if (!cancelled && url) setSrc(url)
        })
        .catch(() => {
          if (!cancelled) setSrc(getCachedImage(imageId) || '')
        })
      return () => { cancelled = true }
    }

    const cached = getCachedImage(imageId)
    if (cached) {
      setSrc(cached)
      return () => { cancelled = true }
    }
    ensureImageCached(imageId).then((url) => {
      if (!cancelled && url) setSrc(url)
    })
    return () => { cancelled = true }
  }, [imageId, maskImageId])

  return (
    <div
      className={`relative h-16 w-16 shrink-0 overflow-hidden rounded-lg shadow-sm cursor-pointer transition-opacity hover:opacity-90 ${
        maskImageId || commentCount > 0 ? 'border-2 border-blue-500' : 'border border-line'
      }`}
      onClick={() => setLightboxImageId(imageId, round.inputImageIds, round.prompt, {}, { type: 'history', maskTargetImageId: round.maskTargetImageId ?? round.inputImageIds[0], maskImageId: round.maskImageId })}
    >
      {src ? <img src={src} className="h-full w-full object-cover" alt="" /> : <div className="h-full w-full bg-fill" />}
      {maskImageId && (
        <span className="img-tag-badge">
          MASK
        </span>
      )}
      {commentCount > 0 && <CommentBadge count={commentCount} className={maskImageId ? 'left-1 top-[18px]' : 'left-1 top-1'} />}
      <span className="absolute bottom-1 left-1 z-10 flex h-4 w-4 items-center justify-center rounded-full bg-scrim text-[9px] font-semibold text-white backdrop-blur-sm pointer-events-none">
        {imageIndex + 1}
      </span>
    </div>
  )
}

function AgentStreamingCursor() {
  return (
    <span
      aria-label={t('正在生成', 'Generating')}
      className="ml-1 inline-block h-2 w-2 animate-pulse rounded-full bg-blue-500 align-baseline dark:bg-blue-400"
    />
  )
}

function AgentWebSearchInlineStatus({ status }: { status: AgentWebSearchStatus }) {
  return (
    <span className="inline-flex text-sm font-medium text-fg-muted">
      <span className={status.completed ? undefined : 'agent-web-search-running-text'}>{translateMessage(status.text)}</span>
    </span>
  )
}

function AgentWebSearchStatusLines({ statuses }: { statuses: AgentWebSearchStatus[] }) {
  if (statuses.length === 0) return null
  return (
    <div className="mb-2 space-y-1">
      {statuses.map((status, index) => (
        <div key={`${status.text}-${index}`}>
          <AgentWebSearchInlineStatus status={status} />
        </div>
      ))}
    </div>
  )
}

interface AgentMessageItemProps {
  conversation: AgentConversation
  message: AgentMessage
  round: AgentRound | undefined
  hasNextSameRound: boolean
  tasks: TaskRecord[]
  renderBranchControls: (round: AgentRound, role: AgentMessage['role'], siblings: AgentRound[]) => ReactNode
}

export function AgentMessageItem({
  conversation,
  message,
  round,
  hasNextSameRound,
  tasks,
  renderBranchControls,
}: AgentMessageItemProps) {
  const setConfirmDialog = useStore((s) => s.setConfirmDialog)
  const setDetailTaskId = useStore((s) => s.setDetailTaskId)
  const setAppMode = useStore((s) => s.setAppMode)
  const agentEditingRoundId = useStore((s) => s.agentEditingRoundId)
  const setAgentEditingRoundId = useStore((s) => s.setAgentEditingRoundId)
  const showToast = useStore((s) => s.showToast)
  const openFavoritePicker = useStore((s) => s.openFavoritePicker)
  const privacyMode = useStore((s) => Boolean(s.privacyMode))

  const errorCopyPointerDownRef = useRef<{ x: number; y: number } | null>(null)
  const errorTooltip = useTooltip()

  const isAssistant = message.role === 'assistant'
  const isStreamingAssistant = isAssistant && round?.status === 'running'
  const isEditing = !isAssistant && round?.id === agentEditingRoundId
  const siblingRounds = round ? getAgentSiblingRounds(conversation, round, message.role) : []
  const hasBranches = siblingRounds.length > 1
  const taskSlotsForRound = isAssistant ? getRoundTaskSlots(round ?? null, tasks) : []
  const tasksForRound = taskSlotsForRound.map((slot) => slot.task).filter(Boolean) as TaskRecord[]
  const hasRoundTasks = tasksForRound.length > 0
  const favoriteTasksForRound = tasksForRound.filter((task) => (task.outputImages?.length ?? 0) > 0)
  const hasRoundFavoriteTasks = favoriteTasksForRound.length > 0
  const allRoundTasksFavorited = hasRoundFavoriteTasks && favoriteTasksForRound.every((task) => task.isFavorite)
  const assistantBlocks = isAssistant ? getAgentAssistantBlocks(round ?? null, taskSlotsForRound, tasks, Boolean(message.content.trim())) : []
  const inputImagesForRound = (round?.inputImageIds || []).map((id) => ({ id, dataUrl: '' }))
  const parts = getPromptMentionParts(message.content, inputImagesForRound)

  const handleCopyMessage = async (content: string, successMessage = t('提示词已复制', 'Prompt copied'), failureMessage = t('复制提示词失败', 'Could not copy the prompt')) => {
    try {
      await copyTextToClipboard(content)
      showToast(successMessage, 'success')
    } catch (err) {
      showToast(getClipboardFailureMessage(failureMessage, err), 'error')
    }
  }

  const handleErrorCopyPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    errorCopyPointerDownRef.current = { x: e.clientX, y: e.clientY }
  }

  const handleErrorCopyClick = (e: ReactMouseEvent<HTMLDivElement>, content: string) => {
    e.stopPropagation()
    errorTooltip.dismiss()

    const pointerDown = errorCopyPointerDownRef.current
    errorCopyPointerDownRef.current = null
    if (pointerDown && Math.hypot(e.clientX - pointerDown.x, e.clientY - pointerDown.y) > 4) return

    const selection = window.getSelection()
    if (selection && !selection.isCollapsed && selection.toString().trim()) {
      const target = e.currentTarget
      if ((selection.anchorNode && target.contains(selection.anchorNode)) || (selection.focusNode && target.contains(selection.focusNode))) return
    }

    void handleCopyMessage(content, t('完整报错已复制', 'Error details copied'), t('复制完整报错失败', 'Could not copy the full error'))
  }

  const handleDeleteMessage = (targetRound: AgentRound) => {
    const isUserMessage = message.role === 'user'
    setConfirmDialog({
      title: isUserMessage ? t('删除轮次', 'Delete turn') : t('删除消息', 'Delete message'),
      message: isUserMessage
        ? t('确定要删除这条用户消息及其所有回复和生成的图片吗？后续消息会被保留。', 'Delete this message, all its replies and their generated images? Later messages will be kept.')
        : t('确定要删除这条消息吗？这会同时删除这条回复生成的图片。', 'Delete this reply and all images it generated?'),
      awaitAction: true,
      action: async () => {
        try {
          const result = isUserMessage
            ? await deleteAgentRound(conversation.id, targetRound.id)
            : await deleteAgentAssistantMessage(conversation.id, message.id)
          if (result === 'running') {
            showToast(t('相关轮次仍在生成，请等待完成或先停止生成', 'Wait for generation to finish or stop it first'), 'info')
            return true
          }
          if (result === 'not-found') {
            showToast(isUserMessage ? t('该轮次已不存在', 'This turn is gone') : t('该消息已不存在', 'This message is gone'), 'info')
            return true
          }
          if (result === 'deleted-with-warning') {
            showToast(t('已删除，但本地存储或图片清理未完成', 'Deleted. The app could not finish updating local storage or removing images.'), 'error')
            return true
          }
          showToast(isUserMessage ? t('已删除轮次', 'Turn deleted') : t('已删除消息', 'Message deleted'), 'success')
          return true
        } catch (err) {
          console.error(err)
          showToast(isUserMessage ? t('删除轮次失败', 'Could not delete the turn') : t('删除消息失败', 'Could not delete the message'), 'error')
          return false
        }
      },
    })
  }

  const handleReuse = (task: TaskRecord) => {
    setConfirmDialog({
      title: t('切换到画廊模式？', 'Switch to Gallery?'),
      message: t('复用参数会应用到画廊输入区。切换到画廊模式后，当前 Agent 对话仍会保留。', 'Reuse these parameters in Gallery. Your Agent chat will be kept.'),
      confirmText: t('切换并复用', 'Switch and reuse'),
      cancelText: t('取消', 'Cancel'),
      action: () => {
        setAppMode('gallery')
        void reuseConfig(task)
      },
    })
  }

  const handleDownloadRoundImages = async () => {
    const imageIds = tasksForRound.flatMap((t) => t.outputImages || [])
    if (imageIds.length === 0) return
    try {
      const fileNameBase = `agent-round-${round?.index ?? 0}`
      const settings = useStore.getState().settings
      const result = settings.zipDownloadRoutes.includes('agent-round-all')
        ? await downloadImageEntriesAsZip(getImageZipEntries(imageIds, fileNameBase), fileNameBase)
        : await downloadImageIds(imageIds, fileNameBase)
      notifyDownloadResult(result, useStore.getState().showToast)
    } catch (err) {
      console.error(err)
      useStore.getState().showToast(getDownloadErrorMessage(err), 'error')
    }
  }

  const card = (
    <div className={`flex w-full mb-6 ${isAssistant ? 'justify-start' : 'justify-end'}`}>
      <div
        className={`group flex max-w-[95%] flex-col md:max-w-[85%] lg:max-w-[75%] ${isAssistant ? 'items-start' : 'items-end'}`}
      >
        <article
          className={`relative flex min-w-[16rem] max-w-full flex-col rounded-2xl p-4 transition-all duration-200 ${
            isAssistant
              ? 'bg-fill border border-transparent rounded-tl-sm hover:bg-fill-hover'
              : `bg-gray-100 dark:bg-gray-800 rounded-tr-sm ${isEditing ? 'ring-2 ring-blue-500/50 dark:ring-blue-400/50' : ''}`
          }`}
        >
          <div className="mb-2 flex items-center justify-between gap-4 text-sm text-fg-muted">
            <span className="font-medium">
              <span className={isAssistant ? 'text-tone-blue font-semibold' : 'text-fg-body font-semibold'}>{isAssistant ? 'Agent' : t('用户', 'You')}</span> <span className="opacity-60 font-normal ml-1">{t('· 第 {0} 轮', '· Turn {0}', round?.index ?? '?')}</span>
            </span>
          </div>

          {message.role === 'user' && round && round.inputImageIds.length > 0 && (
            <div className="flex gap-2 mb-3 overflow-x-auto pb-1" onClick={(e) => e.stopPropagation()}>
              {round.inputImageIds.map((imgId, imageIndex) => (
                <ChatImageThumb
                  key={imgId}
                  imageId={imgId}
                  imageIndex={imageIndex}
                  maskImageId={imgId === (round.maskTargetImageId ?? round.inputImageIds[0]) ? round.maskImageId : null}
                  round={round}
                />
              ))}
            </div>
          )}

          {round?.status === 'error' && isAssistant && message.content.startsWith('请求失败：') ? (
            <div
              data-selectable-text
              className="relative -m-2 flex cursor-copy select-text flex-col rounded-xl p-2 transition-colors hover:bg-danger-hover"
              {...errorTooltip.handlers}
              onPointerDown={handleErrorCopyPointerDown}
              onClick={(e) => handleErrorCopyClick(e, message.content)}
            >
              {(() => {
                const content = message.content.replace(/^请求失败：/, '')
                const [mainErr, ...hints] = content.split('\n提示：')
                return (
                  <>
                    <div className="flex items-start gap-2 text-tone-red">
                      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" className="w-[18px] h-[18px] mt-[1.5px] flex-shrink-0">
                        <path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-8-5a.75.75 0 01.75.75v4.5a.75.75 0 01-1.5 0v-4.5A.75.75 0 0110 5zm0 10a1 1 0 100-2 1 1 0 000 2z" clipRule="evenodd" />
                      </svg>
                      <div className="whitespace-pre-wrap text-sm leading-relaxed break-words font-medium">
                        {translateMessage(mainErr)}
                      </div>
                    </div>
                    {hints.length > 0 && (
                      <div className="pl-[26px] mt-1.5 whitespace-pre-wrap text-xs leading-relaxed text-fg-muted break-words opacity-90">
                        {hints.map((hint, index) => <div key={index}>{translateMessage('提示：' + hint)}</div>)}
                      </div>
                    )}
                  </>
                )
              })()}
              <ViewportTooltip visible={errorTooltip.visible} className="whitespace-nowrap">
                {t('点击复制完整报错', 'Click to copy the full error')}
              </ViewportTooltip>
            </div>
          ) : (
            <div data-selectable-text className={`text-[15px] leading-relaxed text-fg ${!isAssistant ? 'select-text' : ''}`}>
              {isAssistant ? (
                <>
                  {assistantBlocks.length > 0 ? assistantBlocks.map((block, blockIndex) => {
                    if (block.type === 'web-search') return <AgentWebSearchStatusLines key={block.key} statuses={[block.status]} />
                    if (block.type === 'text') return <div key={block.key} className={blockIndex > 0 ? 'mt-3' : undefined}><MarkdownRenderer content={block.content ?? message.content} streaming={isStreamingAssistant} /></div>
                    if (block.type === 'batch-params') {
                      return (
                        <div key={block.key} className={blockIndex > 0 ? 'mt-3' : undefined}>
                          <AgentWebSearchInlineStatus status={block.status} />
                        </div>
                      )
                    }
                    if (block.type === 'deleted-image-task') {
                      return (
                        <div key={block.key} className="mt-4 w-full min-w-[16rem] max-w-sm rounded-xl bg-fill-subtle border border-dashed border-line p-4 flex min-h-[120px] flex-col items-center justify-center text-fg-faint" onClick={(e) => e.stopPropagation()}>
                          <TrashIcon className="w-6 h-6 mb-2 opacity-50" />
                          <span className="text-xs">[Image Removed]</span>
                        </div>
                      )
                    }
                    return (
                      <div key={block.key} className="mt-4 max-w-sm" onClick={(e) => e.stopPropagation()}>
                        <TaskCard
                          task={block.task}
                          disableSwipe={true}
                          onClick={() => setDetailTaskId(block.task.id)}
                          onReuse={() => handleReuse(block.task)}
                          onEditOutputs={() => editOutputs(block.task)}
                          onDelete={() => setConfirmDialog({ title: t('删除任务', 'Delete task'), message: t('确定要删除这个任务吗？', 'Delete this task?'), action: () => removeTask(block.task) })}
                        />
                      </div>
                    )
                  }) : isStreamingAssistant ? <AgentStreamingCursor /> : null}
                </>
              ) : parts.some((part) => part.type === 'mention') ? (
                <div className="whitespace-pre-wrap break-words">
                  {parts.map((part, i) =>
                    part.type === 'text' ? <span key={i}>{part.text}</span> : <span key={i} className="inline-flex items-center px-1.5 py-0.5 rounded-md bg-tint-blue-strong text-tone-blue-strong text-xs font-medium mx-0.5 align-baseline">{part.text}</span>,
                  )}
                </div>
              ) : (
                <MarkdownRenderer content={parts[0]?.text ?? ''} />
              )}
            </div>
          )}
        </article>

        {(!isStreamingAssistant || hasBranches) && (
          <div className={`mt-2 flex w-full min-w-fit items-center justify-between gap-3 px-1 transition-opacity duration-200 ${isEditing || hasBranches ? 'opacity-100' : 'opacity-100 lg:opacity-0 lg:group-hover:opacity-100'}`} onClick={(e) => e.stopPropagation()}>
            <div className="flex min-w-0 items-center gap-2">
              {isEditing && (
                <div className="inline-flex items-center rounded-md bg-tint-blue-strong px-2 py-1 text-xs text-tone-blue-strong">
                  <span className="truncate">{t('正在编辑', 'Editing')}</span>
                  <AgentActionButton
                    tooltip={t('取消编辑', 'Cancel editing')}
                    className="ml-1 -mr-1 p-0.5 rounded-full hover:bg-blue-200 dark:hover:bg-blue-500/40 transition-colors"
                    onClick={(e) => {
                      e.stopPropagation()
                      setAgentEditingRoundId(null)
                    }}
                  >
                    <CloseIcon className="w-3 h-3" />
                  </AgentActionButton>
                </div>
              )}
            </div>
            <div className="flex items-center gap-2 ml-auto text-fg-faint">
              {round && renderBranchControls(round, message.role, siblingRounds)}
              {isStreamingAssistant ? null : isAssistant ? (
                <>
                  <AgentActionButton
                    tooltip={t('复制输出文本', 'Copy response text')}
                    className={`p-1.5 rounded-md transition-colors ${message.content.trim() ? 'text-fg-faint hover:text-fg-body hover:bg-fill' : 'text-fg-disabled opacity-50 cursor-not-allowed'}`}
                    disabled={!message.content.trim()}
                    onClick={() => {
                      void handleCopyMessage(getAgentAssistantCopyContent(message.content, assistantBlocks), t('输出文本已复制', 'Response text copied'), t('复制输出文本失败', 'Could not copy the response text'))
                    }}
                  >
                    <CopyIcon className="w-4 h-4" />
                  </AgentActionButton>
                  <AgentActionButton
                    tooltip={t('重新生成', 'Regenerate')}
                    className="p-1.5 rounded-md text-fg-faint hover:text-blue-500 hover:bg-tint-blue transition-colors"
                    onClick={() => {
                      if (round) void retryAgentMessage(conversation.id, round.id, 'assistant')
                    }}
                  >
                    <RefreshIcon className="w-4 h-4" />
                  </AgentActionButton>
                  {!privacyMode && (
                    <AgentActionButton
                      tooltip={allRoundTasksFavorited ? t('编辑收藏夹', 'Edit collections') : t('收藏所有图片', 'Add all images to collections')}
                      className={`p-1.5 rounded-md transition-colors ${hasRoundFavoriteTasks ? (allRoundTasksFavorited ? 'text-yellow-500 hover:bg-tint-yellow' : 'text-fg-faint hover:text-yellow-500 hover:bg-tint-yellow') : 'text-fg-disabled opacity-50 cursor-not-allowed'}`}
                      disabled={!hasRoundFavoriteTasks}
                      onClick={() => {
                        if (!hasRoundFavoriteTasks) return
                        openFavoritePicker(favoriteTasksForRound.map((task) => task.id))
                      }}
                    >
                      <FavoriteIcon className="w-4 h-4" filled={allRoundTasksFavorited} />
                    </AgentActionButton>
                  )}
                  <AgentActionButton
                    tooltip={t('下载所有图片', 'Download all images')}
                    className={`p-1.5 rounded-md transition-colors ${hasRoundTasks ? 'text-fg-faint hover:text-green-500 hover:bg-tint-green' : 'text-fg-disabled opacity-50 cursor-not-allowed'}`}
                    disabled={!hasRoundTasks}
                    onClick={handleDownloadRoundImages}
                  >
                    <DownloadIcon className="w-4 h-4" />
                  </AgentActionButton>
                  <AgentActionButton
                    tooltip={t('删除消息', 'Delete message')}
                    className="p-1.5 hover:text-tone-red hover:bg-danger-hover rounded-md transition-colors"
                    onClick={() => {
                      if (round) handleDeleteMessage(round)
                    }}
                  >
                    <TrashIcon className="w-4 h-4" />
                  </AgentActionButton>
                </>
              ) : (
                <>
                  <AgentActionButton
                    tooltip={t('复制提示词', 'Copy prompt')}
                    className="p-1.5 rounded-md hover:text-fg-body hover:bg-fill transition-colors"
                    onClick={() => {
                      // 与画廊一致，复制实际发送给接口的文字
                      void handleCopyMessage(round ? replaceAgentPromptImageReferencesForApi(message.content, round, getAgentRoundPath(conversation, round.id), tasks) : message.content)
                    }}
                  >
                    <CopyIcon className="w-4 h-4" />
                  </AgentActionButton>
                  <AgentActionButton
                    tooltip={t('重新发送', 'Resend')}
                    className="p-1.5 rounded-md hover:text-blue-500 hover:bg-tint-blue transition-colors"
                    onClick={() => {
                      if (round) void retryAgentMessage(conversation.id, round.id, 'user')
                    }}
                  >
                    <RefreshIcon className="w-4 h-4" />
                  </AgentActionButton>
                  <AgentActionButton
                    tooltip={t('编辑', 'Edit')}
                    className="p-1.5 rounded-md hover:text-fg-body hover:bg-fill transition-colors"
                    onClick={() => {
                      if (round) void editAgentRoundMessage(conversation.id, round, message.content)
                    }}
                  >
                    <EditIcon className="w-4 h-4" />
                  </AgentActionButton>
                  <AgentActionButton
                    tooltip={t('删除', 'Delete')}
                    className="p-1.5 hover:text-tone-red hover:bg-danger-hover rounded-md transition-colors"
                    onClick={() => {
                      if (round) handleDeleteMessage(round)
                    }}
                  >
                    <TrashIcon className="w-4 h-4" />
                  </AgentActionButton>
                </>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  )

  if (!round || isAssistant || hasNextSameRound) return card

  const controls = renderBranchControls(round, 'assistant', getAgentSiblingRounds(conversation, round, 'assistant'))
  if (round.status !== 'running' && !controls) return card

  return (
    <Fragment>
      {card}
      {round.status === 'running' ? (
        <div className="mb-6 flex w-full flex-col items-start gap-2">
          <article className="flex min-w-[16rem] max-w-[95%] flex-col rounded-2xl rounded-tl-sm border border-transparent bg-fill p-4 md:max-w-[85%] lg:max-w-[75%]">
            <div className="mb-2 text-sm text-fg-muted">
              <span className="text-tone-blue font-semibold">Agent</span> <span className="ml-1 font-normal opacity-60">{t('· 第 {0} 轮', '· Turn {0}', round.index)}</span>
            </div>
            <div className="inline-flex items-center gap-1.5 text-sm text-fg-muted">
              {t('正在生成回复', 'Generating a reply')}
              <span className="flex gap-1">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-current" />
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-current [animation-delay:150ms]" />
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-current [animation-delay:300ms]" />
              </span>
            </div>
          </article>
          {controls}
        </div>
      ) : (
        <div className="mb-6 flex items-center gap-2 px-1 text-sm text-fg-muted">
          {t('此分支暂无回复', 'No reply in this branch yet')}
          {controls}
        </div>
      )}
    </Fragment>
  )
}
