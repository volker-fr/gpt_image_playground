// @vitest-environment jsdom

import { readFileSync } from 'node:fs'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { setLanguage } from '../lib/i18n'
import AnnouncementModal from './AnnouncementModal'

it('switches bundled announcements live and retains dismissal and browser-language filtering', async () => {
  const bundled = JSON.parse(readFileSync('public/announcements.json', 'utf8'))
  const legacy = { id: 'legacy', title: '旧公告', content: '原正文', when: { language: 'zh-CN' } }
  const partial = { id: 'partial', title: '原标题', content: '原正文', note: '原说明', en: { title: 'Partial translation', content: ' ', note: 7, actionLabel: 'Invalid action' } }
  const fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => [...bundled, legacy, partial] })
  const root = createRoot(document.createElement('div'))
  const container = document.createElement('div')
  container.id = 'app-dialogs'
  document.body.append(container)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', fetch)
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Windows NT 10.0')
  vi.spyOn(navigator, 'language', 'get').mockReturnValue('zh-CN')

  const clickNext = () => act(() => Array.from(container.querySelectorAll('button')).find((button) => button.textContent === 'Next')!.click())

  try {
    setLanguage('en')
    await act(async () => root.render(<AnnouncementModal ready />))
    expect(container.querySelector('h3')?.textContent).toBe('Gemini, Grok, and Seedream image models')
    expect(container.textContent).toContain('You can now generate and edit images')
    expect(container.textContent).toContain('OpenAI-compatible API')
    const frame = container.querySelector('iframe')!
    expect(frame.title).toBe('Gemini, Grok, and Seedream image models')
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts')
    expect(new URL(frame.src).searchParams.get('lang')).toBe('en')

    act(() => setLanguage('zh-CN'))
    expect(container.querySelector('h3')?.textContent).toBe(bundled[0].title)
    expect(container.textContent).toContain(bundled[0].content)
    expect(new URL(frame.src).searchParams.has('lang')).toBe(false)

    act(() => setLanguage('en'))
    clickNext()
    expect(container.querySelector('h3')?.textContent).toBe('Try the new desktop app')
    expect(container.textContent).toContain('The Windows desktop app is now available.')
    expect(container.textContent).toContain('export a backup')
    expect(container.querySelector('iframe')?.src).toContain('/announcements/client-intro.html?theme=light&lang=en')
    expect(container.querySelector('a')?.textContent).toBe('Download desktop app')
    expect(container.querySelector('a')?.href).toBe(bundled[1].action.url)
    act(() => setLanguage('zh-CN'))
    expect(container.querySelector('h3')?.textContent).toBe(bundled[1].title)
    act(() => setLanguage('en'))
    clickNext()
    expect(container.querySelector('h3')?.textContent).toBe('旧公告')
    clickNext()
    expect(container.querySelector('h3')?.textContent).toBe('Partial translation')
    expect(container.textContent).toContain('原正文')
    expect(container.textContent).toContain('原说明')
    expect(container.querySelector('a')).toBeNull()
    expect(localStorage.getItem('dismissed-announcements')).toBe(JSON.stringify([bundled[0].id, bundled[1].id, legacy.id]))
    expect(fetch).toHaveBeenCalledTimes(1)
  } finally {
    act(() => root.unmount())
    container.remove()
    setLanguage('zh-CN')
    localStorage.clear()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  }
})
