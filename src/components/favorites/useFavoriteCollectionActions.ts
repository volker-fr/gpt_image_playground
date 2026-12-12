import { useCallback, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent } from 'react'
import type { FavoriteCollection, TaskRecord } from '../../types'
import {
  deleteFavoriteCollection,
  renameFavoriteCollection,
  useStore,
} from '../../store'
import { getTaskFavoriteCollectionIds } from '../../lib/favoriteState'
import { t } from '../../lib/i18n'

export function useFavoriteCollectionActions() {
  const tasks = useStore((s) => s.tasks)
  const collections = useStore((s) => s.favoriteCollections)
  const defaultFavoriteCollectionId = useStore((s) => s.defaultFavoriteCollectionId)
  const setDefaultFavoriteCollectionId = useStore((s) => s.setDefaultFavoriteCollectionId)
  const setConfirmDialog = useStore((s) => s.setConfirmDialog)

  const [editingId, setEditingId] = useState<string | null>(null)
  const [editingName, setEditingName] = useState('')

  const cancelRename = useCallback(() => {
    setEditingId(null)
    setEditingName('')
  }, [])

  const startRename = (e: ReactMouseEvent, collection: FavoriteCollection) => {
    e.preventDefault()
    e.stopPropagation()
    setEditingId(collection.id)
    setEditingName(collection.name)
  }

  const confirmRename = () => {
    if (editingId && editingName.trim()) renameFavoriteCollection(editingId, editingName.trim())
    cancelRename()
  }

  const handleRenameKeyDown = (e: ReactKeyboardEvent) => {
    if (e.nativeEvent.isComposing) return
    if (e.key === 'Enter') {
      e.preventDefault()
      confirmRename()
    } else if (e.key === 'Escape') {
      e.preventDefault()
      cancelRename()
    }
  }

  const handleDelete = (collection: FavoriteCollection, collectionTasks?: TaskRecord[]) => {
    if (collections.length <= 1) return
    const targetTasks = collectionTasks ?? tasks.filter(
      (task) => getTaskFavoriteCollectionIds(task, defaultFavoriteCollectionId).includes(collection.id),
    )
    const imageCount = new Set(targetTasks.flatMap((task) => task.outputImages || [])).size
    setConfirmDialog({
      title: t('删除收藏夹', 'Delete collection'),
      message: t('确定要删除收藏夹「{0}」吗？', 'Delete the collection “{0}”?', collection.name),
      checkbox: imageCount > 0
        ? {
            label: t('同时删除收藏夹中的图片（{0} 张）', 'Also delete images in this collection ({0})', imageCount),
            tone: 'danger',
          }
        : undefined,
      action: (deleteImages = false) => {
        void deleteFavoriteCollection(collection.id, deleteImages)
      },
    })
  }

  const handleSetDefault = (collection: FavoriteCollection) => {
    if (collection.id === defaultFavoriteCollectionId) {
      setDefaultFavoriteCollectionId(null)
      return
    }
    const current = collections.find((item) => item.id === defaultFavoriteCollectionId)
    if (!current) {
      setDefaultFavoriteCollectionId(collection.id)
      return
    }
    setConfirmDialog({
      title: t('修改默认收藏夹', 'Change default collection'),
      message: t('确定要将默认收藏夹从「{0}」改为「{1}」吗？', 'Change the default collection from “{0}” to “{1}”?', current.name, collection.name),
      action: () => setDefaultFavoriteCollectionId(collection.id),
    })
  }

  return {
    editingId,
    editingName,
    setEditingName,
    startRename,
    confirmRename,
    cancelRename,
    handleRenameKeyDown,
    handleDelete,
    handleSetDefault,
  }
}
