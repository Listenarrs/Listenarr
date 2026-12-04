/*
 * Listenarr - Audiobook Management System
 * Copyright (C) 2024-2026 Listenarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published
 * by the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program. If not, see <https://www.gnu.org/licenses/>.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { nextTick } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import DownloadClientFormModal from '@/components/domain/download/DownloadClientFormModal.vue'

import * as api from '@/services/api'
import definitions from './fixtures/download-client-definitions.json'
import type { DownloadClientDefinition } from '@/types'

describe('DownloadClientFormModal', () => {
  beforeEach(() => {
    vi.spyOn(api, 'getDownloadClientDefinitions').mockResolvedValue(
      definitions as DownloadClientDefinition[],
    )
    vi.spyOn(api, 'getRemotePathMappings').mockResolvedValue([])
  })

  it.each([
    ['qbittorrent', ['username', 'password']],
    ['transmission', ['username', 'password']],
    ['deluge', ['password']],
    ['sabnzbd', ['apiKey']],
    ['nzbget', ['username', 'password']],
  ] as const)('shows only the authentication fields used by %s', async (type, expected) => {
    const wrapper = mount(DownloadClientFormModal, {
      global: { plugins: [createPinia()] },
      props: { visible: true, editingClient: null },
    })
    await flushPromises()
    await wrapper.find('#type').setValue(type)
    for (const key of ['username', 'password', 'apiKey']) {
      expect(wrapper.find(`#${key}`).exists()).toBe(expected.some((field) => field === key))
    }
    wrapper.unmount()
  })

  it.each(['qbittorrent', 'transmission', 'deluge'])(
    'groups common and schema fields once for %s without changing saved values',
    async (type) => {
      const pinia = createPinia()
      const { useConfigurationStore } = await import('@/stores/configuration')
      const save = vi.fn(async (config: import('@/types').DownloadClientConfiguration) => {
        void config
      })
      useConfigurationStore(pinia).saveDownloadClientConfiguration = save
      const wrapper = mount(DownloadClientFormModal, {
        global: { plugins: [pinia] },
        props: {
          visible: true,
          editingClient: {
            id: 'grouped-client',
            name: 'Grouped client',
            type,
            host: 'client.local',
            port: 8080,
            username: 'fixture',
            password: 'saved-secret',
            useSSL: false,
            isEnabled: true,
            downloadPath: '/downloads',
            removeCompletedDownloads: 'none',
            settings: { category: 'listenarr' },
          },
        },
      })
      await flushPromises()
      const sections = wrapper.findAll('.form-section')
      const basic = sections.filter((section) => section.find('h3').text() === 'Basic')
      const completed = sections.filter(
        (section) => section.find('h3').text() === 'Completed Download Handling',
      )
      expect(basic).toHaveLength(1)
      expect(completed).toHaveLength(1)
      expect(basic[0]!.find('#host').exists()).toBe(true)
      expect(basic[0]!.find('#urlBase').exists()).toBe(true)
      expect(wrapper.findAll('#urlBase')).toHaveLength(1)
      expect(completed[0]!.find('#removeCompletedDownloads').exists()).toBe(true)
      await wrapper.find('#urlBase').setValue('/proxy')
      await wrapper.find('#removeCompletedDownloads').setValue('remove')
      expect(completed[0]!.find('#postImportCategory').exists()).toBe(type === 'deluge')
      expect(wrapper.findAll('#postImportCategory')).toHaveLength(type === 'deluge' ? 1 : 0)
      if (type === 'deluge') await wrapper.find('#postImportCategory').setValue(' imported ')
      await wrapper.find('form').trigger('submit')
      await flushPromises()
      expect(save).toHaveBeenCalledTimes(1)
      expect(save.mock.calls[0]![0]).toMatchObject({
        type,
        username: 'fixture',
        password: 'saved-secret',
        downloadPath: '/downloads',
        removeCompletedDownloads: 'remove',
        settings: { urlBase: '/proxy', category: 'listenarr' },
      })
      expect(save.mock.calls[0]![0].settings.postImportCategory).toBe(
        type === 'deluge' ? 'imported' : undefined,
      )
      wrapper.unmount()
    },
  )

  it.each([
    [' true ', true],
    ['\tTRUE\t', true],
    [' false ', false],
    ['\tFALSE\t', false],
  ] as const)(
    'preserves backend-valid padded boolean %j when editing qBittorrent',
    async (stored, expected) => {
      const pinia = createPinia()
      const { useConfigurationStore } = await import('@/stores/configuration')
      const save = vi.fn(async (config: import('@/types').DownloadClientConfiguration) => {
        void config
      })
      useConfigurationStore(pinia).saveDownloadClientConfiguration = save
      const wrapper = mount(DownloadClientFormModal, {
        global: { plugins: [pinia] },
        props: {
          visible: true,
          editingClient: {
            id: 'legacy-qbittorrent',
            name: 'qBittorrent',
            type: 'qbittorrent',
            host: 'client.local',
            port: 8080,
            username: '',
            password: '',
            useSSL: false,
            isEnabled: true,
            downloadPath: '',
            removeCompletedDownloads: 'none',
            // The backend and torrent planner accept serialized boolean strings with whitespace.
            settings: {
              sequentialOrder: stored,
            } as unknown as import('@/types').DownloadClientSettings,
          },
        },
      })
      await flushPromises()
      const sequential = wrapper
        .findAll('label.input-checkbox')
        .find((label) => label.text().includes('Sequential Order'))!
        .find('input')
      expect((sequential.element as HTMLInputElement).checked).toBe(expected)
      await wrapper.find('form').trigger('submit')
      await flushPromises()
      expect(save).toHaveBeenCalledTimes(1)
      expect(save.mock.calls[0]![0].settings.sequentialOrder).toBe(expected)
      wrapper.unmount()
    },
  )

  it('configures and reopens a newly registered identifier using only its schema', async () => {
    const future: DownloadClientDefinition = {
      id: 'future-client',
      displayName: 'Future Client',
      protocols: ['Torrent'],
      defaultPort: 1234,
      selectionOrder: 100,
      portHelp: 'Future RPC port',
      settingsFields: [
        {
          key: 'credential',
          label: 'Credential',
          group: 'Authentication',
          type: 'password',
          defaultValue: null,
          location: 'settings',
          required: true,
          help: '',
          placeholder: '',
          options: null,
        },
        {
          key: 'paused',
          label: 'Add paused',
          group: 'Advanced Settings',
          type: 'boolean',
          defaultValue: false,
          location: 'settings',
          required: false,
          help: '',
          placeholder: '',
          options: null,
        },
      ],
    }
    for (const [key, label, group] of [
      ['endpointSuffix', 'Endpoint suffix', 'Basic'],
      ['finishedLabel', 'Finished label', 'Completed Download Handling'],
    ]) {
      future.settingsFields.push({
        ...future.settingsFields[0]!,
        key: key!,
        label: label!,
        group: group!,
        type: 'text',
        required: false,
        defaultValue: '',
      })
    }
    vi.mocked(api.getDownloadClientDefinitions).mockResolvedValue([future])
    const pinia = createPinia()
    const { useConfigurationStore } = await import('@/stores/configuration')
    const save = vi.fn(async (config: import('@/types').DownloadClientConfiguration) => {
      void config
    })
    useConfigurationStore(pinia).saveDownloadClientConfiguration = save
    const wrapper = mount(DownloadClientFormModal, {
      global: { plugins: [pinia] },
      props: { visible: true, editingClient: null },
    })
    await flushPromises()
    expect(wrapper.find('#type option').text()).toBe('Future Client')
    expect((wrapper.find('#port').element as HTMLInputElement).value).toBe('1234')
    await wrapper.find('#name').setValue('Future')
    await wrapper.find('#host').setValue('future.local')
    await wrapper.find('#endpointSuffix').setValue('/rpc')
    await wrapper.find('#finishedLabel').setValue(' done ')
    const sections = wrapper.findAll('.form-section')
    for (const [title, key] of [
      ['Basic', 'endpointSuffix'],
      ['Completed Download Handling', 'finishedLabel'],
    ]) {
      const group = sections.filter((section) => section.find('h3').text() === title)
      expect(group).toHaveLength(1)
      expect(group[0]!.find(`#${key}`).exists()).toBe(true)
    }
    const credential = wrapper.findComponent({ name: 'PasswordInput' })
    await credential.vm.$emit('update:modelValue', 'test-secret')
    const paused = wrapper
      .findAll('label.input-checkbox')
      .find((label) => label.text().includes('Add paused'))!
      .find('input')
    await paused.setValue(true)
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    const saved = save.mock.calls[0]![0]
    expect(saved.type).toBe(future.id)
    expect(saved.settings).toMatchObject({
      credential: 'test-secret',
      paused: true,
      endpointSuffix: '/rpc',
      finishedLabel: ' done ',
    })
    await wrapper.setProps({
      editingClient: {
        ...saved,
        settings: { ...saved.settings, unknownSavedOption: ' retained ' },
      },
    })
    expect(wrapper.findComponent({ name: 'PasswordInput' }).props('modelValue')).toBe('test-secret')
    expect((wrapper.find('#endpointSuffix').element as HTMLInputElement).value).toBe('/rpc')
    expect((wrapper.find('#finishedLabel').element as HTMLInputElement).value).toBe(' done ')
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(save.mock.calls[1]![0].settings.unknownSavedOption).toBe(' retained ')
    wrapper.unmount()
  })

  it('disables saving after a catalog failure and retries when reopened', async () => {
    vi.mocked(api.getDownloadClientDefinitions).mockRejectedValueOnce(new Error('offline'))
    const wrapper = mount(DownloadClientFormModal, {
      global: { plugins: [createPinia()] },
      props: { visible: true, editingClient: null },
    })
    await flushPromises()
    expect(wrapper.find('[role="alert"]').exists()).toBe(true)
    expect(wrapper.find('button.btn-primary').attributes('disabled')).toBeDefined()
    await wrapper.setProps({ visible: false })
    await wrapper.setProps({ visible: true })
    await flushPromises()
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    expect(wrapper.find('#type option').exists()).toBe(true)
    wrapper.unmount()
  })
  describe('Deluge settings', () => {
    const mountDeluge = async (settings: import('@/types').DownloadClientSettings = {}) => {
      const pinia = createPinia()
      const { useConfigurationStore } = await import('@/stores/configuration')
      const save = vi.fn(async (config: import('@/types').DownloadClientConfiguration) => {
        void config
      })
      useConfigurationStore(pinia).saveDownloadClientConfiguration = save
      const wrapper = mount(DownloadClientFormModal, {
        global: { plugins: [pinia] },
        props: {
          visible: true,
          editingClient: {
            id: 'deluge-settings',
            name: 'Deluge',
            type: 'deluge',
            host: 'deluge.local',
            port: 8112,
            useSSL: false,
            isEnabled: true,
            downloadPath: '/downloads',
            settings: { category: 'listenarr', ...settings },
          },
        },
      })
      await flushPromises()
      const paused = () =>
        wrapper
          .findAll('label.input-checkbox')
          .find((label) => label.text().includes('Add paused'))!
          .find('input')
      const submit = async () => {
        await wrapper.find('form').trigger('submit')
        await flushPromises()
        expect(save).toHaveBeenCalledTimes(1)
        return save.mock.calls[0]![0]
      }
      return { wrapper, paused, submit }
    }

    it('keeps an existing client without a category unfiltered', async () => {
      const { wrapper, submit } = await mountDeluge({ category: undefined })
      expect((wrapper.find('#category').element as HTMLInputElement).value).toBe('')
      expect((await submit()).settings).not.toHaveProperty('category')
      wrapper.unmount()
    })

    it('tests, saves and reopens paused additions and the post-import label', async () => {
      const api = await import('@/services/api')
      const test = vi.spyOn(api, 'testDownloadClient').mockResolvedValue({ success: true })
      const first = await mountDeluge()
      expect((first.paused().element as HTMLInputElement).checked).toBe(false)
      expect((first.wrapper.find('#postImportCategory').element as HTMLInputElement).value).toBe('')
      await first.paused().setValue(true)
      await first.wrapper.find('#postImportCategory').setValue(' listenarr-imported ')
      await first.wrapper.find('button.btn-info').trigger('click')
      await flushPromises()
      expect(test).toHaveBeenCalledWith(
        expect.objectContaining({
          settings: expect.objectContaining({
            addPaused: true,
            postImportCategory: 'listenarr-imported',
          }),
        }),
      )
      const saved = await first.submit()
      expect(saved.settings).toMatchObject({
        addPaused: true,
        postImportCategory: 'listenarr-imported',
        category: 'listenarr',
      })
      first.wrapper.unmount()
      const reopened = await mountDeluge(saved.settings)
      expect((reopened.paused().element as HTMLInputElement).checked).toBe(true)
      expect((reopened.wrapper.find('#postImportCategory').element as HTMLInputElement).value).toBe(
        'listenarr-imported',
      )
      expect((await reopened.submit()).settings).toMatchObject(saved.settings)
      reopened.wrapper.unmount()
      test.mockRestore()
    })

    it('allows disabling paused additions and clearing the post-import label', async () => {
      const { wrapper, paused, submit } = await mountDeluge({
        addPaused: true,
        postImportCategory: 'imported',
      })
      await paused().setValue(false)
      await wrapper.find('#postImportCategory').setValue('   ')
      const saved = await submit()
      expect(saved.settings.addPaused).toBe(false)
      expect(saved.settings).not.toHaveProperty('postImportCategory')
      expect(saved.settings.category).toBe('listenarr')
      wrapper.unmount()
    })

    it('does not send Deluge settings when the client type changes', async () => {
      const { wrapper, submit } = await mountDeluge({
        addPaused: true,
        postImportCategory: 'imported',
      })
      await wrapper.find('#type').setValue('transmission')
      expect(wrapper.find('#postImportCategory').exists()).toBe(false)
      expect(wrapper.text()).not.toContain('Add paused')
      const saved = await submit()
      expect(saved.settings).not.toHaveProperty('addPaused')
      expect(saved.settings).not.toHaveProperty('postImportCategory')
      wrapper.unmount()
    })
  })

  it('configures Deluge with its Web port, label guidance and reverse proxy prefix', async () => {
    const api = await import('@/services/api')
    const test = vi.spyOn(api, 'testDownloadClient').mockResolvedValue({
      success: true,
      message: 'Connected',
    })
    const wrapper = mount(DownloadClientFormModal, {
      global: { plugins: [createPinia()] },
      props: { visible: true, editingClient: null },
    })
    await flushPromises()
    await wrapper.find('#type').setValue('deluge')
    expect((wrapper.find('#port').element as HTMLInputElement).value).toBe('8112')
    expect((wrapper.find('#category').element as HTMLInputElement).value).toBe('listenarr')
    expect(wrapper.text()).toContain('Label plugin')
    await wrapper.find('#urlBase').setValue('/deluge')
    await wrapper.find('#host').setValue('deluge.local')
    await wrapper.find('button.btn-info').trigger('click')
    expect(test).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'deluge',
        port: 8112,
        settings: expect.objectContaining({ urlBase: '/deluge', category: 'listenarr' }),
      }),
    )
    wrapper.unmount()
    test.mockRestore()
  })

  it('renders password input for qbittorrent', async () => {
    const wrapper = mount(DownloadClientFormModal, {
      global: { plugins: [createPinia()] },
      props: { visible: true, editingClient: null },
    })
    await flushPromises()

    // Provide an editingClient prop to initialize formData for qbittorrent
    await wrapper.setProps({
      editingClient: {
        id: '1',
        name: 'qbt',
        type: 'qbittorrent',
        host: 'qbittorrent.local',
        port: 8080,
        isEnabled: true,
        useSSL: false,
        downloadPath: '',
        username: '',
        password: '',
        settings: {},
      },
    })
    await wrapper.vm.$nextTick()

    const passwordComponent = wrapper.findComponent({ name: 'PasswordInput' })
    expect(passwordComponent.exists()).toBe(true)
  })

  it('renders api key input for sabnzbd', async () => {
    const wrapper = mount(DownloadClientFormModal, {
      global: { plugins: [createPinia()] },
      props: { visible: true, editingClient: null },
    })
    await flushPromises()

    await wrapper.setProps({
      editingClient: {
        id: '2',
        name: 'sab',
        type: 'sabnzbd',
        host: 'sab.local',
        port: 8080,
        isEnabled: true,
        useSSL: false,
        downloadPath: '',
        username: '',
        password: '',
        settings: {},
      },
    })
    await wrapper.vm.$nextTick()

    const apiKeyComponent = wrapper.findComponent({ name: 'PasswordInput' })
    expect(apiKeyComponent.exists()).toBe(true)
  })

  it('test button on modal uses current input values and includes ID for existing client fallback', async () => {
    const api = await import('@/services/api')
    ;(api.testDownloadClient as unknown) = vi.fn(async (config: unknown) => ({
      success: true,
      message: 'ok',
      client: config,
    }))

    const wrapper = mount(DownloadClientFormModal, {
      global: { plugins: [createPinia()] },
      props: { visible: true, editingClient: null },
    })
    await flushPromises()

    await wrapper.setProps({
      editingClient: {
        id: '3',
        name: 'qbt',
        type: 'qbittorrent',
        host: 'original.local',
        port: 8080,
        isEnabled: true,
        useSSL: false,
        downloadPath: '',
        username: '',
        settings: {},
        password: 'dbpass',
      },
    })
    await wrapper.vm.$nextTick()

    // change host input to a new value before testing
    const hostInput = wrapper.find('input[id="host"]')
    await hostInput.setValue('http://edited.local/nzbget')

    // click the Test button (use class selector to reliably find the correct button)
    const testButton = wrapper.find('button.btn-info')
    expect(testButton.exists()).toBe(true)
    await testButton.trigger('click')

    expect(api.testDownloadClient as unknown).toHaveBeenCalled()
    const calledWith = (api.testDownloadClient as unknown).mock.calls[0][0]
    expect(calledWith.host).toBe('edited.local')
    // Existing client id should be sent so backend can reuse saved credentials when needed.
    expect(calledWith.id).toBe('3')
  })

  it('modal sends existing client ID when password is cleared so backend can pull saved password', async () => {
    const api = await import('@/services/api')
    ;(api.testDownloadClient as unknown) = vi.fn(async (config: unknown) => ({
      success: true,
      message: 'ok',
      client: config,
    }))

    const wrapper = mount(DownloadClientFormModal, {
      global: { plugins: [createPinia()] },
      props: { visible: true, editingClient: null },
    })
    await flushPromises()

    await wrapper.setProps({
      editingClient: {
        id: '4',
        name: 'qbt',
        type: 'qbittorrent',
        host: 'host.local',
        port: 8080,
        isEnabled: true,
        useSSL: false,
        downloadPath: '',
        username: '',
        settings: {},
        password: 'dbpass',
      },
    })
    await wrapper.vm.$nextTick()

    const passwordComponent = wrapper.findComponent({ name: 'PasswordInput' })
    expect(passwordComponent.exists()).toBe(true)
    // prepopulated value should match DB via v-model prop
    expect(passwordComponent.props('modelValue')).toBe('dbpass')

    // clear the password input by emitting v-model update
    await (passwordComponent.vm as unknown).$emit('update:modelValue', '')
    await nextTick()

    // click Test
    const testButton = wrapper.find('button.btn-info')
    await testButton.trigger('click')

    expect(api.testDownloadClient as unknown).toHaveBeenCalled()
    const calledWith = (api.testDownloadClient as unknown).mock.calls[0][0]
    // We still send an empty password input, but include id so backend can reuse saved credentials.
    expect(calledWith.password).toBe('')
    expect(calledWith.id).toBe('4')
  })

  it('offers only priority values the usenet planners accept', async () => {
    // The values here have to stay in step with DownloadClientPriorityTests on the backend.
    // They were not: the form offered default, last and first, none of which match an arm of
    // the switch in NzbgetRequestPlanner or SabnzbdAddRequestPlanner, so every choice but
    // Default resolved to normal and the control did nothing.
    const wrapper = mount(DownloadClientFormModal, {
      global: { plugins: [createPinia()] },
      props: { visible: true, editingClient: null },
    })
    await flushPromises()

    await wrapper.setProps({
      editingClient: {
        id: '1',
        name: 'sab',
        type: 'sabnzbd',
        host: 'sabnzbd.local',
        port: 8080,
        isEnabled: true,
        useSSL: false,
      } as unknown as import('@/types').DownloadClientConfiguration,
    })
    await nextTick()

    const options = wrapper
      .findAll('#recentPriority option')
      .map((option) => option.attributes('value'))

    expect(options).toEqual(['default', 'low', 'normal', 'high', 'force'])
    expect(options).not.toContain('first')
    expect(options).not.toContain('last')

    wrapper.unmount()
  })

  it('no longer renders the superseded legacy removal checkboxes', async () => {
    // Remove Completed (Legacy) and Remove Failed (Legacy) had no backend reader at all, and
    // the Completed Download Action dropdown above them already covers removing and deleting.
    const wrapper = mount(DownloadClientFormModal, {
      global: { plugins: [createPinia()] },
      props: { visible: true, editingClient: null },
    })
    await flushPromises()

    await wrapper.setProps({
      editingClient: {
        id: '1',
        name: 'sab',
        type: 'sabnzbd',
        host: 'sabnzbd.local',
        port: 8080,
        isEnabled: true,
        useSSL: false,
      } as unknown as import('@/types').DownloadClientConfiguration,
    })
    await nextTick()

    expect(wrapper.text()).not.toContain('Remove Completed (Legacy)')
    expect(wrapper.text()).not.toContain('Remove Failed (Legacy)')
    // The control: the section that replaced them is still there.
    expect(wrapper.find('#removeCompletedDownloads').exists()).toBe(true)

    wrapper.unmount()
  })

  it.each([
    ['last', 'normal'],
    ['first', 'normal'],
    ['high', 'high'],
    ['', 'default'],
  ])('reads a stored priority of %s back as %s', async (stored, expected) => {
    // Every install that ever moved this control off Default has 'last' or 'first' stored,
    // because those are the only other values the old list offered. Neither is in the new list,
    // and a select whose model holds a value none of its options carry renders with
    // selectedIndex -1 and an empty value, so the operator is shown a blank dropdown by the
    // release that fixed the control. Both fell through to normal on the wire before this
    // change, so normal is what preserves their behaviour.
    //
    // The last two rows are the control: a normaliser that simply returned 'normal' would break
    // the stored value that is already valid and the empty one that has always meant Default.
    const wrapper = mount(DownloadClientFormModal, {
      global: { plugins: [createPinia()] },
      props: { visible: true, editingClient: null },
    })
    await flushPromises()

    await wrapper.setProps({
      editingClient: {
        id: '1',
        name: 'sab',
        type: 'sabnzbd',
        host: 'sabnzbd.local',
        port: 8080,
        isEnabled: true,
        useSSL: false,
        settings: stored ? { recentPriority: stored } : {},
      } as unknown as import('@/types').DownloadClientConfiguration,
    })
    await nextTick()

    const select = wrapper.find('#recentPriority').element as HTMLSelectElement
    expect(select.value).toBe(expected)
    expect(select.selectedIndex).toBeGreaterThanOrEqual(0)

    wrapper.unmount()
  })

  it('renders URL Base field for qbittorrent and includes it in the test payload when set', async () => {
    const api = await import('@/services/api')
    ;(api.testDownloadClient as unknown) = vi.fn(async (config: unknown) => ({
      success: true,
      message: 'ok',
      client: config,
    }))

    const wrapper = mount(DownloadClientFormModal, {
      global: { plugins: [createPinia()] },
      props: { visible: true, editingClient: null },
    })
    await flushPromises()

    await wrapper.setProps({
      editingClient: {
        id: '5',
        name: 'qbt',
        type: 'qbittorrent',
        host: 'qbittorrent.local',
        port: 8080,
        isEnabled: true,
        useSSL: false,
        downloadPath: '',
        username: '',
        password: '',
        settings: {},
      },
    })
    await wrapper.vm.$nextTick()

    const urlBaseInput = wrapper.find('input[id="urlBase"]')
    expect(urlBaseInput.exists()).toBe(true)

    await urlBaseInput.setValue('/qbittorrent')

    const testButton = wrapper.find('button.btn-info')
    await testButton.trigger('click')

    expect(api.testDownloadClient as unknown).toHaveBeenCalled()
    const calledWith = (api.testDownloadClient as unknown).mock.calls[0][0]
    expect(calledWith.settings.urlBase).toBe('/qbittorrent')
  })

  describe('URL Base persistence for qbittorrent', () => {
    const storedClient = (settings: Record<string, unknown>) =>
      ({
        id: '6',
        name: 'qbt',
        type: 'qbittorrent',
        host: 'qbittorrent.local',
        port: 8080,
        isEnabled: true,
        useSSL: false,
        downloadPath: '',
        username: '',
        password: '',
        settings,
      }) as unknown as import('@/types').DownloadClientConfiguration

    // Mounts the form with a save spy in place of the store action, so a submit records the
    // configuration the form would persist without calling the API.
    const mountWithSaveSpy = async (
      editingClient: import('@/types').DownloadClientConfiguration,
    ) => {
      const pinia = createPinia()
      const { useConfigurationStore } = await import('@/stores/configuration')
      const store = useConfigurationStore(pinia)
      const save = vi.fn(async (config: import('@/types').DownloadClientConfiguration) => {
        void config
      })
      store.saveDownloadClientConfiguration = save

      const wrapper = mount(DownloadClientFormModal, {
        global: { plugins: [pinia] },
        props: { visible: true, editingClient: null },
      })
      await flushPromises()
      await wrapper.setProps({ editingClient })
      await nextTick()

      const submit = async () => {
        await wrapper.find('form').trigger('submit')
        await nextTick()
        expect(save).toHaveBeenCalledTimes(1)
        return save.mock.calls[0]![0]
      }

      return { wrapper, submit }
    }

    it('saves the entered URL Base and restores it when the saved client is reopened', async () => {
      const first = await mountWithSaveSpy(storedClient({}))
      await first.wrapper.find('input[id="urlBase"]').setValue('/qbittorrent')
      const saved = await first.submit()

      expect(saved.id).toBe('6')
      expect(saved.settings.urlBase).toBe('/qbittorrent')
      first.wrapper.unmount()

      // Reopen the form on exactly what was saved, the way the settings list hands a stored
      // client back, so the round trip is the thing under test and not a hand-written fixture.
      const reopened = await mountWithSaveSpy(saved)
      const input = reopened.wrapper.find('input[id="urlBase"]').element as HTMLInputElement
      expect(input.value).toBe('/qbittorrent')

      // Saving again without touching the field must not lose it.
      const resaved = await reopened.submit()
      expect(resaved.settings.urlBase).toBe('/qbittorrent')
      reopened.wrapper.unmount()
    })

    it('removes URL Base from the saved settings when the field is cleared', async () => {
      const { wrapper, submit } = await mountWithSaveSpy(
        storedClient({ urlBase: '/qbittorrent', category: ' listenarr ' }),
      )

      const input = wrapper.find('input[id="urlBase"]')
      expect((input.element as HTMLInputElement).value).toBe('/qbittorrent')
      await input.setValue('')
      const saved = await submit()

      // Removed outright, not saved as an empty string: an empty prefix and no prefix must not
      // be two different stored states.
      expect(saved.settings).not.toHaveProperty('urlBase')
      // The control: clearing one setting leaves the others alone.
      expect(saved.settings.category).toBe(' listenarr ')
      wrapper.unmount()
    })
  })
})
