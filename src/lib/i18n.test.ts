// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'

const languageKey = 'playground-language'

afterEach(() => {
  localStorage.clear()
  vi.resetModules()
})

describe('Playground language', () => {
  it('defaults to Chinese and loads the last selection on startup', async () => {
    let locale = await import('./i18n')
    expect(locale.t('画廊', 'Gallery')).toBe('画廊')

    locale.setLanguage('en')
    expect(locale.t('画廊', 'Gallery')).toBe('Gallery')
    expect(localStorage.getItem(languageKey)).toBe('en')

    vi.resetModules()
    locale = await import('./i18n')
    expect(locale.t('画廊', 'Gallery')).toBe('Gallery')

    locale.setLanguage('zh-CN')
    vi.resetModules()
    locale = await import('./i18n')
    expect(locale.t('画廊', 'Gallery')).toBe('画廊')
  })

  it('translates app errors at display time and keeps opaque provider text', async () => {
    const locale = await import('./i18n')
    const stored = '接口未返回图片数据'
    const providerError = '后端详情：任务 42'
    const withAppHint = providerError + '\n提示：当前使用的 API 可能不支持流式传输，请尝试关闭「流式传输」功能。'

    expect(locale.translateMessage(stored)).toBe(stored)
    locale.setLanguage('en')
    expect(locale.translateMessage(stored)).toBe('The API returned no image data')
    expect(locale.translateMessage(providerError)).toBe(providerError)
    expect(locale.translateMessage(withAppHint)).toBe(providerError + '\nThe API may not support streaming. Try turning off Streaming.')
    expect(locale.translateMessage('请求超时：超过 60 秒仍未完成，请稍后重试或提高超时时间。')).toBe(
      'The request timed out after 60 seconds. Try again later or increase the timeout.',
    )
    expect(locale.t('任务：{0}', 'Task: {0}', '测试 {1}')).toBe('Task: 测试 {1}')
    locale.setLanguage('zh-CN')
    expect(locale.translateMessage(stored)).toBe(stored)
  })
})
