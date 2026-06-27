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
import { mount } from '@vue/test-utils'
import Checkbox from '@/components/form/Checkbox.vue'

describe('SearchSettingsSection', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  it('emits update:settings for checkboxes and numeric inputs', async () => {
    const { default: SearchSettingsSection } =
      await import('@/components/settings/SearchSettingsSection.vue')
    const wrapper = mount(SearchSettingsSection, {
      props: { settings: { enableOpenLibrarySearch: false } },
      global: { components: { Checkbox } },
    })

    const checks = wrapper.findAll('input[type="checkbox"]')
    await checks[0].setValue(true)
    const last =
      wrapper.emitted()['update:settings']![wrapper.emitted()['update:settings']!.length - 1][0]
    expect(last.enableOpenLibrarySearch).toBe(true)
  })

  it('shows the default and preserves other settings when opting out of mirror rotation', async () => {
    const { default: SearchSettingsSection } =
      await import('@/components/settings/SearchSettingsSection.vue')
    const settings = {
      version: 12,
      defaultSearchLanguage: 'english',
      indexerMirrorOverridesJson: '{}',
    }
    const wrapper = mount(SearchSettingsSection, { props: { settings } })
    const card = wrapper.findAll('input[type="checkbox"]')[1]
    expect((card.element as HTMLInputElement).checked).toBe(true)
    await card.setValue(false)
    const updated = { ...settings, enableIndexerDomainRotation: false }
    expect(wrapper.emitted('update:settings')).toEqual([[updated]])
    await wrapper.setProps({ settings: updated })
    expect((card.element as HTMLInputElement).checked).toBe(false)
    await card.setValue(true)
    expect(wrapper.emitted('update:settings')?.[1]).toEqual([
      { ...settings, enableIndexerDomainRotation: true },
    ])
  })
})
