import { useState, useEffect } from 'react'
import { createPortal } from 'react-dom'
import { t } from '../lib/i18n'
import type { AppMode } from '../types'
import { useDialogLayer } from '../hooks/useDialogLayer'
import { isTauri } from '../lib/platform'
import { CheckIcon, CloseIcon, GithubIcon, HelpCircleIcon, LinkIcon } from './icons'

interface HelpModalProps {
  appMode: AppMode
  isFavoriteCollectionOverview?: boolean
  onClose: () => void
}

function useIsMobile() {
  const [isMobile, setIsMobile] = useState(window.innerWidth < 640)
  useEffect(() => {
    const onResize = () => setIsMobile(window.innerWidth < 640)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])
  return isMobile
}

export default function HelpModal({ appMode, isFavoriteCollectionOverview = false, onClose }: HelpModalProps) {
  const isMobile = useIsMobile()
  const isAgentMode = appMode === 'agent'
  const hasDialogRoot = typeof document !== 'undefined' && Boolean(document.getElementById('app-dialogs'))
  const layer = useDialogLayer(onClose, 'app-dialogs', hasDialogRoot)

  const content = (
    <div
      data-no-drag-select
      className="modal-shell z-[100]"
      onClick={onClose}
    >
      <div className="modal-backdrop" />
      <div
        className="relative z-10 w-full max-w-md modal-panel p-5 animate-modal-in flex flex-col max-h-[85vh] custom-scrollbar"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-5 flex items-center justify-between gap-4">
          <h3 className="text-base font-bold text-fg flex items-center gap-2">
            <HelpCircleIcon className="w-5 h-5 text-blue-500" />
            {t('操作指南', 'User guide')}
          </h3>
          <div className="flex items-center gap-3">
            <button
              onClick={onClose}
              className="modal-close"
              aria-label={t('关闭', 'Close')}
            >
              <CloseIcon className="h-5 w-5" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto overscroll-contain mb-6 text-sm leading-relaxed text-fg-secondary space-y-6 custom-scrollbar pr-2 [scrollbar-gutter:stable]">
          {isAgentMode ? (
            <>
              <section>
                <div className="space-y-4">
                  <ul className="list-disc pl-4 space-y-2">
                    <li>{t('原生模式使用 Responses API 配置；其他图像接口可在', 'Native mode uses the Responses API. To use another image API, go to ')}<strong className="font-semibold">{t('「设置 → Agent 配置」', 'Settings → Agent')}</strong>{t('中将“使用独立的 API 配置”切换为', ' and switch the independent API configuration to ')}<strong className="font-semibold">{t('「混合」', 'Hybrid')}</strong>{t('模式，由文本模型驱动任意图像模型。', ' mode. A text model can then drive any image model.')}</li>
                    <li>{t('如需 Agent 搜索互联网或读取网页内容，可在', 'To let Agent search the web and read pages, go to ')}<strong className="font-semibold">{t('「设置 → Agent 配置」', 'Settings → Agent')}</strong>{t('中开启“网络搜索”（需所用模型和接口支持）。', ' and enable Web search. Your model and API must support it.')}</li>
                    <li>{t('输入 ', 'Enter ')}<strong className="text-tone-blue font-medium">@</strong>{t(' 可引用参考图或前面轮次生成的图片；Agent 也会自行参考上下文中的图片。', ' to reference images you added or generated earlier. Agent also uses images from the conversation context.')}</li>
                    <li>{t('重新发送或编辑用户消息后，可在用户卡片上切换分支。重新生成回复后，可在模型卡片上切换同一条消息的不同回复。', 'After resending or editing a message, switch branches on the user card. After regenerating a reply, switch between replies on the model card.')}</li>
                    <li>{t('生成的图片会同步到画廊；删除对话默认不会删除画廊中的任务。', 'Generated images appear in the Gallery. By default, deleting a conversation leaves its Gallery tasks in place.')}</li>
                  </ul>
                </div>
              </section>
            </>
          ) : isFavoriteCollectionOverview ? (
            <>
              <section>
                <h4 className="mb-4 text-sm font-bold text-fg flex items-center gap-1.5">
                  <svg className="w-4 h-4 text-fg-faint" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h7" />
                  </svg>
                  {t('多选收藏夹', 'Select multiple collections')}
                </h4>
                <div className="space-y-4">
                  {isMobile ? (
                    <p>{t('在收藏夹卡片上', 'On a collection card, ')}<strong className="text-tone-blue font-medium">{t('左右滑动', 'swipe left or right')}</strong>{t('即可选中或取消选中该卡片。', ' to select or deselect it.')}</p>
                  ) : (
                    <ul className="list-disc pl-4 space-y-2">
                      <li>{t('使用鼠标在空白处', 'In a blank area, ')}<strong className="text-tone-blue font-medium">{t('拖拽框选', 'drag a selection box')}</strong>{t('收藏夹卡片。', ' around the collection cards.')}</li>
                      <li>{t('按住 ', 'Hold ')}<kbd className="kbd-key">Ctrl</kbd>{t(' 或 ', ' or ')}<kbd className="kbd-key">⌘</kbd>{t(' 并点击卡片，可添加或移除单项。', ' and click a card to toggle selection.')}</li>
                      <li>{t('再次框选已选中的卡片会将其取消选中。', 'Drawing another box around selected cards deselects them.')}</li>
                      <li>{t('点击卡片外任意空白处可取消所有选择。', 'Click the blank area outside the cards to clear the selection.')}</li>
                    </ul>
                  )}
                </div>
              </section>
              <section>
                <h4 className="mb-4 text-sm font-bold text-fg flex items-center gap-1.5">
                  <CheckIcon className="w-4 h-4 text-fg-faint" />
                  {t('批量操作', 'Batch actions')}
                </h4>
                <div className="space-y-4">
                  <p>{t('选中一个或多个收藏夹后，页面底部会出现操作栏，支持', 'Select one or more collections to open the action bar. Actions include ')}<strong className="text-fg-muted font-medium">{t('取消选择', 'Clear selection')}</strong>{t('、', ', ')}<strong className="text-tone-blue font-medium">{t('全选收藏夹', 'Select all collections')}</strong>{t('、', ', ')}<strong className="text-tone-purple font-medium">{t('反选收藏夹', 'Invert collection selection')}</strong>{t('、', ', ')}<strong className="text-tone-green font-medium">{t('下载选中', 'Download selected')}</strong>{t('，和', ', and ')}<strong className="text-tone-red font-medium">{t('删除选中', 'Delete selected')}</strong>{t('。', '.')}</p>
                </div>
              </section>
            </>
          ) : isMobile ? (
            <>
              <section>
                <h4 className="mb-4 text-sm font-bold text-fg flex items-center gap-1.5">
                  <svg className="w-4 h-4 text-fg-faint" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h7" />
                  </svg>
                  {t('多选任务', 'Select multiple tasks')}
                </h4>
                <div className="space-y-4">
                  <p>{t('在历史任务卡片上', 'On a task card, ')}<strong className="text-tone-blue font-medium">{t('左右滑动', 'swipe left or right')}</strong>{t('即可选中或取消选中该卡片。', ' to select or deselect it.')}</p>
                </div>
              </section>
              <section>
                <h4 className="mb-4 text-sm font-bold text-fg flex items-center gap-1.5">
                  <CheckIcon className="w-4 h-4 text-fg-faint" />
                  {t('批量操作', 'Batch actions')}
                </h4>
                <div className="space-y-4">
                  <p>{t('选中一个或多个任务后，页面底部会出现操作栏，支持', 'Select one or more tasks to open the action bar. Actions include ')}<strong className="text-fg-muted font-medium">{t('取消选择', 'Clear selection')}</strong>{t('、', ', ')}<strong className="text-tone-blue font-medium">{t('全选任务', 'Select all tasks')}</strong>{t('、', ', ')}<strong className="text-tone-purple font-medium">{t('反选任务', 'Invert task selection')}</strong>{t('、', ', ')}<strong className="text-tone-yellow font-medium">{t('编辑收藏夹', 'Edit collections')}</strong>{t('、', ', ')}<strong className="text-tone-green font-medium">{t('下载选中', 'Download selected')}</strong>{t('，和', ', and ')}<strong className="text-tone-red font-medium">{t('删除选中', 'Delete selected')}</strong>{t('。', '.')}</p>
                </div>
              </section>
            </>
          ) : (
            <>
              <section>
                <h4 className="mb-4 text-sm font-bold text-fg flex items-center gap-1.5">
                  <svg className="w-4 h-4 text-fg-faint" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h7" />
                  </svg>
                  {t('多选任务', 'Select multiple tasks')}
                </h4>
                <div className="space-y-4">
                  <ul className="list-disc pl-4 space-y-2">
                    <li>{t('使用鼠标在空白处', 'In a blank area, ')}<strong className="text-tone-blue font-medium">{t('拖拽框选', 'drag a selection box')}</strong>{t('。', '.')}</li>
                    <li>{t('按住 ', 'Hold ')}<kbd className="kbd-key">Ctrl</kbd>{t(' 或 ', ' or ')}<kbd className="kbd-key">⌘</kbd>{t(' 并点击卡片，可添加或移除单项。', ' and click a card to toggle selection.')}</li>
                    <li>{t('再次框选已选中的卡片会将其取消选中。', 'Drawing another box around selected cards deselects them.')}</li>
                    <li>{t('点击卡片外任意空白处可取消所有选择。', 'Click the blank area outside the cards to clear the selection.')}</li>
                  </ul>
                </div>
              </section>
              <section>
                <h4 className="mb-4 text-sm font-bold text-fg flex items-center gap-1.5">
                  <CheckIcon className="w-4 h-4 text-fg-faint" />
                  {t('批量操作', 'Batch actions')}
                </h4>
                <div className="space-y-4">
                  <p>{t('选中一个或多个任务后，页面底部会出现操作栏，支持', 'Select one or more tasks to open the action bar. Actions include ')}<strong className="text-fg-muted font-medium">{t('取消选择', 'Clear selection')}</strong>{t('、', ', ')}<strong className="text-tone-blue font-medium">{t('全选任务', 'Select all tasks')}</strong>{t('、', ', ')}<strong className="text-tone-purple font-medium">{t('反选任务', 'Invert task selection')}</strong>{t('、', ', ')}<strong className="text-tone-yellow font-medium">{t('编辑收藏夹', 'Edit collections')}</strong>{t('、', ', ')}<strong className="text-tone-green font-medium">{t('下载选中', 'Download selected')}</strong>{t('，和', ', and ')}<strong className="text-tone-red font-medium">{t('删除选中', 'Delete selected')}</strong>{t('。', '.')}</p>
                </div>
              </section>
            </>
          )}
          {isTauri && (
            <section>
              <h4 className="mb-4 text-sm font-bold text-fg flex items-center gap-1.5">
                <LinkIcon className="w-4 h-4 text-fg-faint" />
                {t('导入配置链接', 'Import configuration links')}
              </h4>
              <ul className="list-disc pl-4 space-y-2">
                <li>{t('在浏览器或其他地方', 'From the browser or another app, ')}<strong className="text-tone-blue font-medium">{t('复制导入链接', 'copy the import link')}</strong>{t('后切回客户端，客户端会提示导入，确认后才会导入。', ' and return to the client. Confirm the import when prompted.')}</li>
                <li>{t('点击 ', 'Click a link that starts with ')}<code className="inline-code text-[0.85em]">gpt-image-playground://</code>{t(' 开头的链接可以直接唤起客户端并提示导入。', ' to open the client and confirm the import.')}</li>
              </ul>
            </section>
          )}
        </div>

        <div className="pt-4 border-t border-line flex justify-center">
          <a
            href="https://github.com/CookSleep/gpt_image_playground"
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center gap-2 text-sm font-medium text-fg-muted hover:text-fg transition-colors group"
          >
            <GithubIcon className="w-5 h-5 group-hover:scale-110 transition-transform" />
            @CookSleep
          </a>
        </div>
      </div>
    </div>
  )

  return hasDialogRoot ? createPortal(content, layer) : content
}
