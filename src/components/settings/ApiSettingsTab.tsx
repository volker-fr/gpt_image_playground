import type { ApiProfile, AppSettings, CustomProviderDefinition, ReasoningEffort } from '../../types'
import { REASONING_EFFORT_VALUES } from '../../types'
import { DEFAULT_SVG_MODEL, getImageModelFamily, isGeminiTextModel, isGptImage26PlusModel, partitionSupportedModels, usesNativeGeminiTextApi } from '../../domain/image'
import { normalizeStreamPartialImages } from '../../lib/defaultApiUrl'
import { getProfileModelListCheckRole } from '../../lib/modelSupportHelpers'
import { isTauri } from '../../lib/platform'
import { getPresetProfileDescription, isPresetConfigOnlyEnabled, isPresetProviderDeletionPrevented, isPresetProviderLocked } from '../../lib/presetConfig'
import { getApiProfileDisplayName } from '../../lib/profileDisplay'
import { getApiProviderDisplayLabel } from '../../lib/providerDisplay'
import { applyCustomProviderDeletion } from '../../lib/settingsActions'
import { DEFAULT_IMAGES_MODEL, DEFAULT_RESPONSES_MODEL, getCustomProviderDefinition, resolveApiProfileModel, shouldReturnBase64, splitModelList, switchApiProfileProvider } from '../../providers/profileConfig'
import { builtinAdapters } from '../../providers/registry'
import type { ProviderAdapter } from '../../providers/types'
import { useStore } from '../../store'
import { DEFAULT_SETTINGS, normalizeSettings } from '../../store/settingsSchema'
import { BoundedNumberInput } from '../BoundedNumberInput'
import { InfoCircleIcon } from '../icons'
import MarkdownRenderer from '../MarkdownRenderer'
import { PasswordInput } from '../PasswordInput'
import Select from '../Select'
import { Switch } from '../Switch'
import ApiProfileList from './ApiProfileList'
import ModelIdInput from './ModelIdInput'
import { SETTING_INPUT_CLASS, SETTING_NUMBER_SM_CLASS, SETTING_SELECT_MD_CLASS, SETTING_SELECT_SM_CLASS, SettingRow } from './settingFields'
import { t, translateMessage } from '../../lib/i18n'

const ADD_CUSTOM_PROVIDER_VALUE = ''

interface ApiSettingsTabProps {
  draft: AppSettings
  activeProfile: ApiProfile
  activeProfileLocked: boolean
  adapter: ProviderAdapter
  proxy: { available: boolean, locked: boolean, checked: boolean }
  updateActiveProfile: (patch: Partial<ApiProfile>, commit?: boolean, profileId?: string) => void
  commitSettings: (next: AppSettings) => void
  onEditProvider: (provider: CustomProviderDefinition | null) => void
  onOpenModelList: () => void
  onCopyImportUrl: (profile: ApiProfile) => void
}

