import { createPortal } from 'react-dom'
import { useDialogLayer } from '../../hooks/useDialogLayer'
import type { ZipDownloadRoute } from '../../types'
import { Checkbox } from '../Checkbox'
import { CloseIcon } from '../icons'
import { t } from '../../lib/i18n'

export const ZIP_DOWNLOAD_ROUTE_OPTIONS: Array<{ route: ZipDownloadRoute; label: [string, string]; description: [string, string] }> = [
  { route: 'task-selection', label: ['任务列表 > 多选', 'Task list > Multi-select'], description: ['主页或收藏夹详情中框选、Ctrl/⌘ 点选或移动端滑动选中任务后的“下载选中”。', 'Download selected tasks from the home screen or a collection after box selection, Ctrl/⌘-click, or swiping on mobile.'] },
  { route: 'favorite-collection-selection', label: ['收藏夹列表 > 多选', 'Collection list > Multi-select'], description: ['收藏夹概览页选中一个或多个收藏夹后的“下载选中”。', 'Download selected collections from the collections overview.'] },
  { route: 'image-context-menu-all', label: ['图片右键菜单 > 下载全部', 'Image context menu > Download all'], description: ['右键图片时下载同一组输出图片。', 'Download all images from the same output group from the image context menu.'] },
  { route: 'task-detail-all', label: ['任务详情 > 下载全部', 'Task details > Download all'], description: ['任务详情弹窗中下载当前任务的所有输出图。', 'Download all output images from the current task.'] },
  { route: 'task-detail-partial', label: ['任务详情 > 下载中间步骤图', 'Task details > Download previews'], description: ['任务详情弹窗中下载流式生成保留的中间步骤图。', 'Download previews saved during streaming generation.'] },
  { route: 'agent-round-all', label: ['Agent 对话轮次 > 下载所有图片', 'Agent turn > Download all images'], description: ['Agent 对话中下载某轮回复关联的全部图片。', 'Download all images from the current Agent reply.'] },
]

interface ZipDownloadRouteModalProps {
  routes: ZipDownloadRoute[]
  onSetEnabled: (route: ZipDownloadRoute, enabled: boolean) => void
  onClose: () => void
}

export default function ZipDownloadRouteModal({
  routes,
  onSetEnabled,
  onClose,
}: ZipDownloadRouteModalProps) {
  const layer = useDialogLayer(onClose)
  return createPortal(
    <div
      data-no-drag-select
      className="modal-shell"
      onClick={onClose}
    >
      <div className="modal-backdrop" />
      <div
        className="relative z-10 w-full max-w-md modal-panel animate-confirm-in flex flex-col max-h-[85vh] sm:max-h-[90vh]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="shrink-0 p-6 pb-2">
          <div className="mb-3 flex items-center justify-between gap-4">
            <h3 className="text-base font-bold text-fg">{t('使用压缩包进行批量下载', 'Download batches as ZIP')}</h3>
            <button
              type="button"
              onClick={onClose}
              className="modal-close shrink-0"
              aria-label={t('关闭', 'Close')}
            >
              <CloseIcon className="h-5 w-5" />
            </button>
          </div>

          <div data-selectable-text className="text-sm leading-relaxed text-fg-muted">
            {t('开启后，在对应途径进行批量下载时会将结果下载为一个 ZIP，而不是多个图片文件。', 'For each enabled location, download a single ZIP file containing all selected images.')}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto px-6 space-y-3 custom-scrollbar min-h-0 py-2">
          {ZIP_DOWNLOAD_ROUTE_OPTIONS.map((option) => {
            const isChecked = routes.includes(option.route)
            return (
              <div
                key={option.route}
                role="checkbox"
                aria-checked={isChecked}
                tabIndex={0}
                onClick={() => onSetEnabled(option.route, !isChecked)}
                onKeyDown={(event) => {
                  if (event.key !== 'Enter' && event.key !== ' ') return
                  event.preventDefault()
                  onSetEnabled(option.route, !isChecked)
                }}
                className={`cursor-pointer rounded-2xl border border-transparent p-3.5 transition-colors focus:outline-none focus:ring-2 focus:ring-blue-500/20 ${isChecked ? 'bg-tint-blue' : 'bg-fill hover:bg-fill-hover'}`}
              >
                <div onClick={(event) => event.stopPropagation()}>
                  <Checkbox
                    checked={isChecked}
                    onChange={(checked) => onSetEnabled(option.route, checked)}
                    label={<span className="text-sm font-medium text-fg-body">{t(...option.label)}</span>}
                  />
                </div>
                <div data-selectable-text className="mt-1.5 pl-6 text-xs leading-relaxed text-fg-muted">
                  {t(...option.description)}
                </div>
              </div>
            )
          })}
        </div>

        <div className="shrink-0 p-6 pt-4 flex gap-2">
          <button
            type="button"
            onClick={onClose}
            className="flex-1 rounded-xl btn-primary py-2 text-sm font-medium transition"
          >
            {t('完成', 'Done')}
          </button>
        </div>
      </div>
    </div>,
    layer,
  )
}
