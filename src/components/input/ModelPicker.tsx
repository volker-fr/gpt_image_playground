import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ApiProfile, CustomProviderDefinition } from '../../types'
import { modelComparisonKey, type ModelComparisonTarget } from '../../lib/modelComparison'
import { localizeApiProviderLabel, t, translateMessage, useLanguage } from '../../lib/i18n'
import type { ApiProfileModelGroup } from '../../providers/profileConfig'
import { createTimedImageRequest } from '../../providers/imagePipeline'
import { fetchProviderModels } from '../../providers/registry'
import { DROPDOWN_PANEL_CLASS, DROPDOWN_SCROLL_CLASS, getDropdownSpace } from '../../lib/dropdown'
import { dismissAllTooltips } from '../../lib/tooltipDismiss'
import { usePopoverDismiss } from '../../hooks/usePopoverDismiss'
import { useLongPress } from '../../hooks/useLongPress'
import { CheckIcon, ChevronDownIcon, ChevronLeftIcon, SearchIcon, SettingsIcon } from '../icons'
import { CHIP_BASE_CLASS, CHIP_IDLE_CLASS } from './paramPopoverChip'
import ViewportTooltip from '../ViewportTooltip'

const PANEL_MAX_WIDTH = 340
// 模型列表比参数下拉框更需要一屏看全，最大高度放宽到常见视口的一半左右
const PANEL_MAX_HEIGHT = 340
const PANEL_MIN_HEIGHT = 160

interface ModelPickerProps {
  value: string
  groups: ApiProfileModelGroup[]
  activeProfileId: string
  /** 选择其他配置时一并切换当前配置；为 false 时只切换模型 */
  canSwitchProfile: boolean
  catalogProfiles?: Array<{ profile: ApiProfile; customProvider?: CustomProviderDefinition }>
  getUnsupportedReason?: (profileId: string, model: string) => string | null
  onChange: (profileId: string, model: string) => void
  onOpenSettings: () => void
  comparison?: {
    candidates: ReadonlyMap<string, { target: ModelComparisonTarget; error: string | null }>
    selected: ModelComparisonTarget[] | null
    promptCount: number
    onChange: (targets: ModelComparisonTarget[]) => void
  }
}

