import { useEffect, useState } from 'react'
import type { AppSettings } from '../../types'
import { markSaveLocationAsked } from '../../hooks/useSaveLocationPrompt'
import { requestBrowserNotificationPermission, type BrowserNotificationPermissionResult } from '../../lib/browserNotification'
import { DEFAULT_PRIVACY_MODE_SHORTCUT } from '../../lib/keyboardShortcut'
import { isTauri } from '../../lib/platform'
import { getDefaultSaveDir, openDefaultSaveDir } from '../../lib/saveFile'
import { openTauriLogDir } from '../../lib/tauriLog'
import { useStore } from '../../store'
import Select from '../Select'
import { Switch } from '../Switch'
import ProxySettingsSection from './ProxySettingsSection'
import { SETTING_ACTION_BUTTON_CLASS, SETTING_SELECT_SM_CLASS, SettingRow } from './settingFields'
import ShortcutRecorder from './ShortcutRecorder'
import { ZIP_DOWNLOAD_ROUTE_OPTIONS } from './ZipDownloadRouteModal'
import { changeSaveDirWithMigration } from './saveDirMigration'
import { t } from '../../lib/i18n'

interface GeneralSettingsTabProps {
  draft: AppSettings
  commitSettings: (nextDraft: AppSettings) => void
  onOpenZipDownloadRouteManager: () => void
}

