import type { AppSettings, LanguageMode } from '../../types'
import { t, useLanguage } from '../../lib/i18n'
import Select from '../Select'
import { Switch } from '../Switch'
import FontSettingField from './FontSettingField'
import { SETTING_SELECT_SM_CLASS, SETTING_SELECT_WRAPPER_CLASS, SettingRow } from './settingFields'

interface AppearanceSettingsTabProps {
  draft: AppSettings
  commitSettings: (nextDraft: AppSettings) => void
}

export default function AppearanceSettingsTab({ draft, commitSettings }: AppearanceSettingsTabProps) {
  useLanguage()

  return (
    <div className="space-y-8">
      <section className="space-y-4">
        <h4 className="text-sm font-bold text-fg">{t('appearanceSettingsTab.language')}</h4>
        <SettingRow
          label={t('appearanceSettingsTab.interfaceLanguage')}
          control={(
            <div className={SETTING_SELECT_WRAPPER_CLASS}>
              <Select
                fitOptions
                value={draft.language}
                onChange={(val) => commitSettings({ ...draft, language: val as LanguageMode })}
                options={[
                  { label: t('common.followSystem'), value: 'auto' },
                  { label: '简体中文', value: 'zh-CN' },
                  { label: 'English', value: 'en' },
                ]}
                className={SETTING_SELECT_SM_CLASS}
              />
            </div>
          )}
          description={t('appearanceSettingsTab.followSystemMatchesBrowserLanguage')}
        />
      </section>
      <section className="space-y-4">
        <h4 className="text-sm font-bold text-fg">{t('appearanceSettingsTab.color')}</h4>
        <SettingRow
          label={t('appearanceSettingsTab.colorMode')}
          control={(
            <div className={SETTING_SELECT_WRAPPER_CLASS}>
              <Select
                fitOptions
                value={draft.colorMode}
                onChange={(val) => commitSettings({ ...draft, colorMode: val as AppSettings['colorMode'] })}
                options={[
                  { label: t('common.followSystem'), value: 'system' },
                  { label: t('appearanceSettingsTab.light'), value: 'light' },
                  { label: t('appearanceSettingsTab.dark'), value: 'dark' },
                ]}
                className={SETTING_SELECT_SM_CLASS}
              />
            </div>
          )}
          description={t('appearanceSettingsTab.followSystemSwitchesAutomaticallyWithYourDevice')}
        />
      </section>
      <section className="space-y-4">
        <h4 className="text-sm font-bold text-fg">{t('appearanceSettingsTab.fonts')}</h4>
        <FontSettingField
          slot="ui"
          label={t('appearanceSettingsTab.interfaceFont')}
          description={t('appearanceSettingsTab.theBuiltInFontIsHarmonyosSans')}
          mode={draft.uiFont}
          name={draft.uiFontName}
          onChange={(mode, name) => commitSettings({ ...draft, uiFont: mode, uiFontName: name })}
        />
        <FontSettingField
          slot="mono"
          label={t('appearanceSettingsTab.codeFont')}
          description={t('appearanceSettingsTab.codeBlocksUseMapleMonoNfCn')}
          mode={draft.monoFont}
          name={draft.monoFontName}
          onChange={(mode, name) => commitSettings({ ...draft, monoFont: mode, monoFontName: name })}
        />
      </section>
      <section className="space-y-4">
        <SettingRow
          label={t('appearanceSettingsTab.imagePreviewDetails')}
          control={(
            <div className={SETTING_SELECT_WRAPPER_CLASS}>
              <Select
                fitOptions
                value={draft.imagePreviewDetails}
                onChange={(val) => commitSettings({ ...draft, imagePreviewDetails: val as AppSettings['imagePreviewDetails'] })}
                options={[
                  { label: t('common.off'), value: 'off' },
                  { label: t('lightbox.prompt'), value: 'prompt' },
                  { label: t('appearanceSettingsTab.allInputs'), value: 'all' },
                ]}
                className={SETTING_SELECT_SM_CLASS}
              />
            </div>
          )}
        />
      </section>
      <section className="space-y-4">
        <h4 className="text-sm font-bold text-fg">{t('appearanceSettingsTab.galleryThumbnailBadges')}</h4>
        {([
          ['showImagePreviewAspectRatio', t('common.aspectRatio')],
          ['showImagePreviewResolution', t('common.resolution')],
          ['showImagePreviewDuration', t('taskCard.generationTime')],
        ] as const).map(([key, label]) => (
          <SettingRow
            key={key}
            label={label}
            control={(
              <Switch
                checked={draft[key]}
                onChange={(checked) => commitSettings({ ...draft, [key]: checked })}
                label={label}
              />
            )}
          />
        ))}
      </section>
    </div>
  )
}