/** 首页输入框模型列表：当前配置和勾选了展示在列表中的配置按配置分组，可搜索，选择其他配置时同时切换配置 */
export default function ModelPicker({
  value, groups, activeProfileId, canSwitchProfile, catalogProfiles, getUnsupportedReason,
  onChange, comparison, onOpenSettings,
}: ModelPickerProps) {
  const language = useLanguage()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [selection, setSelection] = useState<ModelComparisonTarget[] | null>(null)
  const [offsetLeft, setOffsetLeft] = useState<number | null>(null)
  const [panelWidth, setPanelWidth] = useState(PANEL_MAX_WIDTH)
  const [maxHeight, setMaxHeight] = useState(PANEL_MAX_HEIGHT)
  const [openUp, setOpenUp] = useState(false)
  const [hoveredModel, setHoveredModel] = useState<string | null>(null)
  const [catalogs, setCatalogs] = useState<Record<string, { models: string[] } | { failed: true }>>({})
  const longPress = useLongPress()
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const activeGroup = groups.find((group) => group.profileId === activeProfileId)
  const activeProfileName = activeGroup?.nameKey ? t(activeGroup.nameKey) : activeGroup?.name
  const choosing = Boolean(comparison && selection)
  const comparisonModels = comparison?.candidates
  const compatible = Array.from(comparisonModels?.values() ?? []).filter((item) => item.error === null).map((item) => item.target)
  const checked = new Set(selection?.map(modelComparisonKey))
  const chosen = compatible.filter((target) => checked.has(modelComparisonKey(target)))
  const allChecked = compatible.length > 0 && compatible.length === chosen.length
  const promptCount = comparison?.promptCount ?? 0
  const chipText = comparison?.selected ? t('modelPicker.modelCount', { count: comparison.selected.length }) : value

  const applyComparison = (targets: ModelComparisonTarget[]) => {
    comparison?.onChange(targets)
    setOpen(false)
    triggerRef.current?.focus()
  }

  useEffect(() => {
    setCatalogs({})
    if (!open || !catalogProfiles?.length) return
    const session = new AbortController()
    for (const { profile, customProvider } of catalogProfiles) {
      const request = createTimedImageRequest(profile.timeout, session.signal)
      void fetchProviderModels(profile, request.controller.signal, customProvider).then((models) => {
        if (session.signal.aborted) return
        setCatalogs((current) => ({ ...current, [profile.id]: { models } }))
      }).catch((error) => {
        if (session.signal.aborted) return
        console.warn('获取模型列表失败', error)
        setCatalogs((current) => ({ ...current, [profile.id]: { failed: true } }))
      }).finally(request.dispose)
    }
    return () => session.abort()
  }, [open, catalogProfiles])

  const visibleGroups = useMemo(() => {
    const keyword = query.trim().toLowerCase()
    // 配置名称或服务商命中时列出该配置的全部模型，否则只列命中的模型；分组内不支持的模型排在下方
    return groups.flatMap((group) => {
      const name = group.nameKey ? t(group.nameKey) : group.name
      const providerLabel = localizeApiProviderLabel(group.provider, group.providerLabel, language)
      const groupMatched = !keyword || group.name.toLowerCase().includes(keyword) || name.toLowerCase().includes(keyword)
        || group.providerLabel.toLowerCase().includes(keyword) || providerLabel.toLowerCase().includes(keyword)
      const catalog = choosing ? undefined : catalogs[group.profileId]
      const loading = !choosing && !catalog && catalogProfiles?.some(({ profile }) => profile.id === group.profileId)
      const failed = catalog && 'failed' in catalog
      const models = catalog && 'models' in catalog ? [...new Set([...group.models, ...catalog.models])] : group.models
      const matched = groupMatched ? models : models.filter((model) => model.toLowerCase().includes(keyword))
      if (!matched.length && !loading && !failed) return []
      const supported: Array<{ model: string; unsupportedReason: string | null }> = []
      const unsupported: Array<{ model: string; unsupportedReason: string }> = []
      for (const model of matched) {
        const reason = choosing
          ? comparisonModels?.get(modelComparisonKey({ profileId: group.profileId, model }))?.error ?? null
          : getUnsupportedReason?.(group.profileId, model) ?? null
        if (reason) unsupported.push({ model, unsupportedReason: reason })
        else supported.push({ model, unsupportedReason: null })
      }
      return [{ ...group, name, providerLabel, loading, failed, items: [...supported, ...unsupported] }]
    })
  }, [groups, query, getUnsupportedReason, language, catalogs, catalogProfiles, choosing, comparisonModels])

  useEffect(() => {
    if (!open) {
      setQuery('')
      setSelection(null)
      setHoveredModel(null)
      longPress.cancel()
      return
    }
    inputRef.current?.focus()
    return longPress.clearTimer
  }, [open, choosing, longPress.cancel, longPress.clearTimer])

  useLayoutEffect(() => {
    if (!open) return

    const updatePlacement = () => {
      const trigger = triggerRef.current
      const root = rootRef.current
      if (!trigger || !root) return
      const rect = trigger.getBoundingClientRect()
      const rootRect = root.getBoundingClientRect()
      const space = getDropdownSpace(trigger)
      // 先决定上下：下方放不下最小高度时改为向上
      const nextOpenUp = space.below < PANEL_MIN_HEIGHT && space.above > space.below
      setOpenUp(nextOpenUp)
      // 面板比胶囊宽，靠近窗口边时向内收，左右都留出间距
      const viewportPadding = 12
      const panelWidth = Math.max(0, Math.min(PANEL_MAX_WIDTH, window.innerWidth - viewportPadding * 2))
      const panelLeft = Math.min(
        Math.max(viewportPadding, rect.left),
        window.innerWidth - viewportPadding - panelWidth,
      )
      setOffsetLeft(panelLeft - rootRect.left)
      setPanelWidth(panelWidth)
      // 高度只受展开方向那一侧的空间限制，搜索框和底部入口用 flex 分配，不预留估算值
      const available = nextOpenUp ? space.above : space.below
      setMaxHeight(Math.max(0, Math.min(PANEL_MAX_HEIGHT, Math.floor(available))))
    }

    updatePlacement()
    window.addEventListener('resize', updatePlacement)
    window.addEventListener('scroll', updatePlacement, true)
    return () => {
      window.removeEventListener('resize', updatePlacement)
      window.removeEventListener('scroll', updatePlacement, true)
    }
  }, [open])

  usePopoverDismiss(open, [rootRef], () => setOpen(false))

  return (
    <div className="min-w-0 max-sm:flex-auto">
      <div
        ref={rootRef}
        className="relative flex min-w-0 flex-col justify-center max-sm:h-8"
        data-model-picker
        onKeyDown={(event) => {
          if (!open || event.key !== 'Escape' || event.nativeEvent.isComposing || event.defaultPrevented) return
          event.preventDefault()
          dismissAllTooltips()
          setOpen(false)
          triggerRef.current?.focus()
        }}
      >
        <button
          ref={triggerRef}
          type="button"
          onClick={() => {
            dismissAllTooltips()
            setOpen((current) => !current)
          }}
          aria-expanded={open}
          aria-label={comparison?.selected ? chipText : t('modelPicker.model', { value })}
          className={`flex w-full items-center gap-1 min-w-0 ${CHIP_BASE_CLASS} ${CHIP_IDLE_CLASS} ${open ? '!bg-fill-hover' : ''} ${comparison?.selected ? 'text-tone-blue' : ''}`}
        >
          <span className="min-w-0 truncate">{chipText}</span>
          {!comparison?.selected && canSwitchProfile && groups.length > 1 && activeProfileName && (
            <span className="max-w-[40%] shrink-0 truncate text-fg-faint">· {activeProfileName}</span>
          )}
          <ChevronDownIcon className={`ml-auto w-3.5 h-3.5 flex-shrink-0 text-fg-faint transition-transform duration-200 ${open ? 'rotate-180' : ''}`} />
        </button>
        {open && (
          <div
            ref={panelRef}
            className={`absolute z-50 ${DROPDOWN_PANEL_CLASS} ${
              openUp ? 'bottom-[calc(100%+6px)] animate-dropdown-up' : 'top-full mt-1.5 animate-dropdown-down'
            }`}
            style={{
              left: offsetLeft ?? 0,
              width: panelWidth,
              maxHeight,
            }}
          >
            <div className="flex-shrink-0 border-b border-line px-3 py-2">
              {choosing && (
                <button
                  type="button"
                  onClick={() => setSelection(null)}
                  className="mb-2 flex items-center gap-1 text-xs font-semibold text-fg-body hover:text-tone-blue"
                >
                  <ChevronLeftIcon className="h-4 w-4" />
                  {t('modelPicker.chooseModels')}
                </button>
              )}
              <div className="flex items-center gap-2">
                <SearchIcon className="h-4 w-4 flex-shrink-0 text-fg-faint" />
                <input
                  ref={inputRef}
                  value={query}
                  onChange={(event) => {
                    setHoveredModel(null)
                    longPress.cancel()
                    setQuery(event.target.value)
                  }}
                  placeholder={t('common.searchModels')}
                  className="min-w-0 flex-1 bg-transparent text-xs text-fg-body outline-none placeholder:text-fg-faint"
                />
              </div>
            </div>
            {comparison && !choosing && (
              <div className="shrink-0 border-b border-line p-1.5">
                <div className="flex items-center rounded-lg bg-fill text-tone-blue">
                  <button
                    type="button"
                    disabled={!compatible.length}
                    onClick={() => applyComparison(compatible)}
                    className="flex min-w-0 flex-1 flex-col items-start gap-0.5 rounded-lg px-3 py-2 text-left text-xs font-semibold hover:bg-fill-hover disabled:opacity-50"
                  >
                    {t('modelPicker.allCompatibleModels')}
                    <span className="text-[11px] font-normal text-fg-muted">
                      {t('modelPicker.modelCount', { count: compatible.length })} · {t('modelPicker.jobCount', { count: compatible.length * promptCount })}
                    </span>
                  </button>
                  <button
                    type="button"
                    aria-label={t('modelPicker.chooseModels')}
                    onClick={() => {
                      const current = compatible.find((target) => target.profileId === activeProfileId && target.model === value)
                      setSelection(comparison.selected ?? (current ? [current] : []))
                    }}
                    className="shrink-0 rounded-lg px-3 py-2 text-xs font-semibold hover:bg-fill-hover"
                  >
                    {t('modelPicker.choose')}
                  </button>
                </div>
              </div>
            )}
            <div className={`${DROPDOWN_SCROLL_CLASS} flex-1 rounded-none`}>
              {choosing && (
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={allChecked || (chosen.length ? 'mixed' : false)}
                  disabled={!compatible.length}
                  onClick={() => setSelection(allChecked ? [] : compatible)}
                  className="flex w-full items-center justify-between gap-2 border-b border-line px-3 py-2 text-left text-xs font-medium text-fg-body hover:bg-fill disabled:opacity-50"
                >
                  {t('modelPicker.selectAllCompatible')}
                  <SelectionMark checked={allChecked} mixed={chosen.length > 0 && !allChecked} />
                </button>
              )}
              {visibleGroups.length === 0 && (
                <div className="px-3 py-6 text-center text-xs text-fg-faint">{t('common.noMatchingModels')}</div>
              )}
              {visibleGroups.map((group) => (
                <div key={group.profileId}>
                  <div className="flex items-center justify-between gap-2 px-3 pb-0.5 pt-2.5 text-[11px] text-fg-faint">
                    <span className="min-w-0 truncate">{group.name}</span>
                    <span className="flex-shrink-0">{group.providerLabel}</span>
                  </div>
                  {group.items.map(({ model, unsupportedReason }) => {
                    const current = group.profileId === activeProfileId && model === value
                    const target = { profileId: group.profileId, model }
                    const key = modelComparisonKey(target)
                    const disabled = Boolean(unsupportedReason) && (choosing || !current)
                    const comparisonReason = comparisonModels?.get(key)?.error
                    const reason = comparisonReason ?? (unsupportedReason && translateMessage(unsupportedReason))
                    const selected = choosing && !disabled && checked.has(key)
                    return (
                      <button
                        key={key}
                        type="button"
                        role={choosing ? 'checkbox' : undefined}
                        aria-checked={choosing ? selected : undefined}
                        aria-disabled={disabled || undefined}
                        {...longPress.bind(() => setHoveredModel(key), { onCancel: () => setHoveredModel(null) })}
                        onClick={() => {
                          longPress.clearTimer()
                          if (disabled) {
                            setHoveredModel(key)
                            return
                          }
                          setHoveredModel(null)
                          if (choosing && selection) {
                            setSelection(selected ? selection.filter((item) => modelComparisonKey(item) !== key) : [...selection, target])
                            return
                          }
                          setOpen(false)
                          onChange(group.profileId, model)
                          triggerRef.current?.focus()
                        }}
                        onMouseEnter={() => setHoveredModel(key)}
                        onMouseLeave={() => setHoveredModel(null)}
                        onFocus={() => setHoveredModel(key)}
                        onBlur={() => setHoveredModel(null)}
                        className={`relative flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs transition-colors ${
                          disabled
                            ? 'cursor-not-allowed opacity-50 text-fg-muted'
                            : unsupportedReason
                              ? 'bg-fill-hover font-medium text-fg-muted opacity-60'
                              : current
                                ? 'bg-fill-hover font-medium text-tone-blue'
                                : selected ? 'bg-fill text-fg-body' : 'text-fg-body hover:bg-fill'
                        }`}
                      >
                        <span className="min-w-0 truncate">{model}</span>
                        {choosing && current && <span className="mr-auto shrink-0 text-[11px]">{t('modelPicker.currentModel')}</span>}
                        {comparisonReason && <span className="ml-auto max-w-[54%] truncate text-[11px] text-fg-muted">{comparisonReason}</span>}
                        {choosing
                          ? <SelectionMark checked={selected} />
                          : current && <span className={`h-1.5 w-1.5 flex-shrink-0 rounded-full ${unsupportedReason ? 'bg-fg-faint' : 'bg-blue-500'}`} />}
                        <ViewportTooltip
                          visible={hoveredModel === key}
                          onDismiss={() => setHoveredModel((current) => current === key ? null : current)}
                          className="max-w-[300px] break-words whitespace-pre-wrap"
                        >
                          {reason ? `${model}\n${reason}` : model}
                        </ViewportTooltip>
                      </button>
                    )
                  })}
                  {(group.loading || group.failed) && (
                    <p role="status" className="px-3 py-2 text-xs text-fg-muted">
                      {t(group.loading ? 'modelListModal.fetchingModels' : 'modelListModal.couldNotFetchTheModelList')}
                    </p>
                  )}
                </div>
              ))}
            </div>
            {choosing && (
              <div className="flex shrink-0 items-center justify-between gap-3 border-t border-line px-3 py-2 text-xs">
                <div className="min-w-0">
                  <p className="text-fg-muted">{t('modelPicker.promptCount', { count: promptCount })} × {t('modelPicker.modelCount', { count: chosen.length })}</p>
                  <p className="font-semibold text-fg-body">{t('modelPicker.jobCount', { count: promptCount * chosen.length })}</p>
                </div>
                <button
                  type="button"
                  disabled={!chosen.length}
                  onClick={() => applyComparison(chosen)}
                  className="btn-primary shrink-0 rounded-lg px-3 py-2 font-semibold disabled:opacity-50"
                >
                  {t('modelPicker.useModels', { count: chosen.length })}
                </button>
              </div>
            )}
            {!choosing && canSwitchProfile && (
              <button
                type="button"
                onClick={() => {
                  setOpen(false)
                  onOpenSettings()
                }}
                className="flex w-full items-center gap-1.5 border-t border-line px-3 py-2 text-left text-[11px] text-fg-muted transition-colors hover:bg-fill"
              >
                <SettingsIcon className="h-3.5 w-3.5 flex-shrink-0" />
                {t('modelPicker.addOtherProfilesToThisListIn')}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

function SelectionMark({ checked, mixed = false }: { checked: boolean; mixed?: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={`grid h-4 w-4 shrink-0 place-items-center rounded border ${checked || mixed ? 'border-blue-500 bg-blue-500 text-white' : 'border-fg-faint/50'}`}
    >
      {checked && <CheckIcon className="h-3 w-3" />}
      {mixed && <span className="h-0.5 w-2 rounded bg-current" />}
    </span>
  )
}
