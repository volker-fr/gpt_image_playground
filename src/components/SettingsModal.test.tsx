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

    clickTab('外观配置')
    expect(container.querySelector('select')?.getAttribute('aria-label')).toBe('语言')
    selectLanguage('en')
    expect(container.querySelector('h3')?.textContent).toBe('Settings')
    expect(container.querySelector('select')?.getAttribute('aria-label')).toBe('Language')

    clickTab('API configuration')
    const name = container.querySelector<HTMLInputElement>('[aria-label="Configuration name"]')
    expect(name?.value).toBe(initial.settings.profiles[0].name)

    clickTab('Appearance')
    selectLanguage('zh-CN')
    expect(container.querySelector('h3')?.textContent).toBe('设置')
    expect(container.querySelector('select')?.value).toBe('zh-CN')
  } finally {
    act(() => root.unmount())
    container.remove()
    useStore.setState(initial, true)
    localStorage.clear()
    vi.unstubAllGlobals()
  }
})
