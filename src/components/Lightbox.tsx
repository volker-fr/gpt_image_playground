import { useEffect, useLayoutEffect, useState, useRef, useCallback, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import type { ImageComment, TaskRecord } from '../types'
import { createInputImageFromFile, deleteImageIfUnreferenced, useStore } from '../store'
import { useCloseOnEscape } from '../hooks/useCloseOnEscape'
import { useDialogLayer } from '../hooks/useDialogLayer'
import { useImageNavigationKeys } from '../hooks/useImageNavigationKeys'
import { usePreventBackgroundScroll } from '../hooks/usePreventBackgroundScroll'
import { useTaskNavigation } from '../hooks/useTaskNavigation'
import { useTaskOutputDeletion } from '../hooks/useTaskOutputDeletion'
import { createMaskPreviewDataUrl } from '../lib/canvasImage'
import { suppressGlobalClicks } from '../lib/clickSuppression'
import { ensureImageCached, getCachedImage } from '../lib/imageCache'
import { getImageComments } from '../lib/promptImageMentions'
import { getTaskOutputSlots } from '../lib/taskState'
import { getInputImageProfile, getImageEditSupport } from '../domain/image'
import { CommentPin } from './CommentMarks'
import MarkupOverlay from './input/markupOverlay'
import TaskNavigationBar from './TaskNavigationBar'
import LightboxDetails from './detail/LightboxDetails'
import LightboxToolbar from './detail/LightboxToolbar'
import { CloseIcon, EditIcon, ExclamationIcon, InfoCircleIcon, RefreshIcon, SpinnerIcon } from './icons'
import { t, translateError, useLanguage } from '../lib/i18n'

const MIN_SCALE = 1
const ZOOM_STEP = 1.15
const SWIPE_INTENT_THRESHOLD = 10
const SWIPE_ACTION_THRESHOLD = 40
const DOUBLE_TAP_DELAY = 350
const DOUBLE_TAP_DISTANCE = 40
const TAP_MAX_DURATION = 300

type TouchIntent = 'none' | 'horizontal-swipe' | 'vertical-move' | 'zoom-pan' | 'pinch'

function clamp(v: number, min: number, max: number) {
  return Math.max(min, Math.min(max, v))
}

function isLightboxControl(target: EventTarget | null) {
  return target instanceof Element && Boolean(target.closest('button, [data-lightbox-control]'))
}

export default function Lightbox() {
  useLanguage()
  const lightboxImageId = useStore((s) => s.lightboxImageId)
  const lightboxImageList = useStore((s) => s.lightboxImageList)
  const setLightboxImageId = useStore((s) => s.setLightboxImageId)
  const setDetailTaskImageIndex = useStore((s) => s.setDetailTaskImageIndex)
  const maskDraft = useStore((s) => s.maskDraft)
  const clearMaskDraft = useStore((s) => s.clearMaskDraft)
  const maskDisabledReason = useStore((s) => getImageEditSupport(getInputImageProfile(s), s.params, s.settings, s.appMode === 'agent', s.inputImages.length).maskDisabledReason)
  const lightboxContext = useStore((s) => s.lightboxContext)
  const inputImages = useStore((s) => s.inputImages)
  const lightboxMarkupIds = useStore((s) => s.lightboxMarkupIds)
  const lightboxCommentPrompt = useStore((s) => s.lightboxCommentPrompt)
  const replaceInputImage = useStore((s) => s.replaceInputImage)
  const setMaskEditorImageId = useStore((s) => s.setMaskEditorImageId)
  const setSketchBoard = useStore((s) => s.setSketchBoard)
  const setConfirmDialog = useStore((s) => s.setConfirmDialog)
  const settings = useStore((s) => s.settings)
  const setSettings = useStore((s) => s.setSettings)
  const showToast = useStore((s) => s.showToast)
  const detailsRef = useRef<HTMLElement>(null)
  const replaceFileInputRef = useRef<HTMLInputElement>(null)
  const replaceImageTargetRef = useRef<string | null>(null)

  const [loadedImage, setLoadedImage] = useState<{ id: string; src: string } | null>(null)
  const [maskImageSrc, setMaskImageSrc] = useState('')
  const [maskPreviewSrc, setMaskPreviewSrc] = useState('')

  const src = !lightboxImageId
    ? undefined
    : loadedImage?.id === lightboxImageId
      ? loadedImage.src
      : getCachedImage(lightboxImageId)
  const isTaskOutput = lightboxContext?.type === 'task-output'
  const taskOutputTaskId = isTaskOutput ? lightboxContext.taskId : null
  const detailsTask = useStore((s) => settings.imagePreviewDetails !== 'off' && taskOutputTaskId
    ? s.tasks.find((task) => task.id === taskOutputTaskId) : undefined)

  const hasDialogRoot = typeof document !== 'undefined' && Boolean(document.getElementById('app-dialogs'))
  const hasDialogLayer = Boolean(lightboxImageId) && hasDialogRoot

  const close = useCallback(() => setLightboxImageId(null), [setLightboxImageId])
  const layer = useDialogLayer(close, 'app-dialogs', hasDialogLayer)
  const navLayer = hasDialogLayer ? layer : null
  useCloseOnEscape(Boolean(lightboxImageId) && !hasDialogLayer, close)
  usePreventBackgroundScroll(Boolean(lightboxImageId) && !hasDialogLayer, detailsRef)

  // 图片加载
  useEffect(() => {
    let cancelled = false

    if (!lightboxImageId) {
      setLoadedImage(null)
      return
    }

    const imageId = lightboxImageId
    const cached = getCachedImage(imageId)
    if (cached) {
      setLoadedImage({ id: imageId, src: cached })
      return
    }

    ensureImageCached(imageId)
      .then((url) => {
        if (!cancelled) setLoadedImage({ id: imageId, src: url ?? '' })
      })
      .catch((err) => {
        console.warn('Lightbox 加载图片失败:', err)
        if (!cancelled) setLoadedImage({ id: imageId, src: '' })
      })

    return () => {
      cancelled = true
    }
  }, [lightboxImageId])

  // 遮罩图加载
  useEffect(() => {
    let cancelled = false

    if (!lightboxImageId) {
      setMaskImageSrc('')
      return
    }

    if (lightboxContext?.type === 'input') {
      setMaskImageSrc(maskDraft?.targetImageId === lightboxImageId ? maskDraft.maskDataUrl : '')
      return
    }

    setMaskImageSrc('')

    if (lightboxContext?.type === 'history' && lightboxContext.maskTargetImageId === lightboxImageId && lightboxContext.maskImageId) {
      const maskImageId = lightboxContext.maskImageId
      const cached = getCachedImage(maskImageId)
      if (cached) {
        setMaskImageSrc(cached)
      } else {
        ensureImageCached(maskImageId).then((url) => {
          if (!cancelled && url) setMaskImageSrc(url)
        })
      }
    } else {
      setMaskImageSrc('')
    }

    return () => {
      cancelled = true
    }
  }, [lightboxImageId, maskDraft?.targetImageId, maskDraft?.maskDataUrl, lightboxContext])

  // 生成遮罩预览
  useEffect(() => {
    let cancelled = false
    if (!src || !maskImageSrc) {
      setMaskPreviewSrc('')
      return
    }

    createMaskPreviewDataUrl(src, maskImageSrc)
      .then((url) => {
        if (!cancelled) setMaskPreviewSrc(url)
      })
      .catch(() => {
        if (!cancelled) setMaskPreviewSrc('')
      })

    return () => {
      cancelled = true
    }
  }, [src, maskImageSrc])

  // 组内导航
  const currentIndex = lightboxImageId ? lightboxImageList.indexOf(lightboxImageId) : -1
  const total = lightboxImageList.length
  const showNav = total > 1

  const goTo = useCallback((idx: number) => {
    if (lightboxImageList.length === 0) return
    const wrapped = ((idx % lightboxImageList.length) + lightboxImageList.length) % lightboxImageList.length
    const nextImageId = lightboxImageList[wrapped]
    setLightboxImageId(nextImageId, lightboxImageList, lightboxCommentPrompt, lightboxMarkupIds, lightboxContext)
    if (lightboxContext?.type === 'task-output') {
      const state = useStore.getState()
      if (state.detailTaskId === lightboxContext.taskId) {
        const task = state.tasks.find((item) => item.id === lightboxContext.taskId)
        const slotIndex = task ? getTaskOutputSlots(task).findIndex((slot) => slot.imageId === nextImageId) : -1
        if (slotIndex >= 0) setDetailTaskImageIndex(slotIndex)
      }
    }
  }, [lightboxCommentPrompt, lightboxImageList, lightboxMarkupIds, lightboxContext, setDetailTaskImageIndex, setLightboxImageId])

  const navigateImage = useCallback((step: -1 | 1) => {
    if (showNav) goTo(currentIndex + step)
  }, [showNav, currentIndex, goTo])
  const goPrev = useCallback(() => navigateImage(-1), [navigateImage])
  const goNext = useCallback(() => navigateImage(1), [navigateImage])

  // 跨任务导航
  const handleSelectTask = useCallback((nextTask: TaskRecord) => {
    const nextImageId = nextTask.outputImages[0]
    if (!nextImageId) return
    const state = useStore.getState()
    const nextSlotIndex = getTaskOutputSlots(nextTask).findIndex((slot) => slot.imageId === nextImageId)
    if (state.detailTaskId) {
      state.setDetailTaskId(nextTask.id, state.detailTaskSource, nextSlotIndex >= 0 ? nextSlotIndex : 0)
    }
    setLightboxImageId(nextImageId, nextTask.outputImages, null, {}, {
      type: 'task-output',
      taskId: nextTask.id,
    })
  }, [setLightboxImageId])

  const taskNav = useTaskNavigation({
    active: Boolean(lightboxImageId && taskOutputTaskId),
    currentTaskId: taskOutputTaskId,
    onlyWithImages: true,
    includeTasksWhenHidden: true,
    onSelectTask: handleSelectTask,
  })
  const navigateTask = taskNav.navigate
  const goPrevTask = useCallback(() => navigateTask(-1), [navigateTask])
  const goNextTask = useCallback(() => navigateTask(1), [navigateTask])

  useTaskOutputDeletion({ taskId: taskOutputTaskId, taskOrder: taskNav.tasks, layer: navLayer, fullscreen: true })

  const isInputImage = lightboxContext?.type === 'input' && Boolean(lightboxImageId && inputImages.some((image) => image.id === lightboxImageId))

  const openReplaceFilePicker = useCallback(() => {
    if (!lightboxImageId || !isInputImage) return
    replaceImageTargetRef.current = lightboxImageId
    replaceFileInputRef.current?.click()
  }, [isInputImage, lightboxImageId])

  const handleReplaceFileUpload = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    const targetId = replaceImageTargetRef.current
    replaceImageTargetRef.current = null
    if (!file || !targetId) return

    try {
      const image = await createInputImageFromFile(file)
      if (!image) {
        showToast(t('lightbox.chooseAValidImage'), 'error')
        return
      }

      const currentImages = useStore.getState().inputImages
      const targetIdx = currentImages.findIndex((item) => item.id === targetId)
      if (targetIdx < 0) {
        void deleteImageIfUnreferenced(image.id)
        showToast(t('lightbox.theOriginalReferenceImageIsMissing'), 'error')
        return
      }
      if (targetId === image.id) {
        showToast(t('lightbox.referenceImageUnchanged'), 'info')
        return
      }
      if (currentImages.some((item, idx) => idx !== targetIdx && item.id === image.id)) {
        showToast(t('lightbox.thisImageIsAlreadyAReference'), 'info')
        return
      }

      replaceInputImage(targetIdx, image)
      const nextList = lightboxImageList.map((id) => id === targetId ? image.id : id)
      setLightboxImageId(image.id, nextList, lightboxCommentPrompt, lightboxMarkupIds, lightboxContext)
      showToast(t('lightbox.referenceImageReplaced'), 'success')
    } catch (err) {
      showToast(t('lightbox.couldNotReplaceReferenceImage', { detail: translateError(err) }), 'error')
    }
  }, [lightboxCommentPrompt, lightboxImageList, lightboxMarkupIds, lightboxContext, replaceInputImage, setLightboxImageId, showToast])

  const editInputImage = useCallback(() => {
    if (!lightboxImageId || !isInputImage || !src) return
    const imageId = lightboxImageId
    const baseImageSrc = src

    // 已是遮罩主图时继续编辑遮罩
    if (maskDraft?.targetImageId === imageId && !maskDisabledReason) {
      close()
      setMaskEditorImageId(imageId)
      return
    }

    const openSketch = () => {
      close()
      setSketchBoard({ baseImageSrc, replaceImageId: imageId })
    }
    const openMask = () => {
      if (maskDisabledReason) return
      if (maskDraft) {
        showToast(t('lightbox.removeTheCurrentMaskBeforeAddingAnother'), 'info')
        return
      }
      close()
      setMaskEditorImageId(imageId)
    }
    const remember = (choice: 'sketch' | 'mask', checked?: boolean) => {
      if (checked) setSettings({ referenceImageEditAction: choice })
    }

    if (maskDisabledReason || settings.referenceImageEditAction === 'sketch') {
      openSketch()
      return
    }
    if (settings.referenceImageEditAction === 'mask' && !maskDisabledReason) {
      openMask()
      return
    }

    setConfirmDialog({
      title: t('lightbox.editImage'),
      message: t('lightbox.useTheSketchboardToDrawAndComment'),
      checkbox: { label: t('lightbox.useThisChoiceByDefault') },
      buttons: [
        {
          label: t('common.mask'),
          tone: 'secondary',
          action: (checked) => {
            remember('mask', checked)
            openMask()
          },
        },
        {
          label: t('lightbox.sketchboard'),
          tone: 'primary',
          action: (checked) => {
            remember('sketch', checked)
            openSketch()
          },
        },
      ],
    })
  }, [close, isInputImage, lightboxImageId, maskDraft, maskDisabledReason, setConfirmDialog, setMaskEditorImageId, setSettings, setSketchBoard, settings.referenceImageEditAction, showToast, src])

  useImageNavigationKeys(Boolean(lightboxImageId) && showNav, navigateImage, { layer: navLayer, mode: 'plain-horizontal' })
  useImageNavigationKeys(Boolean(lightboxImageId) && taskNav.enabled, taskNav.navigate, { layer: navLayer, mode: 'modified-all' })

  if (!lightboxImageId) return null

  // 打开预览的入口（输入栏、任务详情、Agent 消息）会传入对应的提示词，图片在列表中的位置即其序号
  const comments = lightboxCommentPrompt != null && currentIndex >= 0 ? getImageComments(lightboxCommentPrompt, currentIndex) : []

  const content = (
    <>
      <LightboxInner
        src={src}
        comments={comments}
        markupImageId={lightboxMarkupIds[lightboxImageId]}
        imageId={lightboxImageId}
        maskPreviewSrc={maskPreviewSrc}
        detailsTask={detailsTask}
        showAllDetails={settings.imagePreviewDetails === 'all'}
        detailsRef={detailsRef}
        onClose={close}
        showNav={showNav}
        currentIndex={currentIndex}
        total={total}
        onPrev={goPrev}
        onNext={goNext}
        showTaskNav={taskNav.enabled}
        taskNavIndex={taskNav.currentIndex}
        taskNavTotal={taskNav.tasks.length}
        onPrevTask={goPrevTask}
        onNextTask={goNextTask}
        showInputActions={isInputImage}
        onReplace={openReplaceFilePicker}
        onRemoveMask={maskDraft?.targetImageId === lightboxImageId && maskDisabledReason ? () => {
          clearMaskDraft()
          showToast(t('common.maskRemoved'), 'success')
        } : undefined}
        onEdit={editInputImage}
      />
      <input
        ref={replaceFileInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={handleReplaceFileUpload}
      />
    </>
  )

  return hasDialogLayer ? createPortal(content, layer) : content
}

