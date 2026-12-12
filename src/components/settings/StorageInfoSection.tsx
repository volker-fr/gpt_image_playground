import { useEffect, useState } from 'react'
import { changeDataDir, getStorageInfo, openStorageDir, pickDataDir, type StorageInfo } from '../../lib/dbTauri'
import { formatBytes } from '../../lib/formatBytes'
import { flushTauriStorage } from '../../lib/tauriStorage'
import { useStore } from '../../store'
import { DatabaseIcon, ExternalLinkIcon } from '../icons'
import { TooltipButton } from '../TooltipButton'
import { PathBox } from './saveDirMigration'
import { SETTING_BLOCK_BUTTON_CLASS, SETTING_CARD_CLASS } from './settingFields'
import { t } from '../../lib/i18n'

/** 仅客户端：显示本地数据目录与占用空间，可更改数据目录 */
export default function StorageInfoSection() {
  const showToast = useStore((s) => s.showToast)
  const setConfirmDialog = useStore((s) => s.setConfirmDialog)
  const [info, setInfo] = useState<StorageInfo | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    getStorageInfo()
      .then(setInfo)
      .catch((err) => {
        console.error('读取存储信息失败：', err)
        setError(err instanceof Error ? err.message : String(err))
      })
  }, [])

  const handleOpen = async () => {
    try {
      await openStorageDir()
    } catch (err) {
      console.error('打开数据目录失败：', err)
      showToast(err instanceof Error ? err.message : t('打开数据目录失败', 'Could not open the data folder'), 'error')
    }
  }

  const handleChange = async () => {
    const change = await pickDataDir().catch((err) => {
      console.error('选择数据目录失败：', err)
      setConfirmDialog({
        title: t('无法使用该目录', 'Cannot use this folder'),
        message: err instanceof Error ? err.message : String(err),
        confirmText: t('我知道了', 'OK'),
        showCancel: false,
      })
      return null
    })
    if (!change) return
    if (change.blocked) {
      setConfirmDialog({
        title: t('无法使用该目录', 'Cannot use this folder'),
        message: change.blocked,
        content: <PathBox rows={[[t('当前目录', 'Current folder'), change.from], [t('所选目录', 'Selected folder'), change.to]]} />,
        confirmText: t('我知道了', 'OK'),
        showCancel: false,
      })
      return
    }
    setConfirmDialog({
      title: t('更改数据目录', 'Change data folder'),
      message: t(`将 **${change.files}** 个文件（${formatBytes(change.bytes)}）复制到新目录，然后重启客户端。`, `Copy **${change.files}** files (${formatBytes(change.bytes)}) to the new folder and restart the app.`),
      content: (
        <div className="space-y-3">
          <PathBox rows={[[t('原目录', 'Old folder'), change.from], [t('新目录', 'New folder'), change.to]]} />
          <p className="text-xs leading-relaxed text-fg-muted">
            {t('完成后会删除原目录。正在生成的任务会中断。', 'The old folder will be removed after copying. Running tasks will stop.')}
          </p>
        </div>
      ),
      confirmText: t('重启并更改', 'Change and restart'),
      busyText: t('正在重启…', 'Restarting…'),
      awaitAction: true,
      action: async () => {
        try {
          // 重启前写入尚未保存的设置
          await flushTauriStorage()
          await changeDataDir()
          return false
        } catch (err) {
          console.error('更改数据目录失败：', err)
          showToast(err instanceof Error ? err.message : t('更改数据目录失败', 'Could not change the data folder'), 'error')
          return true
        }
      },
    })
  }

  const rows = info
    ? [
        [t('数据库', 'Database'), formatBytes(info.dbBytes)],
        [t('原图', 'Original images'), t(`${formatBytes(info.imageBytes)}（${info.imageCount} 张）`, `${formatBytes(info.imageBytes)} (${info.imageCount} images)`)],
        [t('缩略图', 'Thumbnails'), formatBytes(info.thumbnailBytes)],
      ]
    : []

  return (
    <div className={`${SETTING_CARD_CLASS} space-y-4`}>
      <div className="flex items-center gap-2 mb-1">
        <DatabaseIcon className="w-4 h-4 text-fg-body" />
        <h4 className="text-sm font-bold text-fg">{t('本地存储', 'Local storage')}</h4>
      </div>
      {error ? (
        <p className="text-xs text-tone-red break-all">{error}</p>
      ) : (
        <div className="space-y-2 text-xs text-fg-muted">
          <div className="break-all">
            <span className="text-fg-secondary">{t('数据目录：', 'Data folder:')}</span>
            <span className="select-text">{info?.dataDir ?? t('读取中…', 'Loading…')}</span>
            {info && (
              // 紧跟在路径末尾，与文字同高同色，悬停时才加深
              <TooltipButton
                tooltip={t('打开数据目录', 'Open data folder')}
                onClick={handleOpen}
                wrapperClassName="relative ml-1 inline-flex align-[-2px]"
                className="inline-flex text-fg-faint transition hover:text-tone-blue"
              >
                <ExternalLinkIcon className="h-3.5 w-3.5" />
              </TooltipButton>
            )}
          </div>
          {/* 统计期间占住一行，避免加载完后内容下移、恢复的滚动位置被截短 */}
          {rows.length > 0 ? (
            <div className="flex flex-wrap gap-x-6 gap-y-1">
              {rows.map(([label, value]) => (
                <span key={label}>
                  <span className="text-fg-secondary">{label}：</span>
                  {value}
                </span>
              ))}
            </div>
          ) : (
            <div>{t('正在统计占用空间…', 'Calculating storage usage…')}</div>
          )}
        </div>
      )}
      <button
        onClick={handleChange}
        className={SETTING_BLOCK_BUTTON_CLASS}
      >
        {t('更改数据目录', 'Change data folder')}
      </button>
    </div>
  )
}
