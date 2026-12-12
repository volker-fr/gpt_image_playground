import type { AppSettings } from '../../types'
import { setLanguage, t, useLanguage } from '../../lib/i18n'
import Select from '../Select'
import FontSettingField from './FontSettingField'
import { SETTING_SELECT_SM_CLASS, SettingRow } from './settingFields'

interface AppearanceSettingsTabProps {
  draft: AppSettings
  commitSettings: (nextDraft: AppSettings) => void
}

export default function AppearanceSettingsTab({ draft, commitSettings }: AppearanceSettingsTabProps) {
  const language = useLanguage()
  const languageLabel = t('语言', 'Language')

  return (
    <div className="space-y-8">
      <SettingRow
        label={languageLabel}
        control={(
          <div className="w-36 shrink-0">
            <select
              aria-label={languageLabel}
              value={language}
              onChange={(event) => setLanguage(event.currentTarget.value === 'en' ? 'en' : 'zh-CN')}
              className={SETTING_SELECT_SM_CLASS}
            >
              <option value="zh-CN" lang="zh-CN">简体中文</option>
              <option value="en" lang="en">English</option>
            </select>
          </div>
        )}
      />
      <section className="space-y-4">
        <h4 className="text-sm font-bold text-fg">{t('颜色', 'Color')}</h4>
        <SettingRow
          label={t('颜色模式', 'Color mode')}
          control={(
            <div className="w-28 shrink-0">
              <Select
                value={draft.colorMode}
                onChange={(val) => commitSettings({ ...draft, colorMode: val as AppSettings['colorMode'] })}
                options={[
                  { label: t('跟随系统', 'Follow system'), value: 'system' },
                  { label: t('浅色', 'Light'), value: 'light' },
                  { label: t('深色', 'Dark'), value: 'dark' },
                ]}
                className={SETTING_SELECT_SM_CLASS}
              />
            </div>
          )}
          description={t('选择“跟随系统”时，随系统的浅色或深色设置自动切换。', 'Follow system switches automatically with your device’s light or dark mode.')}
        />
      </section>
      <section className="space-y-4">
        <h4 className="text-sm font-bold text-fg">{t('字体', 'Fonts')}</h4>
        <FontSettingField
          slot="ui"
          label={t('界面字体', 'Interface font')}
          description={t('内置字体为 HarmonyOS Sans SC；选择“系统字体”时使用系统默认的字体。', 'The built-in font is HarmonyOS Sans SC. System font uses your device’s default.')}
          mode={draft.uiFont}
          name={draft.uiFontName}
          onChange={(mode, name) => commitSettings({ ...draft, uiFont: mode, uiFontName: name })}
        />
        <FontSettingField
          slot="mono"
          label={t('代码字体', 'Code font')}
          description={t('内置字体为 Maple Mono NF CN，用于代码块。', 'Code blocks use Maple Mono NF CN by default.')}
          mode={draft.monoFont}
          name={draft.monoFontName}
          onChange={(mode, name) => commitSettings({ ...draft, monoFont: mode, monoFontName: name })}
        />
      </section>
    </div>
  )
}
