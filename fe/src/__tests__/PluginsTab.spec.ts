/*
 * Listenarr - Audiobook Management System
 * Copyright (C) 2024-2026 Listenarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published
 * by the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import PluginsTab from '@/views/settings/PluginsTab.vue'
import { apiService } from '@/services/api'
import { showConfirm } from '@/composables/confirmService'

vi.mock('@/services/api', () => ({
  apiService: { pluginRequest: vi.fn(), ensureAntiforgeryForCurrentAuth: vi.fn() },
}))
vi.mock('@/composables/confirmService', () => ({ showConfirm: vi.fn() }))

const repository = 'https://catalog.example/index.json'
const offer = {
  id: 'demo',
  name: 'Example',
  version: '1.0.0',
  status: 'update',
  availableVersion: '1.1.0',
  repository,
}

const local = { id: 'demo', name: 'Example', version: '1.0.0', status: 'installed' }

function pendingCatalog() {
  let resolve!: (offers: (typeof offer)[]) => void
  const promise = new Promise<(typeof offer)[]>((complete) => {
    resolve = complete
  })
  return { promise, resolve }
}

function validationError(message: string, status = 400, code = 'plugin_validation') {
  return Object.assign(new Error(`API error: ${status}`), {
    status,
    body: JSON.stringify({ code, message }),
  })
}

describe('Plugins settings', () => {
  beforeEach(() => {
    vi.mocked(apiService.pluginRequest)
      .mockReset()
      .mockResolvedValueOnce([repository])
      .mockResolvedValueOnce([local])
      .mockResolvedValueOnce([offer])
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.clearAllMocks()
  })

  it('sends the confirmed release and stops probing the old host when unmounted', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    vi.mocked(showConfirm).mockResolvedValue(true)
    vi.mocked(apiService.pluginRequest).mockResolvedValueOnce({
      restarting: true,
      instanceId: 'old',
    })
    const fetch = vi.fn(async () =>
      Response.json([], { headers: { 'X-Listenarr-Instance': 'old' } }),
    )
    vi.stubGlobal('fetch', fetch)
    const wrapper = mount(PluginsTab)
    await flushPromises()
    await wrapper.get('.plugin .btn-primary').trigger('click')
    await flushPromises()
    expect(showConfirm).toHaveBeenCalledWith(
      expect.stringContaining(repository),
      'Update plugin',
      expect.anything(),
    )
    expect(apiService.ensureAntiforgeryForCurrentAuth).toHaveBeenCalledOnce()
    expect(apiService.pluginRequest).toHaveBeenLastCalledWith(
      '/plugins/install',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ id: 'demo', repository, version: '1.1.0' }),
      }),
    )
    await vi.advanceTimersByTimeAsync(4000)
    expect(fetch).toHaveBeenCalledTimes(4)
    expect(wrapper.get('[role="status"]').text()).toContain('Reconnecting')
    wrapper.unmount()
    await vi.advanceTimersByTimeAsync(3000)
    expect(fetch).toHaveBeenCalledTimes(4)
  })

  it('removes a local package without waiting for a stalled remote catalog', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const pending = pendingCatalog()
    vi.mocked(apiService.pluginRequest)
      .mockReset()
      .mockResolvedValueOnce([repository])
      .mockResolvedValueOnce([local])
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce({ restarting: true, instanceId: 'old' })
    vi.mocked(showConfirm).mockResolvedValue(true)
    const wrapper = mount(PluginsTab)
    await flushPromises()
    expect(apiService.pluginRequest).toHaveBeenNthCalledWith(
      2,
      '/plugins?installedOnly=true',
      expect.anything(),
    )
    expect(apiService.pluginRequest).toHaveBeenNthCalledWith(3, '/plugins', expect.anything())
    const request = vi.mocked(apiService.pluginRequest).mock.calls[2]?.[1]?.signal
    expect(request?.aborted).toBe(false)
    expect(wrapper.text()).toContain('Checking repositories')
    const remove = wrapper.get('.plugin .btn-danger')
    expect(remove.attributes('disabled')).toBeUndefined()
    await remove.trigger('click')
    await flushPromises()
    expect(apiService.pluginRequest).toHaveBeenLastCalledWith(
      '/plugins/demo',
      expect.objectContaining({ method: 'DELETE' }),
    )
    expect(request?.aborted).toBe(true)
    pending.resolve([offer])
    await flushPromises()
    expect(wrapper.find('.plugin .btn-primary').exists()).toBe(false)
    expect(wrapper.text()).toContain('Reconnecting')
    wrapper.unmount()
  })

  it('ignores a previous catalog response after an administrator refreshes', async () => {
    const pending = pendingCatalog()
    vi.mocked(apiService.pluginRequest)
      .mockReset()
      .mockResolvedValueOnce([repository])
      .mockResolvedValueOnce([local])
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce([repository])
      .mockResolvedValueOnce([local])
      .mockResolvedValueOnce([{ ...offer, availableVersion: '1.2.0' }])
    const wrapper = mount(PluginsTab)
    await flushPromises()
    const previous = vi.mocked(apiService.pluginRequest).mock.calls[2]?.[1]?.signal
    await wrapper.get('.section-header button').trigger('click')
    await flushPromises()
    expect(previous?.aborted).toBe(true)
    pending.resolve([offer])
    await flushPromises()
    expect(wrapper.text()).toContain('v1.2.0')
    expect(wrapper.text()).not.toContain('v1.1.0')
    wrapper.unmount()
  })

  it('keeps local inventory visible when the catalog request fails', async () => {
    vi.mocked(apiService.pluginRequest)
      .mockReset()
      .mockResolvedValueOnce([repository])
      .mockResolvedValueOnce([local])
      .mockRejectedValueOnce(new Error('proxy timeout'))
    const wrapper = mount(PluginsTab)
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('Could not refresh the plugin catalog')
    expect(wrapper.get('.plugin .btn-danger').attributes('disabled')).toBeUndefined()
    expect(wrapper.text()).toContain('Example')
    wrapper.unmount()
  })

  it('keeps installed packages removable when the repository configuration fails', async () => {
    const reason =
      'Cannot read the plugin repository list. Check config/plugin-repositories.json and its permissions.'
    vi.mocked(apiService.pluginRequest)
      .mockReset()
      .mockRejectedValueOnce(validationError(reason))
      .mockResolvedValueOnce([{ ...offer, status: 'installed', repository: null }])
      .mockRejectedValueOnce(validationError('Plugin is not installed.'))
      .mockResolvedValueOnce([repository])
      .mockResolvedValueOnce([local])
      .mockResolvedValueOnce([offer])
    vi.mocked(showConfirm).mockResolvedValue(true)
    const wrapper = mount(PluginsTab)
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toBe(reason)
    expect(wrapper.get('input').attributes('disabled')).toBeDefined()
    expect(wrapper.text()).not.toContain('No repositories added yet.')
    expect(wrapper.text()).toContain('Example')
    await wrapper.get('.plugin .btn-danger').trigger('click')
    await flushPromises()
    expect(apiService.pluginRequest).toHaveBeenLastCalledWith(
      '/plugins/demo',
      expect.objectContaining({ method: 'DELETE' }),
    )
    expect(wrapper.text()).toContain('Plugin is not installed.')
    await wrapper.get('.section-header button').trigger('click')
    await flushPromises()
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    expect(wrapper.get('input').attributes('disabled')).toBeUndefined()
    expect(wrapper.text()).toContain(repository)
    wrapper.unmount()
  })

  it('displays the host recovery instruction when an update cannot proceed', async () => {
    const reason = 'A previous package needs administrator recovery.'
    vi.mocked(showConfirm).mockResolvedValue(true)
    vi.mocked(apiService.pluginRequest).mockRejectedValueOnce(validationError(reason))
    const wrapper = mount(PluginsTab)
    await flushPromises()
    await wrapper.get('.plugin .btn-primary').trigger('click')
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toBe(reason)
    expect(wrapper.find('[role="status"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('shows repository validation messages and keeps other server details private', async () => {
    vi.mocked(apiService.pluginRequest)
      .mockRejectedValueOnce(validationError('Invalid plugin index.'))
      .mockRejectedValueOnce(validationError('private details', 500))
      .mockRejectedValueOnce(validationError('unrelated details', 400, 'other'))
    const wrapper = mount(PluginsTab)
    await flushPromises()
    await wrapper.get('input').setValue('https://catalog.example/missing.json')
    const add = wrapper.get('.add-repo .btn-primary')
    await add.trigger('click')
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toBe('Invalid plugin index.')
    for (let attempt = 0; attempt < 2; attempt++) {
      await add.trigger('click')
      await flushPromises()
      expect(wrapper.get('[role="alert"]').text()).toContain('Could not add the repository.')
      expect(wrapper.text()).not.toContain('details')
    }
    wrapper.unmount()
  })

  it('reloads once after a successful probe identifies a different instance', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const reload = vi.fn()
    vi.stubGlobal('location', { origin: window.location.origin, reload })
    vi.mocked(showConfirm).mockResolvedValue(true)
    vi.mocked(apiService.pluginRequest).mockResolvedValueOnce({
      restarting: true,
      instanceId: 'old',
    })
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json([], { headers: { 'X-Listenarr-Instance': 'old' } }))
      .mockResolvedValueOnce(
        Response.json([], { status: 503, headers: { 'X-Listenarr-Instance': 'new' } }),
      )
      .mockResolvedValueOnce(Response.json([], { headers: { 'X-Listenarr-Instance': 'new' } }))
    vi.stubGlobal('fetch', fetch)
    const wrapper = mount(PluginsTab)
    await flushPromises()
    await wrapper.get('.plugin .btn-primary').trigger('click')
    await flushPromises()
    await vi.advanceTimersByTimeAsync(2000)
    expect(reload).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(4000)
    expect(reload).toHaveBeenCalledOnce()
    expect(fetch).toHaveBeenCalledTimes(3)
    wrapper.unmount()
  })

  it('times out a stalled restart probe and aborts an in-flight retry on unmount', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    vi.mocked(showConfirm).mockResolvedValue(true)
    vi.mocked(apiService.pluginRequest).mockResolvedValueOnce({
      restarting: true,
      instanceId: 'old',
    })
    const probes: AbortSignal[] = []
    const fetch = vi.fn((_url: string, { signal }: { signal: AbortSignal }) => {
      probes.push(signal)
      return new Promise<Response>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), {
          once: true,
        })
      })
    })
    vi.stubGlobal('fetch', fetch)
    const wrapper = mount(PluginsTab)
    await flushPromises()
    await wrapper.get('.plugin .btn-primary').trigger('click')
    await flushPromises()
    await vi.advanceTimersByTimeAsync(1000)
    expect(probes[0]?.aborted).toBe(false)
    await vi.advanceTimersByTimeAsync(6000)
    expect(probes[0]?.aborted).toBe(true)
    expect(probes[1]?.aborted).toBe(false)
    wrapper.unmount()
    expect(probes[1]?.aborted).toBe(true)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('cancelling removal makes no mutation and leaves the settings usable', async () => {
    vi.mocked(showConfirm).mockResolvedValue(false)
    const wrapper = mount(PluginsTab)
    await flushPromises()
    await wrapper.get('.plugin .btn-danger').trigger('click')
    await flushPromises()
    expect(apiService.pluginRequest).toHaveBeenCalledTimes(3)
    expect(apiService.ensureAntiforgeryForCurrentAuth).not.toHaveBeenCalled()
    expect(wrapper.get('.plugin .btn-danger').attributes('disabled')).toBeUndefined()
    wrapper.unmount()
  })
})
