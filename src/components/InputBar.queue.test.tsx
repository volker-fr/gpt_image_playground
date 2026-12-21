// @vitest-environment jsdom

import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_PARAMS } from '../types'
import { putImage, putTask } from '../lib/db'
import { readGalleryQueue, writeGalleryQueue } from '../lib/galleryQueueStorage'
import { clearGalleryQueue, deleteGalleryJob, loadGalleryQueue, resumeGalleryQueue } from '../runtime/galleryQueue'
import { setLanguage } from '../lib/i18n'
import { createDefaultOpenAIProfile } from '../providers/profileConfig'
import { stopBatchPrompts, useStore } from '../store'
import { DEFAULT_SETTINGS, normalizeSettings } from '../store/settingsSchema'
import { deferred, imageA, imageB, resetStoreTestState, task } from '../test/storeTestHarness'
import DetailModal from './DetailModal'
import InputBar from './InputBar'
import TaskGrid from './TaskGrid'

vi.mock('../lib/db', async (importOriginal) => ({
  ...(await import('../test/storeTestHarness')).dbMock,
  hashDataUrlSync: (await importOriginal<typeof import('../lib/db')>()).hashDataUrlSync,
}))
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
    await clearGalleryQueue()
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    setLanguage('en')
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    const render = (showGallery = false) => root.render(<>{showGallery && <TaskGrid />}<InputBar /><DetailModal /></>)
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
    const rowButtons = () => Array.from(queue()?.querySelectorAll<HTMLButtonElement>('li > div > button') ?? [])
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
    await act(async () => rowButtons()[1].click())
    expect(queue()?.querySelector('p[data-selectable-text]')?.textContent).toBe('Masked red edit')
    expect(queue()?.querySelector('img')?.getAttribute('src')).toBe(red.dataUrl)
    await act(async () => rowButtons()[2].click())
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

  it.for(['new', 'overwriteFailed'] as const)('highlights queued retries, skips duplicates and resets the icon after deletion (%s)', async (retryMode, { onTestFinished }) => {
    const { container, render } = await setup(onTestFinished)
    act(() => render(true))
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
    const failed = task({
      prompt: 'Retry this edit', inputImageIds: [reference.id], status: 'error', error: 'First attempt failed',
      apiProfileId: 'mock', apiModel: 'gpt-image-2.5',
    })
    const composerModel = () => container.querySelector('[data-model-picker] button')?.getAttribute('aria-label')
    act(() => {
      useStore.getState().setSettings({ retryMode, alwaysShowRetryButton: true })
      useStore.setState({ tasks: [failed], prompt: 'First generation' })
    })
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Generate image"]')!.click()
      await vi.waitFor(() => expect(requests).toHaveBeenCalledTimes(1))
    })
    act(() => useStore.getState().setPrompt('First generation'))
    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Add to queue"]')!.click())
    expect(useStore.getState().galleryQueue).toHaveLength(1)
    expect(useStore.getState().showToast).toHaveBeenLastCalledWith('Skipped: already in the queue', 'info')

    const settingsAtRetry = useStore.getState().settings
    const cardRetry = () => container.querySelector<HTMLButtonElement>(`[data-task-id="${failed.id}"] button[aria-label^="Retry task"]`)
    expect(cardRetry()?.getAttribute('aria-label')).toBe('Retry task')
    expect(cardRetry()?.classList.contains('bg-tint-blue-strong')).toBe(false)
    await act(async () => useStore.getState().setDetailTaskId(failed.id))
    await act(async () => container.querySelector<HTMLButtonElement>('.modal-panel button[aria-label="Retry task"]')!.click())
    expect(cardRetry()?.getAttribute('aria-label')).toBe('Retry task (in queue)')
    expect(cardRetry()?.classList.contains('bg-tint-blue-strong')).toBe(true)
    await act(async () => cardRetry()!.click())
    expect(useStore.getState().galleryQueue).toHaveLength(2)
    expect(composerModel()).toBe('Model gpt-image-2')
    expect(useStore.getState().settings).toBe(settingsAtRetry)
    expect(useStore.getState().showToast).toHaveBeenLastCalledWith('Skipped: already in the queue', 'info')

    act(() => useStore.getState().setDetailTaskId(failed.id))
    expect(container.querySelector('.modal-panel button[aria-label="Retry task (in queue)"]')?.classList.contains('bg-tint-blue-strong')).toBe(true)
    act(() => useStore.getState().setDetailTaskId(null))

    const queue = container.querySelector('[aria-label="Job queue"]')!
    act(() => queue.querySelector<HTMLButtonElement>('button')!.click())
    const waiting = Array.from(queue.querySelectorAll<HTMLButtonElement>('li > div > button'))
      .find((button) => button.textContent?.includes('Retry this edit'))!
    expect(waiting.textContent).toContain('Waiting')
    await act(async () => waiting.click())
    expect(queue.querySelector('p[data-selectable-text]')?.textContent).toBe(failed.prompt)
    expect(queue.querySelector('img')?.getAttribute('src')).toBe(reference.dataUrl)

    await act(async () => {
      waiting.closest('li')!.querySelector<HTMLButtonElement>('button[aria-label="Delete queued job"]')!.click()
      await vi.waitFor(() => expect(useStore.getState().galleryQueue).toHaveLength(1))
    })
    expect(useStore.getState().tasks.find((item) => item.id === failed.id)).toEqual(failed)
    expect(cardRetry()?.getAttribute('aria-label')).toBe('Retry task')
    expect(cardRetry()?.classList.contains('bg-tint-blue-strong')).toBe(false)
    await act(async () => cardRetry()!.click())
    expect(useStore.getState().galleryQueue).toHaveLength(2)
    expect(cardRetry()?.getAttribute('aria-label')).toBe('Retry task (in queue)')

    act(() => {
      useStore.getState().setSettings({ profiles: [{ ...settingsAtRetry.profiles[0], selectedModel: 'gpt-image-2.6' }] })
      useStore.getState().setParams({ quality: 'high' })
    })
    const settingsWhileWaiting = useStore.getState().settings
    await act(async () => cardRetry()!.click())
    expect(useStore.getState().galleryQueue).toHaveLength(2)
    expect(useStore.getState().showToast).toHaveBeenLastCalledWith('Skipped: already in the queue', 'info')
    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Add to queue"]')!.click())
    expect(useStore.getState().galleryQueue).toHaveLength(3)
    expect(requests).toHaveBeenCalledTimes(1)

    await act(async () => {
      first.resolve(result())
      await vi.waitFor(() => expect(requests).toHaveBeenCalledTimes(2))
    })
    const body = requests.mock.calls[1][0] as FormData
    expect(body.get('model')).toBe(failed.apiModel)
    expect(body.get('prompt')).toBe(failed.prompt)
    expect(await (body.get('image[]') as File).text()).toBe('red')
    const retried = useStore.getState().tasks.find((item) => item.prompt === failed.prompt && item.status === 'running')!
    expect(retried.id === failed.id).toBe(retryMode === 'overwriteFailed')

    await act(async () => {
      retry.resolve(result())
      await vi.waitFor(() => expect(useStore.getState().galleryQueue).toHaveLength(0))
    })
    expect(requests).toHaveBeenCalledTimes(3)
    expect(JSON.parse(requests.mock.calls[2][0] as string)).toMatchObject({
      model: 'gpt-image-2.6', prompt: 'First generation', quality: 'high',
    })
    expect(composerModel()).toBe('Model gpt-image-2.6')
    expect(useStore.getState().settings).toBe(settingsWhileWaiting)
    expect(useStore.getState().tasks.find((item) => item.id === retried.id)?.status).toBe('done')
    expect(cardRetry()?.getAttribute('aria-label')).toBe('Retry task')
    expect(cardRetry()?.classList.contains('bg-tint-blue-strong')).toBe(false)
  })

  it('matches Generate and Retry by request and permits the same request after it leaves the queue', async ({ onTestFinished }) => {
    const { container, render } = await setup(onTestFinished)
    const first = deferred<Response>()
    const nativeFetch = globalThis.fetch
    const requests = vi.fn<() => Promise<Response>>()
      .mockReturnValueOnce(first.promise)
      .mockImplementationOnce(async () => result())
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) => init?.method === 'POST' ? requests() : nativeFetch(url, init))
    const reference = { ...imageA, dataUrl: 'data:image/png;base64,cmVk' }
    await putImage({ ...reference, source: 'upload', createdAt: 1 })
    const failed = task({ prompt: 'Same request', inputImageIds: [reference.id], status: 'error', error: 'First attempt failed' })
    act(() => {
      useStore.getState().setSettings({ retryMode: 'new' })
      useStore.setState({ tasks: [failed], prompt: failed.prompt, inputImages: [reference] })
      render(true)
    })
    const cardRetry = () => container.querySelector<HTMLButtonElement>(`[data-task-id="${failed.id}"] button[aria-label^="Retry task"]`)
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Generate image"]')!.click()
      await vi.waitFor(() => expect(requests).toHaveBeenCalledOnce())
    })
    await act(async () => cardRetry()!.click())
    expect(useStore.getState().galleryQueue).toHaveLength(1)
    expect(useStore.getState().showToast).toHaveBeenLastCalledWith('Skipped: already in the queue', 'info')
    expect(cardRetry()?.getAttribute('aria-label')).toBe('Retry task (in queue)')

    await act(async () => {
      first.resolve(result())
      await vi.waitFor(() => expect(useStore.getState().galleryQueue).toHaveLength(0))
    })
    expect(cardRetry()?.getAttribute('aria-label')).toBe('Retry task')
    await act(async () => {
      cardRetry()!.click()
      await vi.waitFor(() => expect(requests).toHaveBeenCalledTimes(2))
      await vi.waitFor(() => expect(useStore.getState().galleryQueue).toHaveLength(0))
    })
  })

  it('reorders waiting jobs with buttons, dragging and arrow keys and restores their saved order on reload', async ({ onTestFinished }) => {
    const { container } = await setup(onTestFinished)
    const first = deferred<Response>()
    const requests = vi.fn<typeof globalThis.fetch>()
      .mockReturnValueOnce(first.promise)
      .mockImplementation(async () => result())
    vi.stubGlobal('fetch', requests)

    for (const [idx, prompt] of ['First generation', 'Second generation', 'Third generation', 'Fourth generation'].entries()) {
      act(() => useStore.getState().setPrompt(prompt))
      await act(async () => {
        container.querySelector<HTMLButtonElement>(idx ? 'button[aria-label="Add to queue"]' : 'button[aria-label="Generate image"]')!.click()
        await vi.waitFor(() => expect(useStore.getState().galleryQueue).toHaveLength(idx + 1))
      })
    }
    await act(async () => vi.waitFor(() => expect(requests).toHaveBeenCalledOnce()))
    const queue = container.querySelector('[aria-label="Job queue"]')!
    act(() => queue.querySelector<HTMLButtonElement>('button')!.click())
    const rows = () => Array.from(queue.querySelectorAll('li'))
    const third = rows().find((row) => row.textContent?.includes('Third generation'))!
    await act(async () => third.querySelector<HTMLButtonElement>('button[aria-label="Move job up"]')!.click())
    const order = () => useStore.getState().galleryQueue.map((job) => job.prompts[0])
    expect(order()).toEqual(['First generation', 'Third generation', 'Second generation', 'Fourth generation'])
    expect(rows()[0].querySelector('[data-drag-handle]')).toBeNull()

    const handle = rows()[3].querySelector('[data-drag-handle]')!
    document.elementFromPoint = () => third
    onTestFinished(() => { Reflect.deleteProperty(document, 'elementFromPoint') })
    vi.spyOn(third, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 40, 240, 40))
    const pointer = (type: string, clientY: number) => handle.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, pointerId: 1, pointerType: 'mouse', clientX: 12, clientY,
    }))
    act(() => {
      pointer('pointerdown', 140)
      pointer('pointermove', 48)
    })
    expect(order()[3]).toBe('Fourth generation')
    await act(async () => {
      pointer('pointerup', 48)
      await vi.waitFor(() => expect(order()).toEqual(['First generation', 'Fourth generation', 'Third generation', 'Second generation']))
    })

    const second = rows()[3].querySelector<HTMLButtonElement>('li > div > button')!
    second.scrollIntoView = vi.fn()
    act(() => second.focus())
    for (const [key, index] of [['ArrowUp', 2], ['ArrowUp', 1], ['ArrowDown', 2]] as const) {
      expect(document.activeElement).toBe(second)
      await act(async () => {
        second.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
        await vi.waitFor(() => expect(order()[index]).toBe('Second generation'))
      })
    }

    const reordered = ['First generation', 'Fourth generation', 'Second generation', 'Third generation']
    expect((await readGalleryQueue()).jobs.map((job) => job.prompts[0])).toEqual(reordered)
    expect(rows().map((row) => row.textContent)).toEqual([
      'RunningFirst generationgpt-image-2',
      'WaitingFourth generationgpt-image-2',
      'WaitingSecond generationgpt-image-2',
      'WaitingThird generationgpt-image-2',
    ])

    await act(async () => {
      useStore.setState({ galleryQueue: [] })
      await loadGalleryQueue()
      resumeGalleryQueue()
    })
    expect(useStore.getState().galleryQueue.map((job) => job.prompts[0])).toEqual(reordered)
    expect(requests).toHaveBeenCalledOnce()

    await act(async () => {
      first.resolve(result())
      await vi.waitFor(() => expect(useStore.getState().galleryQueue).toHaveLength(0))
    })
    expect(requests.mock.calls.map(([, init]) => JSON.parse(init?.body as string).prompt)).toEqual(reordered)
  })

  it('resumes a persisted comparison by prompt and model without repeating a dispatched result', async ({ onTestFinished }) => {
    const { container } = await setup(onTestFinished, true)
    const blocker = deferred<Response>()
    const last = deferred<Response>()
    const requests = vi.fn<typeof globalThis.fetch>()
      .mockReturnValueOnce(blocker.promise)
      .mockImplementation(async (_input, init) => {
        const { prompt, model } = JSON.parse(init?.body as string)
        return prompt === 'Second comparison prompt' && model === 'gpt-image-2.6' ? last.promise : result()
      })
    vi.stubGlobal('fetch', (...args: Parameters<typeof fetch>) => args[1]?.method === 'POST'
      ? requests(...args) : Promise.resolve(Response.json({ data: [] })))
    const button = (label: string) => container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!

    await act(async () => {
      useStore.getState().setSettings({ batchPromptMode: 'queue' })
      useStore.getState().setPrompt('Blocker')
    })
    await act(async () => {
      button('Generate batch (1)').click()
      await vi.waitFor(() => expect(requests).toHaveBeenCalledOnce())
    })
    act(() => {
      useStore.getState().setPrompt('First comparison prompt\n\n\nSecond comparison prompt')
      button('Model gpt-image-2').click()
    })
    act(() => button('Choose models').click())
    act(() => {
      const option = Array.from(container.querySelectorAll<HTMLButtonElement>('button[role="checkbox"]'))
        .find((el) => el.textContent === 'gpt-image-2.6')!
      option.click()
    })
    act(() => Array.from(container.querySelectorAll('button')).find((el) => el.textContent === 'Use 2 models')!.click())
    await act(async () => {
      button('Add to queue').click()
      await vi.waitFor(() => expect(useStore.getState().galleryQueue).toHaveLength(2))
    })

    const saved = (await readGalleryQueue()).jobs.find((job) => job.prompts[0] === 'First comparison prompt')!
    expect(saved.prompts).toEqual(['First comparison prompt', 'Second comparison prompt'])
    expect(saved.request.profile).toBeUndefined()
    expect(saved.request.comparisonTargets?.map(({ profile }) => profile.model)).toEqual(['gpt-image-2', 'gpt-image-2.6'])
    expect(JSON.stringify(saved.request)).not.toContain('apiKey')
    const dispatched = task({
      id: 'already-dispatched', prompt: saved.prompts[0], apiProfileId: 'mock', apiModel: 'gpt-image-2',
      galleryQueueJobId: saved.id, galleryQueuePromptIndex: 0,
    })
    await putTask(dispatched)
    await writeGalleryQueue((queue) => ({
      ...queue, jobs: queue.jobs.map((job) => job.id === saved.id ? { ...job, taskIds: { 0: dispatched.id } } : job),
    }))
    await act(async () => {
      await loadGalleryQueue()
      resumeGalleryQueue()
      blocker.resolve(result())
      await vi.waitFor(() => expect(requests).toHaveBeenCalledTimes(4))
    })
    expect(requests.mock.calls.slice(1).map(([, init]) => {
      const { prompt, model } = JSON.parse(init?.body as string)
      return [prompt, model]
    })).toEqual([
      ['First comparison prompt', 'gpt-image-2.6'],
      ['Second comparison prompt', 'gpt-image-2'],
      ['Second comparison prompt', 'gpt-image-2.6'],
    ])

    const queue = container.querySelector('[aria-label="Job queue"]')!
    act(() => queue.querySelector<HTMLButtonElement>('button')!.click())
    act(() => queue.querySelector<HTMLButtonElement>('li > div > button')!.click())
    const prompts = Array.from(queue.querySelectorAll('p[data-selectable-text]'))
    expect(prompts.map((el) => el.parentElement?.querySelectorAll('button').length)).toEqual([2, 2])
    act(() => prompts[1].parentElement!.querySelector<HTMLButtonElement>('button')!.click())
    const opened = useStore.getState().tasks.find((item) => item.id === useStore.getState().detailTaskId)
    expect(opened).toMatchObject({ prompt: 'Second comparison prompt', apiModel: 'gpt-image-2' })

    await act(async () => {
      last.resolve(result())
      await vi.waitFor(() => expect(useStore.getState().galleryQueue).toHaveLength(0))
    })
  })

  it('deletes a waiting job from the saved queue and skips it during execution', async ({ onTestFinished }) => {
    const { container } = await setup(onTestFinished)
    const first = deferred<Response>()
    const requests = vi.fn<typeof globalThis.fetch>()
      .mockReturnValueOnce(first.promise)
      .mockImplementation(async () => result())
    vi.stubGlobal('fetch', requests)

    for (const [idx, prompt] of ['First generation', 'Delete this job', 'Keep this job'].entries()) {
      act(() => useStore.getState().setPrompt(prompt))
      await act(async () => {
        container.querySelector<HTMLButtonElement>(idx ? 'button[aria-label="Add to queue"]' : 'button[aria-label="Generate image"]')!.click()
        await vi.waitFor(() => expect(useStore.getState().galleryQueue).toHaveLength(idx + 1))
      })
    }
    await act(async () => vi.waitFor(() => expect(requests).toHaveBeenCalledOnce()))

    const queue = container.querySelector('[aria-label="Job queue"]')!
    act(() => queue.querySelector<HTMLButtonElement>('button')!.click())
    const rows = () => Array.from(queue.querySelectorAll('li'))
    const deleteSelector = 'button[aria-label="Delete queued job"]'
    expect(rows()[0].querySelector(deleteSelector)).toBeNull()
    await act(async () => {
      await deleteGalleryJob(useStore.getState().galleryQueue[0].id)
    })
    expect(useStore.getState().galleryQueue).toHaveLength(3)

    await act(async () => {
      rows()[1].querySelector<HTMLButtonElement>(deleteSelector)!.click()
      await vi.waitFor(() => expect(useStore.getState().galleryQueue).toHaveLength(2))
    })
    expect(queue.textContent).not.toContain('Delete this job')
    expect(rows()[1].querySelector(deleteSelector)).not.toBeNull()
    expect((await readGalleryQueue()).jobs.map((job) => job.prompts[0])).toEqual(['First generation', 'Keep this job'])

    await act(async () => {
      first.resolve(result())
      await vi.waitFor(() => expect(useStore.getState().galleryQueue).toHaveLength(0))
    })
    expect(requests.mock.calls.map(([, init]) => JSON.parse(init?.body as string).prompt)).toEqual(['First generation', 'Keep this job'])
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
