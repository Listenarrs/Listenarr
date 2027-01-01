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
import { describe, expect, it } from 'vitest'
import {
  canceledFrom,
  isOwnChange,
  isStarterTab,
  scanTag,
} from '@/utils/libraryImportScanJobActors'

const own = { browserId: 'browser-own', sessionId: 'tab-own' }
const ownOtherTab = { browserId: 'browser-own', sessionId: 'tab-other' }
const anotherBrowser = { browserId: 'browser-other', sessionId: 'tab-x' }

describe('who a scan belongs to, from the ids the server records', () => {
  describe('the tag', () => {
    it('is "This browser" when the scan was started by this browser, from any of its tabs', () => {
      expect(scanTag({ origin: own, joinedBy: [] }, own)).toBe('This browser')
      expect(scanTag({ origin: ownOtherTab, joinedBy: [] }, own)).toBe('This browser')
    })

    it('is "Joined" when this browser is among those whose start joined the scan', () => {
      expect(scanTag({ origin: anotherBrowser, joinedBy: [ownOtherTab] }, own)).toBe('Joined')
    })

    it('is "Another browser" otherwise, and when the server records no origin', () => {
      expect(scanTag({ origin: anotherBrowser, joinedBy: [] }, own)).toBe('Another browser')
      expect(scanTag({ origin: null, joinedBy: [] }, own)).toBe('Another browser')
    })

    it('keeps "This browser" when its own tab also joined the scan it started', () => {
      expect(scanTag({ origin: own, joinedBy: [ownOtherTab] }, own)).toBe('This browser')
    })
  })

  describe('a change of the tab itself', () => {
    it('is one the tab triggered: it already shows it, so no reveal', () => {
      expect(isOwnChange(own, own)).toBe(true)
    })

    it('is not one of another tab, another browser or the server', () => {
      expect(isOwnChange(ownOtherTab, own)).toBe(false)
      expect(isOwnChange(anotherBrowser, own)).toBe(false)
      expect(isOwnChange(null, own)).toBe(false)
    })
  })

  describe('who canceled', () => {
    it('is another browser when the cancel came from one', () => {
      expect(canceledFrom(anotherBrowser, own)).toBe('another browser')
    })

    it('is another tab when it came from this browser, from another tab', () => {
      expect(canceledFrom(ownOtherTab, own)).toBe('another tab')
    })

    it('says nothing extra for this tab own cancel, nor for a change nobody triggered', () => {
      expect(canceledFrom(own, own)).toBeNull()
      expect(canceledFrom(null, own)).toBeNull()
    })
  })

  describe('the tab that started or joined the scan', () => {
    it('is the one whose tab id started it or joined it: the only one that shows the one-off toasts', () => {
      expect(isStarterTab({ origin: own, joinedBy: [] }, own)).toBe(true)
      expect(isStarterTab({ origin: anotherBrowser, joinedBy: [own] }, own)).toBe(true)
    })

    it('is not another tab of the same browser, nor another browser', () => {
      expect(isStarterTab({ origin: ownOtherTab, joinedBy: [] }, own)).toBe(false)
      expect(isStarterTab({ origin: anotherBrowser, joinedBy: [] }, own)).toBe(false)
      expect(isStarterTab({ origin: null, joinedBy: [] }, own)).toBe(false)
    })
  })
})
