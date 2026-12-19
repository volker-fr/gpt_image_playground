// @vitest-environment jsdom

import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { DEFAULT_PARAMS } from '../../types'
import { getLanguageMode, setLanguageMode } from '../../lib/i18n'
import { DEFAULT_SYNC_CONFIG, getSyncScopeKey } from '../../lib/syncConfig'
import { useSyncStatus } from '../../lib/syncStateStorage'
import { useStore } from '../../store'
import SyncSettingsTab from './SyncSettingsTab'

it('shows selectable blocker IDs and opens local owners only for enabled task sync on the matching target', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const languageMode = getLanguageMode()
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const onClose = vi.fn()
  const imageId = '4871c863c401b5c6ca913229c40a02cba70a2466553184cec3ac44e0c79967df'
  const syncConfig = { ...DEFAULT_SYNC_CONFIG, enabled: true }
  const warning = () => container.querySelector('[role="status"]')

  try {
    setLanguageMode('en')
    useStore.setState({
      appMode: 'agent',
      tasks: [{
        id: 'task-1',
        prompt: 'private prompt',
        params: DEFAULT_PARAMS,
        inputImageIds: [imageId],
        outputImages: [],
        status: 'done',
        error: null,
        createdAt: 1,
        finishedAt: 2,
        elapsed: 1,
      }],
      agentConversations: [{
        id: 'conversation-1',
        title: 'private title',
        rounds: [],
        messages: [],
        createdAt: 1,
        updatedAt: 2,
      }],
      syncConfig,
    })
    useSyncStatus.setState({
      missingLocalImages: {
        scopeKey: getSyncScopeKey(syncConfig),
        images: [{ imageId, owners: [{ type: 'task', id: 'task-1' }, { type: 'conversation', id: 'conversation-1' }] }],
      },
    })
    act(() => root.render(<SyncSettingsTab onReloadSettings={vi.fn()} onClose={onClose} />))

    expect(warning()?.textContent).toContain('Missing local images stopped sync')
    expect(warning()?.querySelector('code')?.textContent).toBe(imageId)
    expect(warning()?.querySelector('code')?.closest('[data-selectable-text]')).toBe(warning())
    const buttons = warning()!.querySelectorAll('button')
    act(() => buttons[0].click())
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(useStore.getState().detailTaskId).toBe('task-1')
    act(() => buttons[1].click())
    expect(onClose).toHaveBeenCalledTimes(2)
    expect(useStore.getState().activeAgentConversationId).toBe('conversation-1')

    act(() => useStore.getState().togglePrivacyMode())
    expect(warning()?.textContent).toContain('Record details are hidden in privacy mode')
    expect(warning()?.querySelector('code, button')).toBeNull()
    expect(warning()?.textContent).not.toMatch(/private prompt|private title/)
    act(() => useStore.getState().togglePrivacyMode())

    for (const config of [
      { ...syncConfig, enabled: false },
      { ...syncConfig, syncTasks: false },
      { ...syncConfig, s3: { ...syncConfig.s3, prefix: 'another-target' } },
    ]) {
      act(() => useStore.setState({ syncConfig: config }))
      expect(warning()).toBeNull()
    }
  } finally {
    act(() => root.unmount())
    container.remove()
    useStore.setState(useStore.getInitialState())
    useSyncStatus.setState(useSyncStatus.getInitialState())
    setLanguageMode(languageMode)
    vi.unstubAllGlobals()
  }
})