export default function ApiSettingsTab({
  draft, activeProfile, activeProfileLocked, adapter, proxy,
  updateActiveProfile, commitSettings, onEditProvider, onOpenModelList, onCopyImportUrl,
}: ApiSettingsTabProps) {
  const dismissPresetProvider = useStore((s) => s.dismissPresetProvider)
  const setConfirmDialog = useStore((s) => s.setConfirmDialog)
  const showToast = useStore((s) => s.showToast)
  const presetConfigOnly = isPresetConfigOnlyEnabled()
  const activePresetDescription = getPresetProfileDescription(activeProfile.id)
  const { defaults, features, customProvider: activeCustomProvider } = adapter
  const apiProxyEnabled = proxy.available && proxy.checked
  const defaultModel = typeof defaults.defaultModel === 'string' ? defaults.defaultModel : defaults.defaultModel(activeProfile.apiMode)
  const resolvedActiveProfile = resolveApiProfileModel(activeProfile, undefined, activeCustomProvider)
  const activeImageFamily = getImageModelFamily(resolvedActiveProfile)
  const supportsNativeTransparent = features.nativeTransparent(resolvedActiveProfile.model, activeProfile.apiMode)
  const isResponsesProfile = activeProfile.apiMode === 'responses'
  const configuredModels = splitModelList(activeProfile.model)
  const hasGeminiTextModel = (activeProfile.provider === 'google' || activeProfile.provider === 'new-api')
    && configuredModels.some(isGeminiTextModel)
  const showReasoningEffort = isResponsesProfile || hasGeminiTextModel
  const hasGeminiStreamModel = activeProfile.provider === 'google'
    || (activeProfile.provider === 'new-api' && configuredModels.some((model) => getImageModelFamily({ ...activeProfile, model }) === 'gemini' || isGeminiTextModel(model)))
  const hasOpenAiStreamModel = features.streaming && activeProfile.provider !== 'google' && (
    configuredModels.length
      ? configuredModels.some((model) => !getImageModelFamily({ ...activeProfile, model }) && !usesNativeGeminiTextApi({ ...activeProfile, model }))
      : !activeImageFamily
  )
  const showStreamingSwitch = hasGeminiStreamModel || hasOpenAiStreamModel
  const showStreamPartialImages = hasOpenAiStreamModel
  // 只有 GPT Image 2.6 及以上通过外部文本模型编写 SVG，才需要填写编写 SVG 的文本模型
  const showSvgModel = !activeProfile.codexCli && (configuredModels.some(isGptImage26PlusModel)
    || isResponsesProfile && isGptImage26PlusModel(activeProfile.imageGenerationModel || DEFAULT_IMAGES_MODEL))
  const removalLocation = isTauri ? t('本地', 'locally') : t('浏览器中', 'in the browser')
  const modelFieldLabel = isResponsesProfile && activeProfile.provider !== 'new-api' ? t('文本模型 ID', 'Text model ID') : t('模型 ID', 'Model ID')

  const defaultProviderOrder = [...builtinAdapters.keys(), ...draft.customProviders.map((p) => p.id)]
  const providerOrder = draft.providerOrder || defaultProviderOrder

  const unorderedProviderOptions = [
    ...Array.from(builtinAdapters.values(), (item) => ({
      label: item.id === 'openai' ? t(item.label, 'OpenAI-compatible API') : getApiProviderDisplayLabel(draft, item.id),
      value: item.id,
      draggable: true,
    })),
    ...draft.customProviders.map((provider) => {
      const actions = [
        ...(!presetConfigOnly && !isPresetProviderLocked(provider.id) ? [{ label: '编辑', onClick: () => onEditProvider(provider) }] : []),
        ...(!presetConfigOnly && !isPresetProviderDeletionPrevented(provider.id, draft.profiles) ? [{
          label: '删除',
          variant: 'danger' as const,
          onClick: () => confirmDeleteCustomProvider(provider),
        }] : []),
      ]
      return {
        label: provider.name,
        value: provider.id,
        draggable: true,
        actions: actions.length ? actions : undefined,
      }
    }),
  ]

  const providerOptions = [
    ...(!presetConfigOnly && !activeProfileLocked
      ? [{ label: t('创建自定义服务商', 'Create custom provider'), value: ADD_CUSTOM_PROVIDER_VALUE, variant: 'action' as const }]
      : []),
    ...unorderedProviderOptions.sort((a, b) => {
      const aIndex = providerOrder.indexOf(String(a.value))
      const bIndex = providerOrder.indexOf(String(b.value))
      const validA = aIndex !== -1 ? aIndex : defaultProviderOrder.indexOf(String(a.value))
      const validB = bIndex !== -1 ? bIndex : defaultProviderOrder.indexOf(String(b.value))
      return validA - validB
    }),
  ]

  const handleProviderReorder = (sourceValue: string | number, targetValue: string | number, position: 'before' | 'after' | null) => {
    const sourceIndex = providerOrder.indexOf(String(sourceValue))
    const targetIndex = providerOrder.indexOf(String(targetValue))
    if (sourceIndex < 0 || targetIndex < 0) return

    const newOrder = [...providerOrder]
    const [removed] = newOrder.splice(sourceIndex, 1)

    let newTargetIndex = targetIndex
    if (position === 'after') newTargetIndex++
    if (sourceIndex < targetIndex) newTargetIndex--

    newOrder.splice(newTargetIndex, 0, removed)

    const nextDraft = normalizeSettings({ ...draft, providerOrder: newOrder })
    commitSettings(nextDraft)
  }

  const handleProviderTypeChange = (value: string | number) => {
    if (presetConfigOnly || activeProfileLocked) return
    if (value === ADD_CUSTOM_PROVIDER_VALUE) {
      onEditProvider(null)
      return
    }

    const provider = String(value) as ApiProfile['provider']
    const customProvider = getCustomProviderDefinition(draft, provider) ?? undefined
    updateActiveProfile(switchApiProfileProvider(activeProfile, provider, customProvider), true)
  }

  function confirmDeleteCustomProvider(provider: CustomProviderDefinition) {
    if (presetConfigOnly || isPresetProviderDeletionPrevented(provider.id, draft.profiles)) return
    setConfirmDialog({
      title: t('删除服务商', 'Delete provider'),
      message: t(`确定要删除自定义服务商「${provider.name}」吗？正在使用它的配置会切回 OpenAI 兼容接口。`, `Delete the custom provider “${provider.name}”? Configurations using it will switch to the OpenAI-compatible API.`),
      action: () => deleteCustomProvider(provider),
    })
  }

  function deleteCustomProvider(provider: CustomProviderDefinition) {
    if (applyCustomProviderDeletion(draft, provider.id, { dismissPresetProvider, commit: commitSettings })) return
    showToast(t('服务商已删除', 'Provider deleted'), 'success')
  }

  const activeProfileId = activeProfile.id

  function confirmUnsupportedModels(
    fieldLabel: string,
    models: string[],
    role: 'any' | 'image' | 'text',
    onRemove: (supported: string[]) => void,
  ) {
    if (!models.length) return
    const { supported, unsupported } = partitionSupportedModels(activeProfile, models, { role, customProvider: activeCustomProvider })
    if (!unsupported.length) return
    setConfirmDialog({
      title: t(`${fieldLabel} 包含不支持的模型`, `${fieldLabel} contains unsupported models`),
      message: t('以下模型在当前配置下不受支持，使用这些模型时将无法发起生成请求。', 'The following models are unsupported in this configuration and can’t be used to generate images.'),
      content: (
        <ul className="space-y-1.5 text-xs text-fg-secondary">
          {unsupported.map((item) => (
            <li key={item.model} className="rounded-xl bg-fill px-3 py-2 break-all">
              <div className="font-mono font-medium text-fg">{item.model}</div>
              <div className="mt-0.5 text-fg-muted">{translateMessage(item.reason)}</div>
            </li>
          ))}
        </ul>
      ),
      confirmText: t('移除不支持的模型', 'Remove unsupported models'),
      cancelText: t('保留', 'Keep'),
      action: () => onRemove(supported),
    })
  }

  return (
    <div className="space-y-4">
      <div>
        <ApiProfileList
          draft={draft}
          activeProfile={activeProfile}
          commitSettings={commitSettings}
          onCopyImportUrl={onCopyImportUrl}
        />
        {activePresetDescription && (
          <div data-selectable-text className="mt-2.5 flex items-start gap-3 rounded-xl border border-transparent bg-fill px-3.5 py-3 text-sm leading-relaxed text-fg-secondary">
            <InfoCircleIcon className="mt-0.5 h-5 w-5 shrink-0 text-blue-500" aria-hidden="true" />
            <MarkdownRenderer content={activePresetDescription} className="min-w-0 flex-1" />
          </div>
        )}
        {!presetConfigOnly && !activeProfileLocked && (
          <SettingRow
            className="mt-4 block"
            label={t('在输入框模型列表中展示', 'Show in the model picker')}
            control={(
              <Switch
                checked={Boolean(activeProfile.showInModelList)}
                onChange={(checked) => updateActiveProfile({ showInModelList: checked || undefined }, true)}
                label={t('在输入框模型列表中展示', 'Show in the model picker')}
              />
            )}
            description={t('开启后，此配置及其模型会出现在首页输入框的模型列表中，可直接切换模型和配置。', 'Show this configuration and its models in the home screen model picker so you can switch directly.')}
          />
        )}
      </div>

      <div className="block">
        <span className="mb-1.5 block text-sm text-fg-secondary">{t('配置名称', 'Configuration name')}</span>
        <input
          aria-label={t('配置名称', 'Configuration name')}
          value={getApiProfileDisplayName(activeProfile)}
          onChange={(e) => updateActiveProfile({ name: e.target.value })}
          onBlur={() => updateActiveProfile({}, true)}
          type="text"
          disabled={activeProfileLocked}
          className={SETTING_INPUT_CLASS}
        />
      </div>

      <div className="block">
        <span className="mb-1.5 block text-sm text-fg-secondary">{t('服务商类型', 'Provider type')}</span>
        <Select
          value={activeProfile.provider}
          onChange={handleProviderTypeChange}
          onReorder={handleProviderReorder}
          options={providerOptions}
          disabled={presetConfigOnly || activeProfileLocked}
          className={SETTING_SELECT_MD_CLASS}
        />
      </div>

      <div className="block">
        <span className="mb-1.5 block text-sm text-fg-secondary">API URL</span>
        <input
          aria-label="API URL"
          value={activeProfile.baseUrl}
          onChange={(e) => updateActiveProfile({ baseUrl: e.target.value })}
          onBlur={(e) => updateActiveProfile({ baseUrl: e.target.value }, true)}
          type="text"
          disabled={apiProxyEnabled || activeProfileLocked}
          placeholder={activeProfile.provider === 'new-api' ? 'https://newapi.example.com' : defaults.baseUrl}
          className={`${SETTING_INPUT_CLASS} ${apiProxyEnabled ? 'opacity-50 cursor-not-allowed' : ''}`}
        />
        <div data-selectable-text className="mt-1.5 min-h-[22px] flex items-center text-xs leading-relaxed text-fg-muted">
          {apiProxyEnabled ? (
            <span className="text-yellow-600 dark:text-yellow-500">{t('已开启代理，实际请求目标由部署端决定，此处设置被忽略。', 'Proxy is enabled. The deployment controls the request target and ignores this setting.')}</span>
          ) : activeProfile.provider === 'new-api' ? (
            <span>{t('填写 New API 站点地址，末尾的 ', 'Enter the New API site URL. Suffixes such as ')}<code className="bg-fill px-1 py-0.5 rounded">/v1</code>{t('、', ' or ')}<code className="bg-fill px-1 py-0.5 rounded">/v1beta</code> {t(' 等后缀会自动去除。', ' are removed automatically.')}</span>
          ) : activeProfile.provider === 'fal' ? (
            <span>{t('默认使用 ', 'Defaults to ')}<code className="bg-fill px-1 py-0.5 rounded">{defaults.baseUrl}</code>{t('；填写自定义地址时将作为 fal.ai 代理 URL。', '. A custom address is used as the fal.ai proxy URL.')}</span>
          ) : defaults.apiVersion !== 'v1' ? (
            <span>{t('末尾带 ', 'A trailing ')}<code className="bg-fill px-1 py-0.5 rounded">/</code> {t(' 时直接使用该地址拼接接口，不补 ', ' uses this address directly for API paths without adding the ')}<code className="bg-fill px-1 py-0.5 rounded">/{defaults.apiVersion}</code> {t(' 前缀；可通过配置分享链接导入。', ' prefix. You can import this setting from a configuration link.')}</span>
          ) : (
            <span>{t('末尾带 ', 'A trailing ')}<code className="bg-fill px-1 py-0.5 rounded">/</code> {t(' 时直接使用该地址拼接接口，不补 ', ' uses this address directly for API paths without adding the ')}<code className="bg-fill px-1 py-0.5 rounded">/v1</code> {t(' 前缀；支持通过链接参数导入：', ' prefix. Import using this URL parameter: ')}<code className="bg-fill px-1 py-0.5 rounded">?apiUrl=</code>{t('。', '.')}</span>
          )}
        </div>
      </div>

      {proxy.available && (
        <SettingRow
          label={t('API 代理', 'API proxy')}
          control={(
            <Switch
              checked={proxy.checked}
              onChange={(checked) => {
                if (!proxy.locked && !activeProfileLocked) updateActiveProfile({ apiProxy: checked }, true)
              }}
              disabled={proxy.locked || activeProfileLocked}
              label={t('API 代理', 'API proxy')}
            />
          )}
          description={proxy.locked
            ? t('部署端已锁定代理开启，请求经服务器转发到上游 API，上方 URL 设置将失效。', 'This deployment requires the proxy. Requests go through the server to the upstream API, ignoring the URL above.')
            : t('开启后请求经服务器转发到上游 API，可绕过浏览器跨域限制，上方 URL 设置将失效。', 'The server forwards requests to the upstream API to bypass browser CORS restrictions. The URL above is ignored.')}
        />
      )}

      <div className="block">
        <span className="mb-1.5 block text-sm text-fg-secondary">API Key</span>
        <PasswordInput
          value={activeProfile.apiKey}
          onChange={(e) => updateActiveProfile({ apiKey: e.target.value })}
          onBlur={(e) => updateActiveProfile({ apiKey: e.target.value }, true)}
          placeholder={defaults.apiKeyPlaceholder ?? 'sk-...'}
          showLabel={t('显示 API Key', 'Show API key')}
          hideLabel={t('隐藏 API Key', 'Hide API key')}
          className={SETTING_INPUT_CLASS}
        />
        <div data-selectable-text className="mt-1.5 text-xs leading-relaxed text-fg-muted">
          {t('支持通过链接参数导入：', 'Import using this URL parameter: ')}<code className="bg-fill px-1 py-0.5 rounded">?apiKey=</code>
        </div>
      </div>

      {features.apiModes.includes('responses') && (
        <div className="block">
          <span className="mb-1.5 block text-sm text-fg-secondary">{t('API 接口', 'API endpoint')}</span>
          <Select
            value={activeProfile.apiMode ?? DEFAULT_SETTINGS.apiMode}
            onChange={(value) => {
              const apiMode = value as AppSettings['apiMode']
              updateActiveProfile({ apiMode }, true)
            }}
            options={[
              { label: 'Images API (/v1/images)', value: 'images' },
              { label: 'Responses API (/v1/responses)', value: 'responses' },
            ]}
            disabled={activeProfileLocked}
            className={SETTING_SELECT_MD_CLASS}
          />
          <div data-selectable-text className="mt-1.5 text-xs leading-relaxed text-fg-muted">
            {t('Images API 直接请求图像模型；Responses API 由文本模型调用图像生成工具。', 'Images API calls the image model directly. Responses API uses a text model to call the image generation tool. ')}{activeProfile.provider === 'new-api' ? t('此选项用于 GPT Image，Gemini、Grok 和 Seedream 直接调用各自的原生图像接口。', 'This option applies to GPT Image. Gemini, Grok, and Seedream call their native image APIs directly. ') : ''}{t('支持通过链接参数导入：', 'Import using these URL parameters: ')}<code className="rounded bg-fill px-1 py-0.5">?apiMode=images</code> {t(' 或 ', ' or ')}<code className="rounded bg-fill px-1 py-0.5">?apiMode=responses</code>{t('。', '.')}
          </div>
        </div>
      )}

      <div className="block">
        <div className="mb-1.5 flex items-center justify-between gap-3 text-sm text-fg-secondary">
          <span>{modelFieldLabel}</span>
          {features.modelList && (
            <button type="button" disabled={activeProfileLocked} onClick={(event) => {
              event.currentTarget.focus()
              onOpenModelList()
            }}
              className="text-xs text-blue-500 hover:text-blue-600 disabled:opacity-50">{t('获取模型列表', 'Fetch model list')}</button>
          )}
        </div>
        <ModelIdInput
          key={`${activeProfile.id}-model`}
          aria-label={modelFieldLabel}
          value={activeProfile.model}
          onChange={(value) => updateActiveProfile({ model: value })}
          onBlur={(value) => {
            updateActiveProfile({ model: value }, true)
            confirmUnsupportedModels(modelFieldLabel, splitModelList(value), getProfileModelListCheckRole(activeProfile), (supported) => {
              updateActiveProfile({ model: supported.join(', ') }, true, activeProfileId)
            })
          }}
          disabled={activeProfileLocked}
          placeholder={defaultModel}
        />
        <div data-selectable-text className="mt-1.5 text-xs leading-relaxed text-fg-muted">
          {activeProfile.provider === 'fal' ? (
            <MarkdownRenderer
              content={t('支持 [GPT Image](https://fal.ai/explore/search?q=gpt-image)、[Gemini（Nano Banana）](https://fal.ai/explore/search?q=nano-banana)、[Grok](https://fal.ai/explore/search?q=grok-imagine-image) 和 [Seedream 5.5](https://fal.ai/explore/search?q=seedream)，点击模型名称查看相关模型 ID，添加参考图后自动使用编辑接口。', 'Supports [GPT Image](https://fal.ai/explore/search?q=gpt-image), [Gemini (Nano Banana)](https://fal.ai/explore/search?q=nano-banana), [Grok](https://fal.ai/explore/search?q=grok-imagine-image), and [Seedream 5.5](https://fal.ai/explore/search?q=seedream). Click a model for its ID. Adding reference images automatically selects the editing endpoint.')}
            />
          ) : activeProfile.provider === 'google' ? (
            <>{t('支持 Gemini 图像模型（如 ', 'Supports Gemini image models such as ')}<code className="rounded bg-fill px-1 py-0.5">{defaultModel}</code>{t('）和文本模型（可用于混合 Agent）。', ' and text models for Hybrid Agent mode.')}</>
          ) : activeProfile.provider === 'new-api' && isResponsesProfile ? (
            <>{t('填写文本模型（如 ', 'Enter a text model such as ')}<code className="rounded bg-fill px-1 py-0.5">{DEFAULT_RESPONSES_MODEL}</code>{t('），也可同时填入 GPT Image、Gemini、Grok 和 Seedream 5.5 图像模型。', '. You can also add GPT Image, Gemini, Grok, and Seedream 5.5 image models.')}</>
          ) : activeProfile.provider === 'new-api' ? (
            <>{t('支持 GPT Image、Gemini、Grok 和 Seedream 5.5 图像模型，也可填入 Gemini 文本模型用于混合 Agent。', 'Supports GPT Image, Gemini, Grok, and Seedream 5.5 image models, plus Gemini text models for Hybrid Agent mode.')}</>
          ) : !features.openAICompatible ? (
            <>{t('图像模型，例如 ', 'Image model, for example ')}<code className="rounded bg-fill px-1 py-0.5">{defaultModel}</code>{t('。', '.')}</>
          ) : activeCustomProvider ? (
            <>{t('当前使用 ', 'Currently using ')}<code className="rounded bg-fill px-1 py-0.5">{activeCustomProvider.name}</code>{t('。', '.')}</>
          ) : isResponsesProfile ? (
            <>{t('填写用于调用图像工具的文本模型，例如 ', 'Enter a text model to call the image tool, for example ')}<code className="rounded bg-fill px-1 py-0.5">{DEFAULT_RESPONSES_MODEL}</code>{t('。', '.')}</>
          ) : (
            <>{t('支持 GPT Image、Gemini、Grok 和 Seedream 5.5 图像模型。', 'Supports GPT Image, Gemini, Grok, and Seedream 5.5 image models.')}</>
          )}
          {t('多个模型以逗号分隔，可在首页的模型参数中切换。', ' Separate multiple models with commas. Switch between them in the home screen model picker. ')}
          {features.apiModes.includes('responses') && (
            <>{t('支持通过链接参数导入：', 'Import using this URL parameter: ')}<code className="rounded bg-fill px-1 py-0.5">?model=</code>{t('。', '.')}</>
          )}
        </div>
      </div>

      {showReasoningEffort && (
        <SettingRow
          label={t('推理强度', 'Reasoning effort')}
          control={(
            <div className="w-28 shrink-0">
              <Select
                value={activeProfile.reasoningEffort ?? ''}
                onChange={(value) => updateActiveProfile({ reasoningEffort: value ? value as ReasoningEffort : undefined }, true)}
                options={[
                  { label: t('默认', 'Default'), value: '' },
                  ...REASONING_EFFORT_VALUES.map((value) => ({ label: value, value })),
                ]}
                disabled={activeProfileLocked}
                className={SETTING_SELECT_SM_CLASS}
              />
            </div>
          )}
          description={(
            <>
              {t('文本模型的思考深度，档位越高耗时越长，有助于 Agent 模式完成复杂任务。并非所有模型都支持全部档位，Responses API 调用图像生成工具时不支持 ', 'Higher reasoning levels take longer and can help the Agent handle complex tasks. Support varies by model. The Responses API image generation tool does not support ')}<code className="rounded bg-fill px-1 py-0.5">minimal</code>{t('。支持通过链接参数导入：', '. Import using this URL parameter: ')}<code className="rounded bg-fill px-1 py-0.5">?reasoningEffort=</code>{t('。', '.')}
            </>
          )}
        />
      )}

      {isResponsesProfile && (
        <div className="block">
          <span className="mb-1.5 block text-sm text-fg-secondary">{t('图像模型 ID', 'Image model ID')}</span>
          <input
            aria-label={t('图像模型 ID', 'Image model ID')}
            value={activeProfile.imageGenerationModel ?? ''}
            onChange={(e) => updateActiveProfile({ imageGenerationModel: e.target.value })}
            onBlur={(e) => {
              const value = e.target.value
              updateActiveProfile({ imageGenerationModel: value }, true)
              const trimmed = value.trim()
              if (trimmed) {
                confirmUnsupportedModels(t('图像模型 ID', 'Image model ID'), [trimmed], 'image', (supported) => {
                  updateActiveProfile({ imageGenerationModel: supported[0] ?? '' }, true, activeProfileId)
                })
              }
            }}
            type="text"
            disabled={activeProfileLocked}
            placeholder={t('留空使用接口默认值', 'Leave blank to use the API default')}
            className={SETTING_INPUT_CLASS}
          />
          <div data-selectable-text className="mt-1.5 text-xs leading-relaxed text-fg-muted">
            <code className="rounded bg-fill px-1 py-0.5">image_generation</code> {t(' 工具实际出图的 GPT Image 模型，复杂度和输出格式由此模型决定。留空使用接口默认模型，例如 ', ' tool uses this GPT Image model for generation. The model determines complexity and output format. Leave blank to use the API default, such as ')}<code className="rounded bg-fill px-1 py-0.5">{DEFAULT_IMAGES_MODEL}</code>{t('。支持通过链接参数导入：', '. Import using this URL parameter: ')}<code className="rounded bg-fill px-1 py-0.5">?imageGenerationModel=</code>{t('。', '.')}
          </div>
        </div>
      )}

      {showSvgModel && (
        <div className="space-y-3">
          <div className="block">
            <span className="mb-1.5 block text-sm text-fg-secondary">{t('SVG 编写模型 ID', 'SVG authoring model ID')}</span>
            <input
              aria-label={t('SVG 编写模型 ID', 'SVG authoring model ID')}
              value={activeProfile.svgModel ?? ''}
              onChange={(e) => updateActiveProfile({ svgModel: e.target.value })}
              onBlur={(e) => {
                const trimmed = e.target.value.trim()
                updateActiveProfile({ svgModel: trimmed || undefined }, true)
                if (trimmed) {
                  confirmUnsupportedModels(t('SVG 编写模型 ID', 'SVG authoring model ID'), [trimmed], 'text', (supported) => {
                    updateActiveProfile({ svgModel: supported[0] || undefined }, true, activeProfileId)
                  })
                }
              }}
              type="text"
              disabled={activeProfileLocked}
              placeholder={!features.supportsSvgOptions ? t('留空使用接口默认模型', 'Leave blank to use the default API model') : isResponsesProfile ? t('留空使用 Responses 模型', 'Leave blank to use the Responses model') : DEFAULT_SVG_MODEL}
              className={SETTING_INPUT_CLASS}
            />
            <div data-selectable-text className="mt-1.5 text-xs leading-relaxed text-fg-muted">
              {!features.supportsSvgOptions
                ? t('输出 SVG 时，图像模型先生成位图，再由文本模型转换为矢量图。', 'For SVG output, the image model generates a bitmap and the text model converts it to vector artwork.')
                : <>{t('输出 SVG 时，图像模型先生成位图，再由该文本模型编写 SVG，其 token 用量另行计费。', 'For SVG output, the image model generates a bitmap and this text model writes the SVG. Text model tokens are billed separately. ')}{isResponsesProfile
                  ? t('留空时不指定 SVG 编写模型，由接口使用 Responses 模型或默认编写模型。', 'If blank, the API chooses the Responses model or its default authoring model.')
                  : <>{t('留空时使用 ', 'If blank, uses ')}<code className="rounded bg-fill px-1 py-0.5">{DEFAULT_SVG_MODEL}</code>{t('。', '.')}</>}</>}
            </div>
          </div>
          {features.supportsSvgOptions && (
            <SettingRow
              label={t('SVG 推理强度', 'SVG reasoning effort')}
              control={(
                <div className="w-28 shrink-0">
                  <Select
                    value={activeProfile.svgReasoningEffort ?? ''}
                    onChange={(value) => updateActiveProfile({ svgReasoningEffort: value ? value as ReasoningEffort : undefined }, true)}
                    options={[
                      { label: t('默认', 'Default'), value: '' },
                      ...REASONING_EFFORT_VALUES.map((value) => ({ label: value, value })),
                    ]}
                    disabled={activeProfileLocked}
                    className={SETTING_SELECT_SM_CLASS}
                  />
                </div>
              )}
              description={t('SVG 编写模型的思考深度，档位越高耗时越长，有助于完成复杂任务。并非所有模型都支持全部档位，默认使用模型自身设置。', 'Higher reasoning levels take longer and can help the SVG authoring model handle complex tasks. Support varies by model. The default uses the model’s own setting.')}
            />
          )}
        </div>
      )}

      {showStreamingSwitch && (
        <div className="block space-y-3">
          <SettingRow
            label={t('流式传输', 'Streaming')}
            control={(
              <Switch
                checked={Boolean(activeProfile.streamImages)}
                onChange={(checked) => updateActiveProfile({ streamImages: checked }, true)}
                disabled={activeProfileLocked}
                label={t('流式传输', 'Streaming')}
              />
            )}
            description={showStreamPartialImages
              ? t('开启后请求以流式传输。并非所有服务商和网关都支持此功能。OpenAI Images API 需要配合请求中间步骤图像来维持连接，且数量大于 1 时会将多图生成拆分为并发单图；GIF 仅在 Responses API 下流式返回任务状态和最终结果，不请求中间图；SVG 不启用流式。', 'Stream responses where supported by the provider or gateway. With the OpenAI Images API, request previews to keep the connection open. Multiple images generate as concurrent single-image requests. GIF streams status and results only through Responses API. SVG doesn’t stream.')
              : t('开启后请求以流式传输。生图时可流式预览中间图像，并非所有网关都支持此功能。', 'Stream intermediate image previews during generation. Gateway support varies.')}
          />
          {showStreamPartialImages && (
            <SettingRow
              className={activeProfile.streamImages ? 'block' : 'block opacity-60'}
              label={t('请求中间步骤图像数', 'Number of preview images')}
              control={(
                <div className="w-28 shrink-0">
                  <Select
                    value={normalizeStreamPartialImages(activeProfile.streamPartialImages)}
                    onChange={(value) => updateActiveProfile({ streamPartialImages: normalizeStreamPartialImages(value) }, true)}
                    disabled={!activeProfile.streamImages || activeProfileLocked}
                    options={[
                      { label: t('0，不请求', '0 (none)'), value: 0 },
                      { label: t('1 张', '1 image'), value: 1 },
                      { label: t('2 张', '2 images'), value: 2 },
                      { label: t('3 张', '3 images'), value: 3 },
                    ]}
                    className={SETTING_SELECT_SM_CLASS}
                  />
                </div>
              )}
              description={(
                <>
                  {t('对应 ', 'Sets the ')}<code className="rounded bg-fill px-1 py-0.5">partial_images</code> {t(' 参数（0-3）。建议设为 2 或 3 以避免长时间生成时连接超时断开。实际返回的每张中间图像会产生少量额外计费。设为 0 时不请求中间步骤图像，连接可能因无数据传输而被断开。', ' parameter (0–3). Use 2 or 3 to help prevent timeouts on long requests. Each preview may incur a small charge. Setting 0 requests no previews and idle connections may time out.')}
                </>
              )}
            />
          )}
        </div>
      )}

      <SettingRow
        label={t('透明背景实现方式', 'Transparent background method')}
        control={(
          <div className="w-28 shrink-0">
            <Select
              value={resolvedActiveProfile.transparentBackgroundMethod}
              onChange={(value) => updateActiveProfile({ transparentBackgroundMethod: value as ApiProfile['transparentBackgroundMethod'] }, true)}
              options={[
                { label: t('API 原生', 'Native API'), value: 'api' },
                { label: t('本地后处理', 'Local processing'), value: 'local' },
              ]}
              disabled={activeProfileLocked || !supportsNativeTransparent}
              className={SETTING_SELECT_SM_CLASS}
            />
          </div>
        )}
        description={(
          <>
            {supportsNativeTransparent
              ? t(`API 原生会请求接口直接生成透明背景，需当前接口支持；本地后处理会生成纯色背景并在${removalLocation}去除。`, `Native API requests a transparent background and requires endpoint support. Local processing generates a solid background and removes it ${removalLocation}.`)
              : activeImageFamily ? t('当前图像模型使用本地后处理生成透明背景。', 'This model uses local processing to make the background transparent.') : <>{t('当前自定义服务商 Manifest 未映射 ', 'This provider’s manifest doesn’t map ')}<code className="rounded bg-fill px-1 py-0.5">$params.background</code>{t('，无法使用 API 原生透明背景。', ', so native transparency is unavailable.')}</>}
          </>
        )}
      />

      {features.responseFormatB64Json && !(activeProfile.provider === 'new-api' && (activeImageFamily === 'gemini' || resolvedActiveProfile.apiMode === 'responses' || usesNativeGeminiTextApi(resolvedActiveProfile))) && (
        <SettingRow
          label={t('返回 Base64 图片数据', 'Return Base64 image data')}
          control={(
            <Switch
              checked={shouldReturnBase64(activeProfile)}
              onChange={(checked) => updateActiveProfile({ responseFormatB64Json: checked }, true)}
              disabled={activeProfileLocked}
              label={t('返回 Base64 图片数据', 'Return Base64 image data')}
            />
          )}
          description={(
            <>
              {t('开启后在请求体中追加 ', 'Adds ')}<code className="bg-fill px-1 py-0.5 rounded">response_format: b64_json</code>{t('，使接口直接返回 Base64 编码的图片数据而非 URL。', ' to the request so the API returns Base64 image data instead of a URL. ')}{!isTauri && t('由于跨域限制，网页版使用 xAI、字节跳动官方 API URL 时默认开启，手动设置后不随地址变化。', 'On the web, this is enabled by default for official xAI and ByteDance API URLs due to CORS. After a manual change, the setting no longer follows the URL. ')}{t('并非所有服务商和网关都支持此功能。', 'Provider and gateway support varies.')}
            </>
          )}
        />
      )}

      {features.codexCli && !activeImageFamily && !usesNativeGeminiTextApi(resolvedActiveProfile) && (
        <SettingRow
          label={t('Codex CLI 兼容模式', 'Codex CLI compatibility mode')}
          control={(
            <Switch
              checked={activeProfile.codexCli}
              onChange={(checked) => updateActiveProfile({ codexCli: checked }, true)}
              disabled={activeProfileLocked}
              label={t('Codex CLI 兼容模式', 'Codex CLI compatibility mode')}
            />
          )}
          description={(
            <>
              {t('开启后应用 Codex CLI 实际支持的参数。支持通过链接参数导入：', 'Uses the parameters supported by Codex CLI. Import using this URL parameter: ')}<code className="bg-fill px-1 py-0.5 rounded">codexCli=true</code>{t('。', '.')}
            </>
          )}
        />
      )}

      {!features.optionalBaseUrl && (
        <SettingRow
          label={t('请求超时 (秒)', 'Request timeout (seconds)')}
          control={(
            <div className="w-20 shrink-0">
              <BoundedNumberInput
                key={`${activeProfileId}-timeout`}
                label={t('请求超时 (秒)', 'Request timeout (seconds)')}
                value={activeProfile.timeout}
                min={10}
                max={600}
                emptyValue={DEFAULT_SETTINGS.timeout}
                disabled={activeProfileLocked}
                onCommit={(timeout) => updateActiveProfile({ timeout }, true, activeProfileId)}
                className={SETTING_NUMBER_SM_CLASS}
              />
            </div>
          )}
          description={t(`单次请求等待上限（10–600 秒，默认 ${DEFAULT_SETTINGS.timeout} 秒）。`, `Maximum wait per request (10–600 seconds, default ${DEFAULT_SETTINGS.timeout} seconds).`)}
        />
      )}
    </div>
  )
}
