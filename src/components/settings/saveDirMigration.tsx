import type { ReactNode } from 'react'
import { trackDataTransfer } from '../../lib/dataOperations'
import { formatBytes } from '../../lib/formatBytes'
import { copyTextToClipboard, getClipboardFailureMessage } from '../../lib/clipboard'
import { changeDefaultSaveDir, migrateDefaultSaveDir, type MoveIssue, type MoveReport } from '../../lib/saveFile'
import { useStore } from '../../store'
import { CopyIcon } from '../icons'
import { TooltipButton } from '../TooltipButton'
import { t } from '../../lib/i18n'

// 与首次保存询问弹窗中的地址框一致；更改数据目录的确认框也使用
export function PathBox({ rows }: { rows: Array<[string, string]> }) {
  return (
    <div data-selectable-text className="space-y-1.5 rounded-xl bg-fill-subtle px-3 py-2.5 text-xs leading-relaxed">
      {rows.map(([label, path]) => (
        <div key={label} className="flex gap-3">
          <span className="shrink-0 text-fg-faint">{label}</span>
          <span className="min-w-0 break-all text-fg-secondary">{path}</span>
        </div>
      ))}
    </div>
  )
}

// 条目多时限高滚动；右上角按钮复制全部路径，每行一条
function IssueList({ title, items }: { title: string, items: MoveIssue[] }) {
  const copy = async () => {
    try {
      await copyTextToClipboard(items.map((item) => item.path).join('\n'))
      useStore.getState().showToast(t('已复制全部路径', 'All paths copied'), 'success')
    } catch (err) {
      useStore.getState().showToast(getClipboardFailureMessage(t('复制失败', 'Could not copy'), err), 'error')
    }
  }
  return (
    <div className="space-y-1.5">
      <div className="text-xs font-medium text-fg-secondary">{title}</div>
      <div className="relative overflow-hidden rounded-xl bg-fill-subtle">
        <ul data-selectable-text className="custom-scrollbar ios-rounded-scroll-fix max-h-48 rounded-xl space-y-2 overflow-y-auto overscroll-contain py-2.5 pl-3 pr-10 text-xs leading-relaxed">
          {items.map((item, idx) => (
            <li key={idx}>
              <div className="break-all text-fg-secondary">{item.path}</div>
              <div className="break-all text-fg-faint">{item.error}</div>
            </li>
          ))}
        </ul>
        <TooltipButton
          tooltip={t('复制全部路径', 'Copy all paths')}
          onClick={copy}
          wrapperClassName="absolute right-1.5 top-1.5 inline-flex"
          className="rounded-lg p-1.5 text-fg-faint transition hover:bg-fill-hover hover:text-fg-secondary"
        >
          <CopyIcon className="h-3.5 w-3.5" />
        </TooltipButton>
      </div>
    </div>
  )
}

function showResult(report: MoveReport) {
  const store = useStore.getState()
  if (!report.failed.length && !report.notRemoved.length) {
    const renamed = report.renamed
      ? t(`，其中 ${report.renamed} 项因重名改了名`, ` (${report.renamed} renamed to avoid duplicates)`)
      : ''
    store.showToast(t(`已移动 ${report.moved} 项${renamed}`, `Moved ${report.moved} items${renamed}`), 'success')
    return
  }
  const content: ReactNode = (
    <div className="space-y-3">
      {report.failed.length > 0 && <IssueList title={t(`未移动（${report.failed.length} 项）`, `Not moved (${report.failed.length} items)`)} items={report.failed} />}
      {report.notRemoved.length > 0 && <IssueList title={t(`已复制，原文件未删除（${report.notRemoved.length} 项）`, `Copied, originals retained (${report.notRemoved.length} items)`)} items={report.notRemoved} />}
    </div>
  )
  store.setConfirmDialog({
    title: t('部分文件未移动', 'Some files could not be moved'),
    message: t(`已移动 ${report.moved} 项。下面这些文件可能被其他程序占用，关闭后可手动处理。`, `Moved ${report.moved} items. The files below may be open in another app. Close them to move them manually.`),
    content,
    confirmText: t('我知道了', 'OK'),
    showCancel: false,
    tone: 'warning',
  })
}

/** 仅客户端：弹出目录选择框更改默认保存地址；原地址中有文件时询问是否迁移。返回新地址，取消时返回 null */
export async function changeSaveDirWithMigration() {
  const change = await changeDefaultSaveDir()
  if (!change?.previous) return change?.path ?? null
  const prev = change.previous
  const store = useStore.getState()
  if (prev.blocked) {
    store.setConfirmDialog({
      title: t('原文件未移动', 'Original files left in place'),
      message: t(`默认保存地址已更改，原地址中的文件保持不动。\n${prev.blocked}`, `The default save location changed. Files remain at the old location.
${prev.blocked}`),
      content: <PathBox rows={[[t('原地址', 'Old location'), prev.path], [t('新地址', 'New location'), change.path]]} />,
      confirmText: t('我知道了', 'OK'),
      showCancel: false,
    })
    return change.path
  }
  store.setConfirmDialog({
    title: t('迁移原有文件', 'Move existing files'),
    message: t(`原地址中还有 **${prev.files}** 个文件（${formatBytes(prev.bytes)}），要一起移到新地址吗？`, `Move the **${prev.files}** files (${formatBytes(prev.bytes)}) from the old location to the new location?`),
    content: (
      <div className="space-y-3">
        <PathBox rows={[[t('原地址', 'Old location'), prev.path], [t('新地址', 'New location'), change.path]]} />
        <p className="text-xs leading-relaxed text-fg-muted">
          <span className="font-medium text-tone-amber">{t('文件夹里的所有内容都会移走', 'Everything in the folder will move')}</span>
          {t('，包括与本应用无关的文件。重名的自动加序号，', ', including files unrelated to this app. Duplicate names get a number. ')}{prev.keepSource ? t('原文件夹会保留。', 'The old folder will remain.') : t('原文件夹移空后删除。', 'The old folder will be removed once empty.')}
        </p>
      </div>
    ),
    confirmText: t('迁移', 'Move files'),
    cancelText: t('不迁移', 'Leave files in place'),
    busyText: t('迁移中…', 'Moving…'),
    awaitAction: true,
    action: async () => {
      try {
        const report = await trackDataTransfer(() => migrateDefaultSaveDir())
        showResult(report)
        // 已换成结果对话框时不再关闭
        return !report.failed.length && !report.notRemoved.length
      } catch (err) {
        console.error('迁移原有文件失败：', err)
        useStore.getState().showToast(typeof err === 'string' ? err : t('迁移原有文件失败', 'Could not move the existing files'), 'error')
        return true
      }
    },
  })
  return change.path
}