export default function GeneralSettingsTab({
  draft,
  commitSettings,
  onOpenZipDownloadRouteManager,
}: GeneralSettingsTabProps) {
  const showToast = useStore((s) => s.showToast)
  const [defaultSaveDir, setDefaultSaveDir] = useState('')

  const enabledZipDownloadRouteCount = ZIP_DOWNLOAD_ROUTE_OPTIONS
    .filter((option) => draft.zipDownloadRoutes.includes(option.route))
    .length

  const zipDownloadRouteSummary = enabledZipDownloadRouteCount
    ? t(`已开启 ${enabledZipDownloadRouteCount} 项使用压缩包进行批量下载的途径`, `ZIP downloads enabled in ${enabledZipDownloadRouteCount} places`)
    : t('未开启任何使用压缩包进行批量下载的途径', 'ZIP downloads are disabled everywhere')

  const showNotificationPermissionMessage = (result: Exclude<BrowserNotificationPermissionResult, { ok: true }>) => {
    if (result.reason === 'unsupported') {
      showToast(isTauri ? t('当前环境不支持系统通知', 'System notifications are unavailable here') : t('当前浏览器不支持系统通知', 'This browser does not support system notifications'), 'error')
    } else if (result.reason === 'insecure') {
      showToast(t('系统通知需要 HTTPS 或 localhost 安全上下文', 'System notifications require HTTPS or localhost'), 'error')
    } else if (result.reason === 'denied') {
      showToast(isTauri ? t('通知权限已被拒绝，请在 Windows 设置的「通知」中允许本应用发送通知', 'Notifications are blocked. Allow this app in Windows notification settings.') : t('通知权限已被浏览器拒绝，请在地址栏左侧的网站设置中手动开启', 'Notifications are blocked. Allow them in this site’s browser settings.'), 'error')
    } else {
      showToast(t('没有开启系统通知', 'System notifications were not enabled'), 'info')
    }
  }

  const toggleTaskCompletionNotification = async () => {
    if (draft.taskCompletionNotification) {
      commitSettings({ ...draft, taskCompletionNotification: false })
      return
    }

    const result = await requestBrowserNotificationPermission()
    if (result.ok) {
      commitSettings({ ...draft, taskCompletionNotification: true })
      showToast(t('任务通知已开启', 'Task notifications enabled'), 'success')
    } else {
      showNotificationPermissionMessage(result)
    }
  }

  useEffect(() => {
    if (!isTauri) return
    getDefaultSaveDir().then(setDefaultSaveDir).catch((err) => {
      console.error('读取默认保存地址失败：', err)
      setDefaultSaveDir(typeof err === 'string' ? err : t('读取失败', 'Could not read the default save location'))
    })
  }, [])

  const handleChangeDefaultSaveDir = async () => {
    try {
      const dir = await changeSaveDirWithMigration()
      if (dir) setDefaultSaveDir(dir)
    } catch (err) {
      console.error('更改默认保存地址失败：', err)
      showToast(typeof err === 'string' ? err : t('更改默认保存地址失败', 'Could not change the default save location'), 'error')
    }
  }

  const handleOpenDefaultSaveDir = async () => {
    try {
      await openDefaultSaveDir()
    } catch (err) {
      console.error('打开默认保存地址失败：', err)
      showToast(typeof err === 'string' ? err : t('打开默认保存地址失败', 'Could not open the default save location'), 'error')
    }
  }

  const handleOpenLogDir = async () => {
    try {
      await openTauriLogDir()
    } catch (err) {
      console.error('打开日志目录失败：', err)
      showToast(typeof err === 'string' ? err : t('打开日志目录失败', 'Could not open the log folder'), 'error')
    }
  }

  const submitKeyLabel = navigator.userAgent.includes('Mac') ? '⌘ + Enter' : 'Ctrl + Enter'

  return (
    <div className="space-y-8">
      <section className="space-y-4">
        <h4 className="text-sm font-bold text-fg">{t('输入', 'Input')}</h4>
        <SettingRow
          className="hidden sm:block"
          label={t('任务提交方式', 'Submit tasks with')}
          control={(
            <div className="w-28 shrink-0">
              <Select
                value={draft.enterSubmit ? 'enter' : 'ctrl-enter'}
                onChange={(val) => commitSettings({ ...draft, enterSubmit: val === 'enter' })}
                options={[
                  { label: submitKeyLabel, value: 'ctrl-enter' },
                  { label: 'Enter', value: 'enter' },
                ]}
                className={SETTING_SELECT_SM_CLASS}
              />
            </div>
          )}
          description={t(`选择 ${submitKeyLabel} 时，Enter 换行；选择 Enter 时，Shift + Enter 换行。`, `With ${submitKeyLabel}, press Enter for a new line. With Enter, press Shift + Enter for a new line.`)}
        />
        <SettingRow
          className="sm:hidden"
          label={t('任务提交方式', 'Submit tasks with')}
          control={(
            <div className="w-28 shrink-0">
              <Select
                value={draft.enterSubmit ? 'enter' : 'button'}
                onChange={(val) => commitSettings({ ...draft, enterSubmit: val === 'enter' })}
                options={[
                  { label: t('发送按钮', 'Send button'), value: 'button' },
                  { label: t('回车/发送按钮', 'Enter or Send button'), value: 'enter' },
                ]}
                className={SETTING_SELECT_SM_CLASS}
              />
            </div>
          )}
          description={t('选择回车/发送按钮时，回车可提交；否则仅使用发送按钮提交。', 'Select Enter or Send button to submit with either. Otherwise use the Send button.')}
        />
        <SettingRow
          label={t('多提示词批量提交', 'Submit multiple prompts in a batch')}
          control={(
            <Switch
              checked={draft.showBatchPrompt}
              onChange={(checked) => commitSettings({ ...draft, showBatchPrompt: checked })}
              label={t('多提示词批量提交', 'Submit multiple prompts in a batch')}
            />
          )}
          description={t('开启后，首页参数栏会显示“批量”选项，可将空两行分隔的多条提示词一次提交，支持排队或并发执行。', 'Show Batch in the home screen settings. Separate prompts with two blank lines and run them in a queue or in parallel.')}
        />
        <SettingRow
          label={t('提交任务后清空输入框', 'Clear input after submitting')}
          control={(
            <Switch
              checked={draft.clearInputAfterSubmit}
              onChange={(checked) => commitSettings({ ...draft, clearInputAfterSubmit: checked })}
              label={t('提交任务后清空输入框', 'Clear input after submitting')}
            />
          )}
          description={t('开启后，提交成功创建任务时会清空提示词和参考图。', 'Clear the prompt and reference images once a task is created.')}
        />
        <SettingRow
          label={t('重启后加载上次的输入框', 'Restore input on restart')}
          control={(
            <Switch
              checked={draft.persistInputOnRestart}
              onChange={(checked) => commitSettings({ ...draft, persistInputOnRestart: checked })}
              label={t('重启后加载上次的输入框', 'Restore input on restart')}
            />
          )}
          description={t('关闭后，不再持久化提示词和参考图，下次启动会使用空输入框。', 'When off, prompts and reference images are cleared on restart.')}
        />
        <SettingRow
          label={t('参考图编辑方式', 'Reference image editor')}
          control={(
            <div className="w-28 shrink-0">
              <Select
                value={draft.referenceImageEditAction}
                onChange={(val) => commitSettings({ ...draft, referenceImageEditAction: val as AppSettings['referenceImageEditAction'] })}
                options={[
                  { label: t('每次询问', 'Ask each time'), value: 'ask' },
                  { label: t('画板', 'Sketch board'), value: 'sketch' },
                  { label: t('遮罩', 'Mask'), value: 'mask' },
                ]}
                className={SETTING_SELECT_SM_CLASS}
              />
            </div>
          )}
          description={t('控制在参考图预览中点击“编辑图片”时，是每次询问，还是直接用画板标注或添加遮罩。', 'Choose what opens when you select Edit image in a reference image preview.')}
        />
      </section>
      <section className="space-y-4">
        <h4 className="text-sm font-bold text-fg">{t('任务与下载', 'Tasks and downloads')}</h4>
        <SettingRow
          label={t('复用配置时临时复用该任务的 API 配置', 'Temporarily reuse the task’s API configuration')}
          control={(
            <Switch
              checked={draft.reuseTaskApiProfileTemporarily}
              onChange={(checked) => commitSettings({ ...draft, reuseTaskApiProfileTemporarily: checked })}
              label={t('复用配置时临时复用该任务的 API 配置', 'Temporarily reuse the task’s API configuration')}
            />
          )}
          description={t('开启后，复用历史任务时会临时使用该任务的 API 配置，找不到该配置时提交会提示；关闭后，会继续使用当前的 API 配置。', 'When on, reusing a past task also reuses its API configuration and warns if it’s unavailable. When off, reuse keeps the current configuration.')}
        />
        <SettingRow
          label={t('收藏夹页的新任务加入当前收藏夹', 'Add new tasks to the current collection')}
          control={(
            <Switch
              checked={draft.saveTasksToActiveFavoriteCollection}
              onChange={(checked) => commitSettings({ ...draft, saveTasksToActiveFavoriteCollection: checked })}
              label={t('收藏夹页的新任务加入当前收藏夹', 'Add new tasks to the current collection')}
            />
          )}
          description={t('开启后，在收藏夹页提交或重试出的新任务会自动加入当前收藏夹，重试出的任务同时沿用原任务的收藏夹；在收藏夹总览或“全部收藏”中提交的任务加入默认收藏夹。', 'Tasks submitted or retried within a collection are added to it. Retries also keep the original task’s collections. The overview and All favorites use the default collection.')}
        />
        <SettingRow
          label={t('成功任务仍然展示重试按钮', 'Show Retry on successful tasks')}
          control={(
            <Switch
              checked={draft.alwaysShowRetryButton}
              onChange={(checked) => commitSettings({ ...draft, alwaysShowRetryButton: checked })}
              label={t('成功任务仍然展示重试按钮', 'Show Retry on successful tasks')}
            />
          )}
          description={t('开启后，即使任务成功生成，也会在任务卡片上显示重试按钮。', 'Show the Retry button on task cards even after successful generation.')}
        />
        <SettingRow
          label={t('重试方式', 'Retry behavior')}
          control={(
            <div className="w-32 shrink-0">
              <Select
                value={draft.retryMode}
                onChange={(val) => commitSettings({ ...draft, retryMode: val as AppSettings['retryMode'] })}
                options={[
                  { label: t('新建任务', 'Create a new task'), value: 'new' },
                  { label: t('覆盖失败任务', 'Overwrite failed tasks'), value: 'overwriteFailed' },
                  ...(draft.alwaysShowRetryButton ? [{ label: t('覆盖任何任务', 'Overwrite any task'), value: 'overwriteAll' }] : []),
                ]}
                className={SETTING_SELECT_SM_CLASS}
              />
            </div>
          )}
          description={t('覆盖时保留原任务的创建时间和收藏，清空旧的结果和耗时后重新生成；重试 Agent 对话中的图片卡片时，始终新建任务。', 'Overwriting keeps the original creation time and favorites, clears old results and timing, and generates again. Retrying an Agent image always creates a new task.')}
        />
        <SettingRow
          label={t('附加图像生成提示词', 'Add image generation instructions')}
          control={(
            <Switch
              checked={draft.imagePromptHints}
              onChange={(checked) => commitSettings({ ...draft, imagePromptHints: checked })}
              label={t('附加图像生成提示词', 'Add image generation instructions')}
            />
          )}
          description={t('为 Gemini 原生图像请求添加“生成图像：”前缀，并在启用 Google Search 或 Image Search 时附加搜索提示词。关闭后仍保留搜索工具。', 'Adds the “生成图像：” prefix to native Gemini image requests and search instructions when Google Search or Image Search is on. Turning this off keeps the search tools available.')}
        />
        <SettingRow
          label={t('允许模型改写优化提示词', 'Allow models to rewrite prompts')}
          control={(
            <Switch
              checked={draft.allowPromptRewrite}
              onChange={(checked) => commitSettings({ ...draft, allowPromptRewrite: checked })}
              label={t('允许模型改写优化提示词', 'Allow models to rewrite prompts')}
            />
          )}
          description={t('开启后，Codex CLI 兼容模式下的 Image API 请求和所有 Responses API 请求都不再附加防改写提示词，允许模型按服务商策略优化提示词。', 'Allow provider prompt optimization by removing anti-rewrite instructions from Images API requests in Codex CLI compatibility mode and all Responses API requests.')}
        />
        <SettingRow
          label={t('使用压缩包进行的批量下载途径', 'ZIP download locations')}
          control={(
            <button type="button" onClick={onOpenZipDownloadRouteManager} className={SETTING_ACTION_BUTTON_CLASS}>
              {t('管理', 'Manage')}
            </button>
          )}
          description={zipDownloadRouteSummary}
        />
        {isTauri && (
          <>
            <SettingRow
              label={t('文件保存位置', 'File save location')}
              control={(
                <div className="w-28 shrink-0">
                  <Select
                    value={draft.saveLocationMode}
                    onChange={(val) => {
                      markSaveLocationAsked()
                      commitSettings({ ...draft, saveLocationMode: val as AppSettings['saveLocationMode'] })
                    }}
                    options={[
                      { label: t('每次询问', 'Ask each time'), value: 'ask' },
                      { label: t('默认地址', 'Default location'), value: 'default' },
                    ]}
                    className={SETTING_SELECT_SM_CLASS}
                  />
                </div>
              )}
              description={t('下载图片、压缩包和导出备份时，每次选择保存位置，或直接保存到默认保存地址；直接保存时遇到同名文件会自动加序号，不会覆盖。', 'Choose a location for each image, ZIP, or backup, or save to the default location. Existing files are kept. Duplicate names get a number.')}
            />
            <SettingRow
              label={t('默认保存地址', 'Default save location')}
              control={(
                <div className="flex shrink-0 gap-2">
                  <button type="button" onClick={handleChangeDefaultSaveDir} className={SETTING_ACTION_BUTTON_CLASS}>
                    {t('更改', 'Change')}
                  </button>
                  <button type="button" onClick={handleOpenDefaultSaveDir} className={SETTING_ACTION_BUTTON_CLASS}>
                    {t('打开', 'Open')}
                  </button>
                </div>
              )}
              description={<span className="break-all">{defaultSaveDir || t('读取中…', 'Loading…')}</span>}
            />
          </>
        )}
      </section>
      <section className="space-y-4">
        <h4 className="text-sm font-bold text-fg">{t('通知', 'Notifications')}</h4>
        <SettingRow
          label={t('任务完成或失败时发送系统通知', 'Notify when tasks succeed or fail')}
          control={(
            <Switch
              checked={draft.taskCompletionNotification}
              onChange={() => { void toggleTaskCompletionNotification() }}
              label={t('任务完成或失败时发送系统通知', 'Notify when tasks succeed or fail')}
            />
          )}
          description={isTauri
            ? t('开启后，画廊模式图像生成和 Agent 模式回复结束时（无论成功或失败）都会发送系统通知。如果没有收到通知，请检查 Windows 设置中本应用的通知开关。', 'Send system notifications when Gallery generation or an Agent reply finishes. If they don’t appear, check this app’s Windows notification settings.')
            : t('开启后，画廊模式图像生成和 Agent 模式回复结束时（无论成功或失败）都会发送浏览器系统通知。浏览器可能会请求通知权限或默认拒绝，请查看相关提示。', 'Send browser notifications when Gallery generation or an Agent reply finishes. Your browser may ask for permission or block them.')}
        />
      </section>
      <section className="space-y-4">
        <h4 className="text-sm font-bold text-fg">{t('隐私', 'Privacy')}</h4>
        <SettingRow
          label={t('隐私模式快捷键', 'Privacy mode shortcut')}
          control={(
            <ShortcutRecorder
              value={draft.privacyModeShortcut}
              defaultValue={DEFAULT_PRIVACY_MODE_SHORTCUT}
              onChange={(value) => commitSettings({ ...draft, privacyModeShortcut: value })}
            />
          )}
          description={t('按下后关闭所有弹窗，隐藏历史记录、收藏夹和输入框内容，之前任务的通知不再提示；再按一次恢复。点击按钮后按下新组合即可修改。', 'Close dialogs, hide history, favorites, and input, and suppress notifications from earlier tasks. Press again to restore. Select the button to record a new shortcut.')}
        />
      </section>
      <section className="space-y-4">
        <h4 className="text-sm font-bold text-fg">{t('Agent 对话', 'Agent chat')}</h4>
        <SettingRow
          label={t('发送消息后自动滚动到底部', 'Scroll to bottom after sending a message')}
          control={(
            <Switch
              checked={draft.agentScrollToBottomAfterSubmit}
              onChange={(checked) => commitSettings({ ...draft, agentScrollToBottomAfterSubmit: checked })}
              label={t('发送消息后自动滚动到底部', 'Scroll to bottom after sending a message')}
            />
          )}
          description={t('开启后，在 Agent 模式发送消息成功后会自动滚动到对话底部。', 'Scroll to the bottom after sending a message in Agent mode.')}
        />
        <SettingRow
          label={t('公式输出提示', 'Math formatting instructions')}
          control={(
            <Switch
              checked={draft.agentMathFormattingPrompt}
              onChange={(checked) => commitSettings({ ...draft, agentMathFormattingPrompt: checked })}
              label={t('公式输出提示', 'Math formatting instructions')}
            />
          )}
          description={(
            <>
              {t('开启后，Agent 会被要求使用 ', 'Ask the Agent to format math using ')}<code className="inline-code text-[0.9em]">$...$</code> {t(' 和 ', ' and ')}<code className="inline-code text-[0.9em]">$$...$$</code> {t(' 输出数学公式，确保渲染效果正常。', ' so formulas render correctly.')}
            </>
          )}
        />
      </section>
      {isTauri && <ProxySettingsSection />}
      <section className="space-y-4">
        <h4 className="text-sm font-bold text-fg">{t('更新', 'Updates')}</h4>
        <SettingRow
          label={t('自动检查更新', 'Check for updates automatically')}
          control={(
            <Switch
              checked={draft.autoCheckUpdate}
              onChange={(checked) => commitSettings({ ...draft, autoCheckUpdate: checked })}
              label={t('自动检查更新', 'Check for updates automatically')}
            />
          )}
          description={t('开启后，启动时会从 GitHub 获取版本信息，有新版本时在左上角显示 NEW 提示。关闭后可在“关于”中手动检查更新。', 'Check GitHub on startup and show NEW in the top-left corner when an update is available. You can also check manually in About.')}
        />
      </section>
      {isTauri && (
        <section className="space-y-4">
          <h4 className="text-sm font-bold text-fg">{t('诊断', 'Diagnostics')}</h4>
          <SettingRow
            label={t('写入日志文件', 'Write log files')}
            control={(
              <Switch
                checked={draft.writeLogFile}
                onChange={(checked) => commitSettings({ ...draft, writeLogFile: checked })}
                label={t('写入日志文件', 'Write log files')}
              />
            )}
            description={t('记录警告和错误，便于排查问题。', 'Record warnings and errors to help diagnose issues.')}
          />
          <SettingRow
            label={t('日志目录', 'Log folder')}
            control={(
              <button type="button" onClick={handleOpenLogDir} className={SETTING_ACTION_BUTTON_CLASS}>
                {t('打开', 'Open')}
              </button>
            )}
            description={t('日志保存在数据目录的 logs 文件夹中，反馈问题时可以附上。', 'Logs are in the logs subfolder of the data folder. You can attach them to issue reports.')}
          />
        </section>
      )}
    </div>
  )
}
