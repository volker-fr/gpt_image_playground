import { useStore } from '../../store'
import { FavoriteCollectionListModal } from './FavoriteCollectionListModal'
import { t } from '../../lib/i18n'

export function ManageCollectionsModal() {
  const open = useStore((s) => s.isManageCollectionsModalOpen)
  const closeManage = useStore((s) => s.closeManageCollectionsModal)

  return (
    <FavoriteCollectionListModal
      open={open}
      onClose={closeManage}
      title={t('管理收藏夹', 'Manage collections')}
      description={t('在这里管理你的收藏夹列表及排序。', 'Manage and reorder your collections.')}
    />
  )
}
