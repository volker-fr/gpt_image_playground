// @vitest-environment jsdom

import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { setLanguage } from '../lib/i18n'
import { useStore } from '../store'
import SettingsModal from './SettingsModal'

it('switches the open settings dialog and keeps the active API profile', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const container = document.createElement('div')
  container.id = 'app-dialogs'
  document.body.append(container)
  const root = createRoot(document.createElement('div'))
  const initial = useStore.getState()

  try {
    act(() => {
      setLanguage('zh-CN')
      useStore.getState().setShowSettings(true)
      root.render(<SettingsModal />)
    })
    const clickTab = (label: string) => {
      const tab = Array.from(container.querySelectorAll('nav button')).find((button) => button.textContent === label) as HTMLButtonElement
      act(() => tab.click())
    }
    const selectLanguage = (language: string) => {
      const select = container.querySelector('select')!
      act(() => {
        select.value = language
        select.dispatchEvent(new Event('change', { bubbles: true }))
      })
    }
    const clickButton = (label: string) => {
      const button = Array.from(container.querySelectorAll('button')).find((item) => item.textContent === label)!
      act(() => button.click())
    }
    const activeName = () => useStore.getState().settings.profiles.find((profile) => profile.id === useStore.getState().settings.activeProfileId)?.name
    const stockId = initial.settings.profiles[0].id
    const persistedStock = () => JSON.parse(localStorage.getItem(useStore.persist.getOptions().name!)!).state.settings.profiles.find((profile: { id: string }) => profile.id === stockId)

    expect(container.querySelector<HTMLInputElement>('[aria-label="配置名称"]')?.value).toBe('默认')
    clickTab('外观配置')
    expect(container.querySelector('select')?.getAttribute('aria-label')).toBe('语言')
    selectLanguage('en')
    expect(container.querySelector('h3')?.textContent).toBe('Settings')
    expect(container.querySelector('select')?.getAttribute('aria-label')).toBe('Language')

    clickTab('API configuration')
    const name = container.querySelector<HTMLInputElement>('[aria-label="Configuration name"]')!
    expect(name.value).toBe('Default')
    act(() => {
      name.focus()
      name.blur()
    })
    expect(activeName()).toBe('默认')
    expect(persistedStock()).toMatchObject({ id: stockId, name: '默认' })
    const provider = Array.from(container.querySelectorAll<HTMLElement>('.cursor-pointer')).find((element) => element.textContent === 'OpenAI-compatible API')
    expect(provider).toBeDefined()
    act(() => provider!.click())
    expect(container.querySelector('[data-option-value="bytedance"]')?.textContent).toContain('ByteDance')
    expect(container.querySelector('[data-option-value="sb2api-async"]')?.textContent).toContain('sub2api (async)')

    act(() => container.querySelector<HTMLElement>('[aria-label="Duplicate configuration “Default”"]')!.click())
    expect(activeName()).toBe('Default (copy)')
    expect(persistedStock()).toMatchObject({ id: stockId, name: '默认' })
    clickButton('Default (copy)OpenAI')
    clickButton('Create configuration')
    expect(activeName()).toBe('New configuration')

    const rename = (value: string) => act(() => {
      name.focus()
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(name, value)
      name.dispatchEvent(new Event('input', { bubbles: true }))
      name.blur()
    })
    rename('我的配置')
    expect(activeName()).toBe('我的配置')
    act(() => container.querySelector<HTMLElement>('[aria-label="Duplicate configuration “我的配置”"]')!.click())
    expect(activeName()).toBe('我的配置 (copy)')
    rename('')
    expect(activeName()).toBe('New configuration')

    clickTab('Appearance')
    selectLanguage('zh-CN')
    expect(container.querySelector('h3')?.textContent).toBe('设置')
    expect(container.querySelector('select')?.value).toBe('zh-CN')
    clickTab('API 配置')
    clickButton('New configurationOpenAI')
    clickButton('创建新配置')
    expect(activeName()).toBe('新配置')
    act(() => container.querySelector<HTMLElement>('[aria-label="复制一份配置「新配置」"]')!.click())
    expect(activeName()).toBe('新配置（复制）')
    expect(persistedStock()).toMatchObject({ id: stockId, name: '默认' })
  } finally {
    act(() => root.unmount())
    container.remove()
    useStore.setState(initial, true)
    localStorage.clear()
    vi.unstubAllGlobals()
  }
})
