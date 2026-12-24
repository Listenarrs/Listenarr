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
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useLibraryImportColumns } from '@/composables/useLibraryImportColumns'

const pointerDown = () =>
  ({ clientX: 100, preventDefault: vi.fn(), stopPropagation: vi.fn() }) as unknown as PointerEvent

describe('the Library Import columns, where there is no page to resize in', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    localStorage.clear()
    // A wide screen: jsdom has no media queries
    vi.stubGlobal('matchMedia', () => ({ matches: false }))
  })
  afterEach(() => vi.unstubAllGlobals())

  it('resizes a column with the pointer, and keeps the width', () => {
    const columns = useLibraryImportColumns()
    const widthBefore = columns.columnWidths.folder

    columns.startResize('folder', pointerDown())
    expect(columns.resizingColumn).toBe('folder')
    window.dispatchEvent(Object.assign(new Event('pointermove'), { clientX: 140 }))
    window.dispatchEvent(new Event('pointerup'))

    expect(columns.columnWidths.folder).toBe(widthBefore + 40)
    expect(columns.resizingColumn).toBeNull()
  })

  it('starts no resize without a document to set the cursor on', () => {
    const columns = useLibraryImportColumns()
    vi.stubGlobal('document', undefined)

    expect(() => columns.startResize('folder', pointerDown())).not.toThrow()
    expect(columns.resizingColumn).toBeNull()
  })

  it('stops a resize without a document to reset the cursor on', () => {
    const columns = useLibraryImportColumns()
    columns.startResize('folder', pointerDown())
    vi.stubGlobal('document', undefined)

    // A listener's failure does not reach the one who dispatches: the window reports it
    const failures: ErrorEvent[] = []
    const report = (failure: ErrorEvent) => {
      failure.preventDefault()
      failures.push(failure)
    }
    window.addEventListener('error', report)
    window.dispatchEvent(new Event('pointerup'))
    window.removeEventListener('error', report)

    expect(failures).toHaveLength(0)
    expect(columns.resizingColumn).toBeNull()
  })
})
