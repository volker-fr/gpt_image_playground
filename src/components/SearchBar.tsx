import { useEffect, useRef } from 'react'
import { clearFailedTasks, useStore, taskMatchesFilterStatus, taskMatchesSearchQuery } from '../store'
import { ALL_FAVORITES_COLLECTION_ID, getTaskFavoriteCollectionIds } from '../lib/favoriteState'
import { isPrivacyHiddenTask } from '../lib/privacyMode'
import { ChevronLeftIcon, CollectionManageIcon, FavoriteIcon, SearchIcon, TrashIcon } from './icons'
import Select from './Select'
import { TooltipButton } from './TooltipButton'
import { t } from '../lib/i18n'

export default function SearchBar() {
  const rootRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const searchQuery = useStore((s) => s.searchQuery)
  const setSearchQuery = useStore((s) => s.setSearchQuery)
  const filterStatus = useStore((s) => s.filterStatus)
  const setFilterStatus = useStore((s) => s.setFilterStatus)
  const clearSelection = useStore((s) => s.clearSelection)
  const filterFavorite = useStore((s) => s.filterFavorite)
  const setFilterFavorite = useStore((s) => s.setFilterFavorite)
  const activeFavoriteCollectionId = useStore((s) => s.activeFavoriteCollectionId)
  const setActiveFavoriteCollectionId = useStore((s) => s.setActiveFavoriteCollectionId)
  const openManageCollectionsModal = useStore((s) => s.openManageCollectionsModal)
  const failedCount = useStore((s) => {
    const q = s.searchQuery.trim().toLowerCase()
    return s.tasks.filter((task) => {
      if (!taskMatchesFilterStatus(task, 'error') || isPrivacyHiddenTask(s.privacyMode, task)) return false
      if (s.filterFavorite) {
        if (!task.isFavorite) return false
        if (s.activeFavoriteCollectionId && s.activeFavoriteCollectionId !== ALL_FAVORITES_COLLECTION_ID && !getTaskFavoriteCollectionIds(task, s.defaultFavoriteCollectionId).includes(s.activeFavoriteCollectionId)) return false
      }
      return taskMatchesSearchQuery(task, q)
    }).length
  })
  const setConfirmDialog = useStore((s) => s.setConfirmDialog)
  const privacyMode = useStore((s) => Boolean(s.privacyMode))
  const inCollectionOverview = filterFavorite && !activeFavoriteCollectionId
  const isFailedFilter = filterStatus === 'error'
  const favoriteTooltip = activeFavoriteCollectionId ? t('返回收藏夹', 'Back to collections') : filterFavorite ? t('退出收藏夹', 'Leave collection') : t('收藏夹', 'Collections')

  useEffect(() => {
    const handleDocumentMouseDown = (event: MouseEvent) => {
      if (document.activeElement !== inputRef.current) return

      const target = event.target instanceof Element ? event.target : document.elementFromPoint(event.clientX, event.clientY)
      if (!target) return
      if (rootRef.current?.contains(target)) return
      if (!target.closest('[data-drag-select-surface]')) return
      if (target.closest('.task-card-wrapper, .favorite-collection-card-wrapper')) return

      inputRef.current?.blur()
    }

    document.addEventListener('mousedown', handleDocumentMouseDown, true)
    return () => document.removeEventListener('mousedown', handleDocumentMouseDown, true)
  }, [])

  const handleFavoriteClick = () => {
    if (activeFavoriteCollectionId) {
      setActiveFavoriteCollectionId(null)
      return
    }
    setFilterFavorite(!filterFavorite)
  }

  const handleClearFailed = () => {
    const state = useStore.getState()
    const q = state.searchQuery.trim().toLowerCase()
    const failedTaskIds = state.tasks
      .filter((task) => {
        if (!taskMatchesFilterStatus(task, 'error') || isPrivacyHiddenTask(state.privacyMode, task)) return false
        if (state.filterFavorite) {
          if (!task.isFavorite) return false
          if (state.activeFavoriteCollectionId && state.activeFavoriteCollectionId !== ALL_FAVORITES_COLLECTION_ID && !getTaskFavoriteCollectionIds(task, state.defaultFavoriteCollectionId).includes(state.activeFavoriteCollectionId)) return false
        }
        return taskMatchesSearchQuery(task, q)
      })
      .map((task) => task.id)
    const failedTaskCount = failedTaskIds.length
    if (failedTaskCount === 0) return

    setConfirmDialog({
      title: t('清除失败记录', 'Clear failed results'),
      message: t('确定清除筛选范围内的失败记录吗？\n纯失败任务会被删除；部分失败任务只会清除失败标记，保留已成功图片。共 {0} 条记录。', 'Clear failures in the current filter?\nTasks with no successful images will be deleted. Successful images from partially failed tasks will be kept. Affected tasks: {0}.', failedTaskCount),
      confirmText: t('清除', 'Clear'),
      cancelText: t('取消', 'Cancel'),
      tone: 'danger',
      action: () => clearFailedTasks(failedTaskIds),
    })
  }

  const handleStatusChange = (val: any) => {
    if (val === filterStatus) return
    setFilterStatus(val)
    clearSelection()
  }

  return (
    <div ref={rootRef} data-no-drag-select className="mt-6 mb-4 flex gap-3">
      <div className="flex gap-2 flex-shrink-0 z-20">
        {!privacyMode && (
          <TooltipButton
            tooltip={favoriteTooltip}
            onClick={handleFavoriteClick}
            className={`p-2.5 rounded-xl border transition-all ${
              filterFavorite
                ? 'border-transparent bg-yellow-400/[0.15] dark:bg-yellow-500/[0.15] text-yellow-500'
                : 'border-transparent bg-fill text-fg-faint hover:bg-fill-hover'
            }`}
          >
            {activeFavoriteCollectionId ? <ChevronLeftIcon className="w-5 h-5" /> : <FavoriteIcon filled={filterFavorite} className="w-5 h-5" />}
          </TooltipButton>
        )}
        {inCollectionOverview && (
          <TooltipButton
            tooltip={t('管理收藏夹', 'Manage collections')}
            onClick={openManageCollectionsModal}
            className="p-2.5 rounded-xl border border-transparent bg-fill text-fg-faint hover:bg-fill-hover transition-all"
          >
            <CollectionManageIcon className="w-5 h-5" />
          </TooltipButton>
        )}
        {!inCollectionOverview && (
          <>
            <div className="relative w-[88px]">
              <Select
                value={filterStatus}
                onChange={handleStatusChange}
                options={[
                  { label: t('全部', 'All'), value: 'all' },
                  { label: t('已完成', 'Completed'), value: 'done' },
                  { label: t('生成中', 'Generating'), value: 'running' },
                  { label: t('失败', 'Failed'), value: 'error' },
                ]}
                className="px-3 py-2.5 rounded-xl border border-transparent bg-fill hover:bg-fill-hover text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-400 transition"
              />
            </div>
            {isFailedFilter && (
              <TooltipButton
                tooltip={failedCount > 0 ? t('清除 {0} 条失败记录', 'Clear {0} failed tasks', failedCount) : t('没有失败记录', 'No failed tasks')}
                onClick={handleClearFailed}
                disabled={failedCount === 0}
                className="flex h-[42px] w-[42px] shrink-0 items-center justify-center rounded-xl border border-transparent bg-fill text-fg-faint transition-all hover:bg-fill-hover hover:text-fg-secondary focus:outline-none focus:ring-2 focus:ring-blue-500/30 disabled:cursor-not-allowed disabled:opacity-55 disabled:hover:bg-fill disabled:hover:text-fg-faint"
              >
                <TrashIcon className="h-[18px] w-[18px]" />
              </TooltipButton>
            )}
          </>
        )}
      </div>
      <div className="relative z-10 flex-1">
        <SearchIcon className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-fg-faint" />
        <input
          ref={inputRef}
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          type="text"
          placeholder={inCollectionOverview ? t('搜索收藏夹名称...', 'Search collections…') : t('搜索提示词、参数...', 'Search prompts and parameters…')}
          className="w-full pl-10 pr-4 py-2.5 rounded-xl border border-transparent bg-fill text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-400 transition"
        />
      </div>
    </div>
  )
}