interface LightboxInnerProps {
  src?: string
  comments: ImageComment[]
  imageId: string
  markupImageId?: string
  maskPreviewSrc?: string
  detailsTask?: TaskRecord
  showAllDetails: boolean
  detailsRef: RefObject<HTMLElement | null>
  onClose: () => void
  showNav: boolean
  currentIndex: number
  total: number
  onPrev: () => void
  onNext: () => void
  showTaskNav: boolean
  taskNavIndex: number
  taskNavTotal: number
  onPrevTask: () => void
  onNextTask: () => void
  showInputActions: boolean
  onReplace: () => void
  onRemoveMask?: () => void
  onEdit: () => void
}

/** 内部组件：保证挂载时 DOM 已经存在，所有 ref / effect 都可靠 */
function LightboxInner({
  src,
  comments,
  imageId,
  markupImageId,
  maskPreviewSrc,
  detailsTask,
  showAllDetails,
  detailsRef,
  onClose,
  showNav,
  currentIndex,
  total,
  onPrev,
  onNext,
  showTaskNav,
  taskNavIndex,
  taskNavTotal,
  onPrevTask,
  onNextTask,
  showInputActions,
  onReplace,
  onRemoveMask,
  onEdit,
}: LightboxInnerProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const imageRef = useRef<HTMLImageElement>(null)
  const geometryRef = useRef<{ width: number; height: number; fit: number } | null>(null)
  const openedAtRef = useRef(Date.now())

  // 用 ref 追踪最新变换，避免闭包过期
  const scaleRef = useRef(1)
  const txRef = useRef(0)
  const tyRef = useRef(0)

  // 仅用于触发渲染
  const [, forceRender] = useState(0)
  const rerender = useCallback(() => forceRender((n) => n + 1), [])

  const [detailsOpen, setDetailsOpen] = useState(true)
  const detailsToggleRef = useRef<HTMLButtonElement>(null)
  const imageKey = src ? `${imageId}\0${src}` : null
  const [failedImageKey, setFailedImageKey] = useState<string | null>(null)
  const hasLoadError = src === '' || (imageKey !== null && failedImageKey === imageKey)
  const hasDisplayableImage = Boolean(src) && !hasLoadError
  const hasDisplayableImageRef = useRef(hasDisplayableImage)
  hasDisplayableImageRef.current = hasDisplayableImage
  // 点击评论气泡可收起 / 展开其文字，切换到其他图片时恢复全部展开
  const [hiddenComments, setHiddenComments] = useState<{ imageId: string; indexes: number[] }>({ imageId, indexes: [] })
  // 渲染期间发现图片已切换就直接重置，避免切回原图时沿用旧的收起状态，也不会闪一帧
  if (hiddenComments.imageId !== imageId) setHiddenComments({ imageId, indexes: [] })
  const hiddenCommentIndexes = hiddenComments.indexes
  const toggleComment = (idx: number) => {
    setHiddenComments({
      imageId,
      indexes: hiddenCommentIndexes.includes(idx) ? hiddenCommentIndexes.filter((item) => item !== idx) : [...hiddenCommentIndexes, idx],
    })
  }
  // 拖拽状态
  const dragRef = useRef({
    active: false,
    startX: 0,
    startY: 0,
    baseTx: 0,
    baseTy: 0,
  })

  // 双指缩放状态
  const pinchRef = useRef({
    active: false,
    startDist: 0,
    startScale: 1,
    startTx: 0,
    startTy: 0,
    midX: 0,
    midY: 0,
  })

  // 双击检测（触控）
  const tapRef = useRef({ time: 0, x: 0, y: 0 })
  const hadMultiTouchRef = useRef(false)
  const touchStartedOnImageRef = useRef(false)
  const touchStartedOnControlRef = useRef(false)
  const touchStartRef = useRef<{ x: number; y: number; time: number } | null>(null)
  const touchIntentRef = useRef<TouchIntent>('none')
  const touchMovedRef = useRef(false)
  const swipeHandledRef = useRef(false)
  const doubleTapHandledRef = useRef(false)
  const touchSuppressedRef = useRef(false)
  const closeTapTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  // 判断本次 mousedown → mouseup 是否发生了拖拽，用于区分点击和拖拽
  const didDragRef = useRef(false)
  const suppressNextClickRef = useRef(false)
  const suppressClickTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  // 切换图片时重置缩放
  useLayoutEffect(() => {
    openedAtRef.current = Date.now()
    scaleRef.current = 1
    txRef.current = 0
    tyRef.current = 0
    geometryRef.current = null
    dragRef.current.active = false
    pinchRef.current.active = false
    didDragRef.current = false
    if (closeTapTimerRef.current) {
      clearTimeout(closeTapTimerRef.current)
      closeTapTimerRef.current = null
    }
    rerender()
  }, [src, imageId, rerender])

  const getCenter = useCallback(() => {
    const rect = stageRef.current?.getBoundingClientRect()
    if (!rect) return { cx: 0, cy: 0 }
    return { cx: rect.left + rect.width / 2, cy: rect.top + rect.height / 2 }
  }, [])

  const cancelCloseTap = useCallback(() => {
    if (closeTapTimerRef.current) {
      clearTimeout(closeTapTimerRef.current)
      closeTapTimerRef.current = null
    }
  }, [])

  const suppressNextClickBriefly = useCallback(() => {
    suppressNextClickRef.current = true
    if (suppressClickTimerRef.current) clearTimeout(suppressClickTimerRef.current)
    suppressClickTimerRef.current = setTimeout(() => {
      suppressNextClickRef.current = false
      suppressClickTimerRef.current = null
    }, 350)
  }, [])

  const resetTouchGesture = useCallback(() => {
    touchStartRef.current = null
    touchIntentRef.current = 'none'
    touchMovedRef.current = false
    swipeHandledRef.current = false
    touchStartedOnControlRef.current = false
  }, [])

  const getMaxScale = useCallback(() => Math.max(10, 2 / (geometryRef.current?.fit ?? 1)), [])

  const apply = useCallback((s: number, tx: number, ty: number) => {
    const ns = clamp(s, MIN_SCALE, getMaxScale())
    scaleRef.current = ns
    txRef.current = ns <= 1 ? 0 : tx
    tyRef.current = ns <= 1 ? 0 : ty

    rerender()
  }, [getMaxScale, rerender])

  const measureImage = useCallback(() => {
    const image = imageRef.current
    const stage = stageRef.current
    if (!stage || !image?.naturalWidth || !image.naturalHeight) return
    const width = image.naturalWidth
    const height = image.naturalHeight
    const fit = Math.min(1, stage.clientWidth / width, stage.clientHeight / height)
    if (fit <= 0) return
    const previous = geometryRef.current
    if (previous?.fit === fit && previous.width === width && previous.height === height) return
    geometryRef.current = { width, height, fit }
    // 面板或窗口改变可用空间时，保留已经放大的像素比例
    if (previous && scaleRef.current > 1) apply(scaleRef.current * previous.fit / fit, txRef.current, tyRef.current)
    else rerender()
  }, [apply, rerender])

  useLayoutEffect(() => {
    if (!hasDisplayableImage) return
    measureImage()
    if (typeof ResizeObserver === 'undefined' || !stageRef.current) return
    const observer = new ResizeObserver(measureImage)
    observer.observe(stageRef.current)
    return () => observer.disconnect()
  }, [src, imageId, hasDisplayableImage, measureImage])

  const zoomBy = useCallback((factor: number, x = 0, y = 0) => {
    const scale = scaleRef.current
    const next = clamp(scale * factor, MIN_SCALE, getMaxScale())
    if (next === scale) return
    const ratio = next / scale
    apply(next, x - ratio * (x - txRef.current), y - ratio * (y - tyRef.current))
  }, [apply, getMaxScale])

  // ====== 滚轮缩放 ======
  useEffect(() => {
    const el = containerRef.current
    if (!el) return

    const onWheel = (e: WheelEvent) => {
      if (!hasDisplayableImageRef.current || !e.deltaY || isLightboxControl(e.target)) return
      e.preventDefault()
      const { cx, cy } = getCenter()
      zoomBy(e.deltaY < 0 ? ZOOM_STEP : 1 / ZOOM_STEP, e.clientX - cx, e.clientY - cy)
    }

    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [getCenter, zoomBy])

  // ====== 鼠标拖拽 + 点击关闭 ======
  useEffect(() => {
    const el = containerRef.current
    if (!el) return

    const onDown = (e: MouseEvent) => {
      if (e.button !== 0 || isLightboxControl(e.target)) return
      didDragRef.current = false
      if (scaleRef.current <= 1) return
      e.preventDefault()
      dragRef.current = {
        active: true,
        startX: e.clientX,
        startY: e.clientY,
        baseTx: txRef.current,
        baseTy: tyRef.current,
      }
    }

    const onMove = (e: MouseEvent) => {
      const d = dragRef.current
      if (!d.active) return
      const dx = e.clientX - d.startX
      const dy = e.clientY - d.startY
      if (Math.abs(dx) > 3 || Math.abs(dy) > 3) didDragRef.current = true
      apply(scaleRef.current, d.baseTx + dx, d.baseTy + dy)
    }

    const onUp = () => {
      dragRef.current.active = false
    }

    el.addEventListener('mousedown', onDown)
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    return () => {
      el.removeEventListener('mousedown', onDown)
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
  }, [apply])

  // ====== 单击关闭（仅未缩放且非拖拽） ======
  const onClick = useCallback((e: React.MouseEvent) => {
    if (isLightboxControl(e.target)) return
    if (suppressNextClickRef.current) {
      suppressNextClickRef.current = false
      e.stopPropagation()
      return
    }
    if (didDragRef.current) return
    if (e.target instanceof HTMLImageElement) {
      if (scaleRef.current > 1 || e.detail > 1) return
      if (e.detail === 1) {
        cancelCloseTap()
        closeTapTimerRef.current = setTimeout(onClose, DOUBLE_TAP_DELAY)
        return
      }
    }
    onClose()
  }, [cancelCloseTap, onClose])

  // ====== 鼠标双击缩放 ======
  const onDoubleClick = useCallback((e: React.MouseEvent) => {
    e.stopPropagation()
    if (isLightboxControl(e.target) || !hasDisplayableImageRef.current) return
    cancelCloseTap()
    if (Date.now() - openedAtRef.current < DOUBLE_TAP_DELAY) return
    if (scaleRef.current > 1) {
      apply(1, 0, 0)
    } else {
      const { cx, cy } = getCenter()
      const mx = e.clientX - cx
      const my = e.clientY - cy
      zoomBy(3, mx, my)
    }
  }, [apply, cancelCloseTap, getCenter, zoomBy])

  // ====== 触控事件 ======
  useEffect(() => {
    const el = containerRef.current
    if (!el) return

    const onTouchStart = (e: TouchEvent) => {
      if (touchSuppressedRef.current) return

      if (e.touches.length === 2) {
        if (!hasDisplayableImageRef.current || touchStartedOnControlRef.current || isLightboxControl(e.target)) return
        e.preventDefault()
        cancelCloseTap()
        resetTouchGesture()
        hadMultiTouchRef.current = true
        touchIntentRef.current = 'pinch'
        tapRef.current = { time: 0, x: 0, y: 0 }
        const [a, b] = [e.touches[0], e.touches[1]]
        const dist = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)
        const { cx, cy } = getCenter()
        pinchRef.current = {
          active: true,
          startDist: dist,
          startScale: scaleRef.current,
          startTx: txRef.current,
          startTy: tyRef.current,
          midX: (a.clientX + b.clientX) / 2 - cx,
          midY: (a.clientY + b.clientY) / 2 - cy,
        }
        dragRef.current.active = false
      } else if (e.touches.length === 1) {
        cancelCloseTap()
        const t = e.touches[0]
        const now = Date.now()
        const prev = tapRef.current
        touchStartedOnImageRef.current = e.target instanceof HTMLImageElement
        touchStartedOnControlRef.current = isLightboxControl(e.target)
        touchStartRef.current = { x: t.clientX, y: t.clientY, time: now }
        touchIntentRef.current = 'none'
        touchMovedRef.current = false
        swipeHandledRef.current = false
        if (touchStartedOnControlRef.current) {
          tapRef.current = { time: 0, x: 0, y: 0 }
          return
        }

        // 双击检测
        if (
          touchStartedOnImageRef.current &&
          now - prev.time < DOUBLE_TAP_DELAY &&
          Math.abs(t.clientX - prev.x) < DOUBLE_TAP_DISTANCE &&
          Math.abs(t.clientY - prev.y) < DOUBLE_TAP_DISTANCE
        ) {
          e.preventDefault()
          cancelCloseTap()
          suppressNextClickBriefly()
          doubleTapHandledRef.current = true
          if (scaleRef.current > 1) {
            apply(1, 0, 0)
          } else {
            const { cx, cy } = getCenter()
            const mx = t.clientX - cx
            const my = t.clientY - cy
            zoomBy(3, mx, my)
          }
          tapRef.current = { time: 0, x: 0, y: 0 }
          resetTouchGesture()
          return
        }
        tapRef.current = { time: now, x: t.clientX, y: t.clientY }

        if (scaleRef.current > 1 && touchStartedOnImageRef.current) {
          e.preventDefault()
          dragRef.current = {
            active: true,
            startX: t.clientX,
            startY: t.clientY,
            baseTx: txRef.current,
            baseTy: tyRef.current,
          }
        }
      }
    }

    const onTouchMove = (e: TouchEvent) => {
      if (touchSuppressedRef.current || touchStartedOnControlRef.current) return
      if (pinchRef.current.active && e.touches.length === 2) {
        e.preventDefault()
        const [a, b] = [e.touches[0], e.touches[1]]
        const dist = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)
        const p = pinchRef.current
        const ns = clamp(p.startScale * (dist / p.startDist), MIN_SCALE, getMaxScale())
        const r = ns / p.startScale
        apply(ns, p.midX - r * (p.midX - p.startTx), p.midY - r * (p.midY - p.startTy))
      } else if (dragRef.current.active && e.touches.length === 1) {
        e.preventDefault()
        const t = e.touches[0]
        const d = dragRef.current
        const dx = t.clientX - d.startX
        const dy = t.clientY - d.startY
        if (Math.abs(dx) > SWIPE_INTENT_THRESHOLD || Math.abs(dy) > SWIPE_INTENT_THRESHOLD) {
          touchMovedRef.current = true
          touchIntentRef.current = 'zoom-pan'
        }
        apply(scaleRef.current, d.baseTx + dx, d.baseTy + dy)
      } else if (scaleRef.current <= 1 && e.touches.length === 1 && touchStartRef.current) {
        const t = e.touches[0]
        const dx = t.clientX - touchStartRef.current.x
        const dy = t.clientY - touchStartRef.current.y
        const absX = Math.abs(dx)
        const absY = Math.abs(dy)

        if (absX > SWIPE_INTENT_THRESHOLD || absY > SWIPE_INTENT_THRESHOLD) {
          touchMovedRef.current = true
        }
        if (touchIntentRef.current === 'none' && (absX > SWIPE_INTENT_THRESHOLD || absY > SWIPE_INTENT_THRESHOLD)) {
          touchIntentRef.current = absX > absY ? 'horizontal-swipe' : 'vertical-move'
          if (touchIntentRef.current === 'horizontal-swipe') cancelCloseTap()
        }
        if (touchIntentRef.current === 'horizontal-swipe') {
          e.preventDefault()
        }
      }
    }

    const onTouchEnd = (e: TouchEvent) => {
      if (e.touches.length < 2) pinchRef.current.active = false
      if (e.touches.length === 0) {
        dragRef.current.active = false
        if (touchSuppressedRef.current) {
          touchSuppressedRef.current = false
          cancelCloseTap()
          suppressNextClickBriefly()
          tapRef.current = { time: 0, x: 0, y: 0 }
          resetTouchGesture()
          return
        }
        if (hadMultiTouchRef.current) {
          hadMultiTouchRef.current = false
          tapRef.current = { time: 0, x: 0, y: 0 }
          resetTouchGesture()
          return
        }

        if (doubleTapHandledRef.current) {
          doubleTapHandledRef.current = false
          resetTouchGesture()
          return
        }

        const start = touchStartRef.current
        if (!start) {
          resetTouchGesture()
          return
        }
        const changed = e.changedTouches[0]
        const dx = changed ? changed.clientX - start.x : 0
        const elapsed = Date.now() - start.time
        const intent = touchIntentRef.current
        const moved = touchMovedRef.current

        if (intent === 'horizontal-swipe' && scaleRef.current <= 1) {
          cancelCloseTap()
          suppressNextClickBriefly()
          swipeHandledRef.current = Math.abs(dx) >= SWIPE_ACTION_THRESHOLD
          tapRef.current = { time: 0, x: 0, y: 0 }
          e.preventDefault()
          if (swipeHandledRef.current) {
            if (dx < 0 && showNav) onNext()
            if (dx > 0 && showNav) onPrev()
          }
          resetTouchGesture()
          return
        }

        if (moved || intent === 'vertical-move' || intent === 'zoom-pan' || elapsed >= TAP_MAX_DURATION) {
          cancelCloseTap()
          suppressNextClickBriefly()
          tapRef.current = { time: 0, x: 0, y: 0 }
          resetTouchGesture()
          return
        }

        // 触摸设备会在 touchend 后补发 click，这里接管点按，避免首个点按关闭导致双击缩放失效。
        suppressNextClickBriefly()

        // 单击关闭：未缩放时图片也可点按关闭；图片上的关闭延迟到双击窗口后，避免破坏双击缩放。
        if (touchStartedOnControlRef.current) {
          resetTouchGesture()
          return
        }
        if (scaleRef.current <= 1 && touchStartedOnImageRef.current) {
          cancelCloseTap()
          closeTapTimerRef.current = setTimeout(() => {
            closeTapTimerRef.current = null
            suppressGlobalClicks()
            onClose()
          }, DOUBLE_TAP_DELAY)
        } else if (!touchStartedOnImageRef.current) {
          cancelCloseTap()
          suppressGlobalClicks()
          if (e.cancelable) e.preventDefault()
          onClose()
        }
        resetTouchGesture()
      }
    }

    const onTouchCancel = () => {
      cancelCloseTap()
      tapRef.current = { time: 0, x: 0, y: 0 }
      hadMultiTouchRef.current = false
      doubleTapHandledRef.current = false
      touchSuppressedRef.current = false
      pinchRef.current.active = false
      dragRef.current.active = false
      resetTouchGesture()
    }

    const onContextMenu = () => {
      cancelCloseTap()
      tapRef.current = { time: 0, x: 0, y: 0 }
      dragRef.current.active = false
      suppressNextClickBriefly()
      if (touchStartRef.current) {
        touchSuppressedRef.current = true
      }
    }

    el.addEventListener('touchstart', onTouchStart, { passive: false })
    el.addEventListener('touchmove', onTouchMove, { passive: false })
    el.addEventListener('touchend', onTouchEnd)
    el.addEventListener('touchcancel', onTouchCancel)
    el.addEventListener('contextmenu', onContextMenu)
    return () => {
      cancelCloseTap()
      if (suppressClickTimerRef.current) {
        clearTimeout(suppressClickTimerRef.current)
        suppressClickTimerRef.current = null
      }
      el.removeEventListener('touchstart', onTouchStart)
      el.removeEventListener('touchmove', onTouchMove)
      el.removeEventListener('touchend', onTouchEnd)
      el.removeEventListener('touchcancel', onTouchCancel)
      el.removeEventListener('contextmenu', onContextMenu)
    }
  }, [apply, cancelCloseTap, getCenter, getMaxScale, onClose, onNext, onPrev, resetTouchGesture, showNav, suppressNextClickBriefly, zoomBy])

  const s = scaleRef.current
  const tx = txRef.current
  const ty = tyRef.current
  const isZoomed = s > 1
  const isDragging = dragRef.current.active || pinchRef.current.active
  const geometry = hasDisplayableImage ? geometryRef.current : null
  const zoom = s * (geometry?.fit ?? 1)
  const imageSize = geometry ? `${geometry.width} × ${geometry.height}` : undefined
  const showDetails = detailsTask && detailsOpen
  const showBottomActions = showInputActions || showTaskNav

  const navBtnClass =
    'absolute top-1/2 -translate-y-1/2 p-2 rounded-full bg-white/80 text-gray-800 hover:bg-white dark:bg-black/40 dark:text-white dark:hover:bg-black/60 transition-all z-10 backdrop-blur-sm shadow-md border border-gray-200/50 dark:border-transparent'

  const viewport = (
    <div
      ref={containerRef}
      data-lightbox-root
      className="relative min-h-0 min-w-0 flex-1 select-none overflow-hidden"
      style={{ cursor: isZoomed ? (isDragging ? 'grabbing' : 'grab') : 'pointer' }}
      onClick={onClick}
      onDoubleClick={onDoubleClick}
    >
      <div className="absolute inset-0 bg-black/35 dark:bg-black/70 backdrop-blur-md animate-fade-in" />
      <div ref={stageRef} className={`absolute inset-x-4 top-14 flex items-center justify-center animate-zoom-in sm:inset-x-10 ${showBottomActions ? 'bottom-[max(7rem,calc(var(--safe-area-bottom)+6.25rem))]' : 'bottom-[max(4rem,calc(var(--safe-area-bottom)+3.25rem))]'}`}>
        <div
          className="relative flex items-center justify-center"
          style={{
            transform: `translate(${tx}px, ${ty}px) scale(${s})`,
            transition: isDragging ? 'none' : 'transform 0.2s ease-out',
            willChange: 'transform',
          }}
        >
          {hasDisplayableImage && src ? (
            <>
              <img
                key={imageId}
                ref={imageRef}
                src={src}
                data-image-id={imageId}
                className={`saveable-image object-contain rounded-lg shadow-2xl ${geometry ? 'max-w-none' : 'max-w-[90vw] max-h-[65vh]'}`}
                style={geometry ? { width: geometry.width * geometry.fit, height: geometry.height * geometry.fit } : undefined}
                onLoad={measureImage}
                onDragStart={(e) => e.preventDefault()}
                onError={() => setFailedImageKey(imageKey)}
                alt=""
              />
              {maskPreviewSrc && (
                <img
                  src={maskPreviewSrc}
                  className="absolute inset-0 w-full h-full object-contain rounded-lg pointer-events-none"
                  alt=""
                />
              )}
              {markupImageId && <MarkupOverlay key={markupImageId} imageId={markupImageId} className="object-contain rounded-lg" />}
              {comments.map((comment, idx) => (
                // 气泡尖角落在评论位置，并抵消外层缩放，保持屏幕上的大小不变；靠右的评论文字放到气泡左侧，避免伸出图片
                <div
                  key={idx}
                  className="pointer-events-none absolute"
                  style={{
                    left: `${comment.x * 100}%`,
                    bottom: `${(1 - comment.y) * 100}%`,
                    transform: `scale(${1 / s})`,
                    transformOrigin: '0 100%',
                    transition: isDragging ? 'none' : 'transform 0.2s ease-out',
                  }}
                >
                  {/* 用按钮承载气泡，触摸手势会把它识别为控件，点按不会关闭预览 */}
                  <button
                    type="button"
                    aria-label={hiddenCommentIndexes.includes(idx) ? t('lightbox.showComment', { value: idx + 1 }) : t('lightbox.hideComment', { value: idx + 1 })}
                    aria-pressed={!hiddenCommentIndexes.includes(idx)}
                    className="pointer-events-auto block cursor-pointer"
                    onClick={(e) => {
                      e.stopPropagation()
                      toggleComment(idx)
                    }}
                    onDoubleClick={(e) => e.stopPropagation()}
                  >
                    <CommentPin index={idx} />
                  </button>
                  {/* 收起时向气泡一侧缩小淡出 */}
                  <span className={`absolute bottom-0 w-max max-w-[18rem] whitespace-pre-wrap break-words rounded-xl border border-line bg-popover px-3 py-2 text-sm leading-snug text-fg shadow-lg backdrop-blur-md transition-[opacity,transform] duration-150 ease-out ${
                    comment.x > 0.6 ? 'right-full mr-1.5 origin-bottom-right' : 'left-full ml-1.5 origin-bottom-left'
                  } ${hiddenCommentIndexes.includes(idx) ? 'scale-75 opacity-0' : 'scale-100 opacity-100'}`}>
                    {comment.text}
                  </span>
                </div>
              ))}
            </>
          ) : hasLoadError ? (
            <div
              role="status"
              className="scrim-chip flex items-center gap-2 rounded-2xl px-4 py-3 text-sm font-medium shadow-lg"
            >
              <ExclamationIcon className="w-5 h-5 shrink-0" />
              <span>{t('runtimeErrors.imageLoadFailed')}</span>
            </div>
          ) : (
            <div
              role="status"
              aria-busy="true"
              className="scrim-chip flex items-center justify-center rounded-2xl p-4 shadow-lg"
            >
              <SpinnerIcon className="w-7 h-7 animate-spin" />
            </div>
          )}
        </div>
      </div>

      <div data-lightbox-control className="absolute right-3 top-[max(0.75rem,var(--safe-area-top))] z-20 flex items-center gap-2">
        {detailsTask && !detailsOpen && (
          <button
            ref={detailsToggleRef}
            type="button"
            aria-label={t('lightbox.showDetails')}
            aria-expanded="false"
            className="scrim-btn size-9 rounded-full"
            onClick={() => {
              setDetailsOpen(true)
              requestAnimationFrame(() => detailsRef.current?.querySelector('button')?.focus())
            }}
          >
            <InfoCircleIcon className="size-5" />
          </button>
        )}
        <button type="button" aria-label={t('common.close')} className="scrim-btn size-9 rounded-full" onClick={onClose}>
          <CloseIcon className="size-5" />
        </button>
      </div>

      {/* 左右切换按钮 */}
      {showNav && (
        <>
          <button
            type="button"
            aria-label={t('taskNavigation.previousImage')}
            className={`${navBtnClass} left-3 sm:left-5`}
            onClick={(e) => { e.stopPropagation(); onPrev() }}
            onDoubleClick={(e) => e.stopPropagation()}
          >
            <svg className="w-5 h-5 sm:w-6 sm:h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
            </svg>
          </button>
          <button
            type="button"
            aria-label={t('taskNavigation.nextImage')}
            className={`${navBtnClass} right-3 sm:right-5`}
            onClick={(e) => { e.stopPropagation(); onNext() }}
            onDoubleClick={(e) => e.stopPropagation()}
          >
            <svg className="w-5 h-5 sm:w-6 sm:h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
            </svg>
          </button>
        </>
      )}

      {/* 跨任务切换 */}
      {showTaskNav && !showInputActions && (
        <div className="pointer-events-none absolute inset-x-0 bottom-[max(4rem,calc(var(--safe-area-bottom)+3.25rem))] z-10 flex justify-center px-4">
          <TaskNavigationBar
            currentIndex={taskNavIndex}
            total={taskNavTotal}
            onPrev={onPrevTask}
            onNext={onNextTask}
            shortcutMode="modified-arrows"
          />
        </div>
      )}

      {/* 参考图操作 */}
      {showInputActions && !isZoomed && (
        <div
          data-lightbox-control
          className="absolute bottom-[max(4rem,calc(var(--safe-area-bottom)+3.25rem))] left-1/2 z-10 flex w-max -translate-x-1/2 items-center gap-2 rounded-2xl bg-white/90 dark:bg-black/60 p-2 backdrop-blur-xl border border-gray-200/80 dark:border-white/15 shadow-2xl transition-colors"
          onClick={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            className="flex items-center justify-center gap-2 whitespace-nowrap rounded-xl px-5 py-2.5 text-sm font-medium text-gray-700 hover:bg-gray-100 dark:text-white/90 dark:hover:bg-white/15 transition active:scale-95"
            onClick={onReplace}
          >
            <RefreshIcon className="w-4 h-4" />
            <span>{t('lightbox.replaceImage')}</span>
          </button>
          <button
            type="button"
            disabled={!onRemoveMask && !hasDisplayableImage}
            className="flex items-center justify-center gap-2 whitespace-nowrap rounded-xl btn-primary px-5 py-2.5 text-sm font-medium shadow-md transition enabled:hover:shadow-blue-500/25 enabled:active:scale-95 disabled:cursor-not-allowed disabled:opacity-50"
            onClick={onRemoveMask ?? onEdit}
          >
            {onRemoveMask ? <CloseIcon className="w-4 h-4" /> : <EditIcon className="w-4 h-4" />}
            <span>{onRemoveMask ? t('common.removeMask') : t('lightbox.editImage')}</span>
          </button>
        </div>
      )}

      {hasDisplayableImage && (
        <LightboxToolbar
          isFit={!isZoomed}
          isOriginal={Boolean(geometry) && Math.abs(zoom - 1) < 1e-6}
          canZoomIn={s < getMaxScale()}
          percent={geometry || isZoomed ? Math.round(zoom * 100) : undefined}
          imageSize={imageSize}
          onFit={() => apply(1, 0, 0)}
          onOriginal={() => apply(1 / (geometryRef.current?.fit ?? 1), 0, 0)}
          onZoomOut={() => zoomBy(1 / ZOOM_STEP)}
          onZoomIn={() => zoomBy(ZOOM_STEP)}
        />
      )}
      {/* 指示器 */}
      {showNav && (
        <div className="absolute top-[max(0.875rem,var(--safe-area-top))] left-1/2 -translate-x-1/2 pointer-events-none z-10">
          <span className="px-3 py-1 bg-white/90 dark:bg-black/60 text-gray-800 dark:text-white/90 text-sm font-medium rounded-full backdrop-blur-md shadow-lg border border-gray-200/80 dark:border-white/15">
            {currentIndex + 1} / {total}
          </span>
        </div>
      )}
    </div>
  )

  return (
    <div className="fixed inset-0 z-[60] flex flex-col md:flex-row">
      {viewport}
      {showDetails && (
        <LightboxDetails
          task={detailsTask}
          imageId={imageId}
          imageSize={geometry ? `${geometry.width}×${geometry.height}` : ''}
          showAll={showAllDetails}
          panelRef={detailsRef}
          onCollapse={() => {
            setDetailsOpen(false)
            requestAnimationFrame(() => detailsToggleRef.current?.focus())
          }}
        />
      )}
    </div>
  )
}
