// @vitest-environment jsdom

import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_PARAMS } from '../types'
import { putImage } from '../lib/db'
import { setLanguage } from '../lib/i18n'
import { createDefaultOpenAIProfile } from '../providers/profileConfig'
import { stopBatchPrompts, useStore } from '../store'
import { DEFAULT_SETTINGS, normalizeSettings } from '../store/settingsSchema'
import { deferred, imageA, imageB, resetStoreTestState, task } from '../test/storeTestHarness'
import DetailModal from './DetailModal'
import InputBar from './InputBar'

vi.mock('../lib/db', async () => (await import('../test/storeTestHarness')).dbMock)
vi.mock('../lib/canvasImage', async (importOriginal) => {
  const original = await importOriginal<typeof import('../lib/canvasImage')>()
  return {
    ...original,
    validateMaskMatchesImage: async () => 'partial',
    createMaskPreviewDataUrl: async (dataUrl: string) => dataUrl,
    imageDataUrlToPngBlob: original.dataUrlToBlob,
    maskDataUrlToPngBlob: original.dataUrlToBlob,
  }
})

const result = () => Response.json({ data: [{ b64_json: 'bW9jaw==' }] })

describe('Gallery job queue', () => {
  async function setup(onTestFinished: (cleanup: () => void) => void, batch = false) {
    const settings = normalizeSettings({
      ...DEFAULT_SETTINGS,
      profiles: [createDefaultOpenAIProfile({
        id: 'mock', baseUrl: 'http://127.0.0.1:8791/v1', apiKey: 'mock',
        model: 'gpt-image-2, gpt-image-2.5, gpt-image-2.6', selectedModel: 'gpt-image-2',
      })],
      activeProfileId: 'mock',
      clearInputAfterSubmit: true,
      showBatchPrompt: true,
      batchPromptEnabled: batch,
      batchPromptMode: 'concurrent',
      batchPromptConcurrencyLimited: true,
      batchPromptConcurrency: 2,
    })
    await resetStoreTestState({ settings, showToast: vi.fn() })
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    setLanguage('en')
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    const render = () => root.render(<><InputBar /><DetailModal /></>)
    act(render)
    onTestFinished(() => {
      act(() => root.unmount())
      container.remove()
      setLanguage('zh-CN')
      vi.unstubAllGlobals()
    })
    return { container, settings, render }
  }

  it('shows waiting jobs and sends their original multipart inputs after a failure', async ({ onTestFinished }) => {
    const { container, settings, render } = await setup(onTestFinished)
    const first = deferred<Response>()
    const second = deferred<Response>()
    const third = deferred<Response>()
    const nativeFetch = globalThis.fetch
    const requests = vi.fn<(url: string, body: BodyInit) => Promise<Response>>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
      .mockReturnValueOnce(third.promise)
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) => init?.method === 'POST'
      ? requests(url, init.body!)
      : nativeFetch(url, init))

    const maskDraft = { targetImageId: imageA.id, maskDataUrl: 'data:image/png;base64,bWFzaw==', updatedAt: 1 }
    const red = { ...imageA, dataUrl: 'data:image/png;base64,cmVk' }
    const blue = { ...imageB, dataUrl: 'data:image/png;base64,Ymx1ZQ==' }
    for (const image of [red, blue]) await putImage({ ...image, source: 'upload', createdAt: 1 })
    const queue = () => container.querySelector('[aria-label="Job queue"]')
    const toggle = () => queue()?.querySelector<HTMLButtonElement>('button')
    const rowButtons = () => Array.from(queue()?.querySelectorAll<HTMLButtonElement>('li > button') ?? [])
    const rows = () => rowButtons().map((row) => row.textContent)

    await act(async () => {
      useStore.setState({ prompt: 'First generation', params: { ...DEFAULT_PARAMS, quality: 'medium' } })
    })
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Generate image"]')!.click()
      await vi.waitFor(() => expect(requests).toHaveBeenCalledTimes(1))
    })
    expect(toggle()?.getAttribute('aria-expanded')).toBe('false')
    expect(rows()).toEqual([])
    act(() => toggle()?.click())
    expect(rows()).toEqual(['RunningFirst generationgpt-image-2'])
    await act(async () => rowButtons()[0].click())
    expect(useStore.getState().detailTaskId).toBe(useStore.getState().tasks[0].id)
    expect(container.querySelector('.modal-panel')?.textContent).toContain('First generation')
    expect(toggle()?.getAttribute('aria-expanded')).toBe('false')
    act(() => toggle()?.click())

    act(() => useStore.setState({
      prompt: 'Masked red edit',
      inputImages: [red],
      maskDraft,
      params: { ...DEFAULT_PARAMS, quality: 'high' },
      settings: normalizeSettings({ ...settings, profiles: [{ ...settings.profiles[0], selectedModel: 'gpt-image-2.5' }] }),
    }))
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Add to queue"]')!.click()
      await vi.waitFor(() => expect(useStore.getState().prompt).toBe(''))
    })

    act(() => useStore.setState({
      prompt: 'Blue edit',
      inputImages: [blue],
      params: { ...DEFAULT_PARAMS, quality: 'low', output_format: 'webp' },
      settings: normalizeSettings({ ...settings, profiles: [{ ...settings.profiles[0], selectedModel: 'gpt-image-2.6' }] }),
    }))
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Add to queue"]')!.click()
      await vi.waitFor(() => expect(useStore.getState().prompt).toBe(''))
    })
    act(() => useStore.setState({ prompt: 'Unsubmitted draft', inputImages: [red, blue], params: { ...DEFAULT_PARAMS }, settings }))

    expect(requests).toHaveBeenCalledTimes(1)
    expect(rows()).toEqual([
      'RunningFirst generationgpt-image-2',
      'WaitingMasked red editgpt-image-2.5',
      'WaitingBlue editgpt-image-2.6',
    ])
    act(() => rowButtons()[1].click())
    expect(queue()?.querySelector('p[data-selectable-text]')?.textContent).toBe('Masked red edit')
    expect(queue()?.querySelector('img')?.getAttribute('src')).toBe(red.dataUrl)
    act(() => rowButtons()[2].click())
    expect(queue()?.querySelector('p[data-selectable-text]')?.textContent).toBe('Blue edit')
    expect(queue()?.querySelector('img')?.getAttribute('src')).toBe(blue.dataUrl)
    act(() => {
      setLanguage('zh-CN')
      render()
    })
    const localized = container.querySelector('[aria-label="任务队列"]')
    expect(localized?.textContent).toContain('运行中First generation')
    expect(localized?.textContent).toContain('等待中Masked red edit')
    act(() => {
      setLanguage('en')
      render()
    })

    await act(async () => {
      first.resolve(result())
      await vi.waitFor(() => expect(requests).toHaveBeenCalledTimes(2))
    })
    expect(rows()).toEqual(['RunningMasked red editgpt-image-2.5', 'WaitingBlue editgpt-image-2.6'])
    const firstTask = useStore.getState().tasks.find((task) => task.prompt === 'First generation')!
    expect(container.querySelector('.modal-panel img[data-image-id]')?.getAttribute('data-image-id')).toBe(firstTask.outputImages[0])
    act(() => useStore.getState().setDetailTaskId(null))
    await act(async () => rowButtons()[0].click())
    expect(container.querySelector('.modal-panel')?.textContent).toContain('Masked red edit')
    expect(toggle()?.getAttribute('aria-expanded')).toBe('false')
    act(() => {
      useStore.getState().setDetailTaskId(null)
      toggle()?.click()
    })
    await act(async () => {
      second.resolve(Response.json({ error: { message: 'Intentional mock failure' } }, { status: 500 }))
      await vi.waitFor(() => expect(requests).toHaveBeenCalledTimes(3))
    })
    expect(rows()).toEqual(['RunningBlue editgpt-image-2.6'])
    await act(async () => {
      third.resolve(result())
      await vi.waitFor(() => expect(useStore.getState().galleryQueue).toHaveLength(0))
    })
    expect(queue()).toBeNull()
    expect(useStore.getState().tasks.map((task) => [task.prompt, task.status])).toEqual([
      ['Blue edit', 'done'], ['Masked red edit', 'error'], ['First generation', 'done'],
    ])
    expect(useStore.getState()).toMatchObject({ prompt: 'Unsubmitted draft', inputImages: [red, blue], params: DEFAULT_PARAMS })
    expect(useStore.getState().settings.profiles[0].selectedModel).toBe('gpt-image-2')

    const [generation, maskedEdit, referenceEdit] = requests.mock.calls
    expect(generation[0]).toContain('/images/generations')
    expect(JSON.parse(generation[1] as string)).toMatchObject({ prompt: 'First generation', model: 'gpt-image-2', quality: 'medium' })
    const masked = maskedEdit[1] as FormData
    const reference = referenceEdit[1] as FormData
    expect(maskedEdit[0]).toContain('/images/edits')
    expect(referenceEdit[0]).toContain('/images/edits')
    expect(Object.fromEntries(masked)).toMatchObject({ prompt: 'Masked red edit', model: 'gpt-image-2.5', quality: 'high' })
    expect(Object.fromEntries(reference)).toMatchObject({ prompt: 'Blue edit', model: 'gpt-image-2.6', quality: 'low', output_format: 'webp' })
    expect(await (masked.get('image[]') as File).text()).toBe('red')
    expect(await (masked.get('mask') as File).text()).toBe('mask')
    expect(await (reference.get('image[]') as File).text()).toBe('blue')
    expect(reference.has('mask')).toBe(false)
  })

  it('queues Retry task from details between gallery submissions and preserves its reference image', async ({ onTestFinished }) => {
    const { container } = await setup(onTestFinished)
    const first = deferred<Response>()
    const retry = deferred<Response>()
    const nativeFetch = globalThis.fetch
    const requests = vi.fn<(body: BodyInit) => Promise<Response>>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(retry.promise)
      .mockImplementationOnce(async () => result())
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) => init?.method === 'POST' ? requests(init.body!) : nativeFetch(url, init))

    const reference = { ...imageA, dataUrl: 'data:image/png;base64,cmVk' }
    await putImage({ ...reference, source: 'upload', createdAt: 1 })
    const failed = task({ prompt: 'Retry this edit', inputImageIds: [reference.id], status: 'error', error: 'First attempt failed' })
    act(() => {
      useStore.getState().setSettings({ retryMode: 'overwriteFailed' })
      useStore.setState({ tasks: [failed], prompt: 'First generation' })
    })
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Generate image"]')!.click()
      await vi.waitFor(() => expect(requests).toHaveBeenCalledTimes(1))
    })
    await act(async () => useStore.getState().setDetailTaskId(failed.id))
    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Retry task"]')!.click())

    const queue = container.querySelector('[aria-label="Job queue"]')!
    act(() => queue.querySelector<HTMLButtonElement>('button')!.click())
    const waiting = Array.from(queue.querySelectorAll<HTMLButtonElement>('li > button'))
      .find((button) => button.textContent?.includes('Retry this edit'))!
    expect(waiting.textContent).toContain('Waiting')
    await act(async () => waiting.click())
    expect(queue.querySelector('p[data-selectable-text]')?.textContent).toBe(failed.prompt)
    expect(queue.querySelector('img')?.getAttribute('src')).toBe(reference.dataUrl)
    expect(useStore.getState().tasks.find((item) => item.id === failed.id)).toEqual(failed)

    act(() => useStore.getState().setPrompt('Later generation'))
    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Add to queue"]')!.click())
    expect(requests).toHaveBeenCalledTimes(1)

    await act(async () => {
      first.resolve(result())
      await vi.waitFor(() => expect(requests).toHaveBeenCalledTimes(2))
    })
    const body = requests.mock.calls[1][0] as FormData
    expect(body.get('prompt')).toBe(failed.prompt)
    expect(await (body.get('image[]') as File).text()).toBe('red')
    expect(useStore.getState().tasks.find((item) => item.id === failed.id)?.status).toBe('running')

    await act(async () => {
      retry.resolve(result())
      await vi.waitFor(() => expect(useStore.getState().galleryQueue).toHaveLength(0))
    })
    expect(requests).toHaveBeenCalledTimes(3)
    expect(JSON.parse(requests.mock.calls[2][0] as string).prompt).toBe('Later generation')
    expect(useStore.getState().tasks.find((item) => item.id === failed.id)?.status).toBe('done')
  })

  it('keeps Batch concurrency and starts the next submission after active Batch requests finish', async ({ onTestFinished }) => {
    const { container } = await setup(onTestFinished, true)
    const first = deferred<Response>()
    const second = deferred<Response>()
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
      .mockResolvedValueOnce(result())
    vi.stubGlobal('fetch', fetch)

    act(() => useStore.setState({ prompt: 'Batch one\n\n\nBatch two\n\n\nBatch three' }))
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Generate batch (3)"]')!.click()
      await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))
    })
    expect(useStore.getState().batchProgress).toEqual({ total: 3, started: 2, finished: 0 })

    act(() => {
      useStore.getState().setSettings({ batchPromptEnabled: false })
      useStore.getState().setPrompt('After the batch')
    })
    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Add to queue"]')!.click())
    const queue = container.querySelector('[aria-label="Job queue"]')
    act(() => queue?.querySelector<HTMLButtonElement>('button')?.click())
    expect(queue?.textContent).toContain('WaitingAfter the batch')

    await act(async () => {
      stopBatchPrompts()
      first.resolve(result())
      await vi.waitFor(() => expect(useStore.getState().tasks.some((task) => task.status === 'done')).toBe(true))
    })
    expect(fetch).toHaveBeenCalledTimes(2)
    await act(async () => {
      second.resolve(result())
      await vi.waitFor(() => expect(useStore.getState().galleryQueue).toHaveLength(0))
    })
    expect(fetch.mock.calls.map(([, init]) => JSON.parse(init?.body as string).prompt)).toEqual([
      'Batch one', 'Batch two', 'After the batch',
    ])
  })
})
