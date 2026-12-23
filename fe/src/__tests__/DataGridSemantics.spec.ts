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
import { mount } from '@vue/test-utils'
import DataGrid, { type DataGridColumn } from '@/components/ui/list-page/DataGrid.vue'

interface Row {
  id: number
  name: string
}

const COLUMNS: DataGridColumn[] = [
  { key: 'action', label: 'Action', labelHidden: true, width: '3rem' },
  { key: 'name', label: 'Name', width: '1fr' },
]
const ROWS: Row[] = Array.from({ length: 40 }, (_, at) => ({ id: at, name: `Row ${at}` }))

function mountGrid(props: Record<string, unknown>) {
  return mount(DataGrid<Row>, {
    props: { columns: COLUMNS, rowKey: (row: Row) => row.id, classPrefix: 'test', ...props },
  })
}

describe('DataGrid as a table for assistive technology', () => {
  it('is a table named by its page', () => {
    const wrapper = mountGrid({ rows: ROWS.slice(0, 3), label: 'Jobs' })

    expect(wrapper.attributes('role')).toBe('table')
    expect(wrapper.attributes('aria-label')).toBe('Jobs')
  })

  it('has one header row of column headers, a hidden label naming its column', () => {
    const wrapper = mountGrid({ rows: ROWS.slice(0, 3), label: 'Jobs' })

    const header = wrapper.get('.data-grid-header')
    expect(header.attributes('role')).toBe('row')
    const cells = header.findAll('[role="columnheader"]')
    expect(cells).toHaveLength(2)
    expect(cells[0]!.attributes('aria-label')).toBe('Action')
    expect(cells[1]!.attributes('aria-label')).toBeUndefined()
    expect(cells[1]!.text()).toBe('Name')
  })

  it('has a row of cells for each line', () => {
    const wrapper = mountGrid({ rows: ROWS.slice(0, 3), label: 'Jobs' })

    const rows = wrapper.findAll('.data-grid-row')
    expect(rows).toHaveLength(3)
    for (const row of rows) {
      expect(row.attributes('role')).toBe('row')
      expect(row.findAll('[role="cell"]')).toHaveLength(2)
    }
  })

  // Whatever a page lays across a row (the Jobs bar) is a cell of its own: only cells sit under a row
  it('puts what a page lays across the row in one cell spanning the columns', () => {
    const wrapper = mount(DataGrid<Row>, {
      props: {
        columns: COLUMNS,
        rowKey: (row: Row) => row.id,
        classPrefix: 'test',
        rows: ROWS.slice(0, 2),
        label: 'Jobs',
      },
      slots: { 'row-footer': '<div class="bar">bar</div>' },
    })

    for (const row of wrapper.findAll('.data-grid-row')) {
      const footer = row.get('.bar').element.closest('[role="cell"]')!
      expect(footer.getAttribute('aria-colspan')).toBe('2')
      expect(footer.parentElement).toBe(row.element)
    }
  })

  it('hides a decorative row footer from assistive technology, and reads a meaningful one', () => {
    const mountFooter = (rowFooterDecorative?: boolean) =>
      mount(DataGrid<Row>, {
        props: {
          columns: COLUMNS,
          rowKey: (row: Row) => row.id,
          classPrefix: 'test',
          rows: ROWS.slice(0, 1),
          label: 'Jobs',
          rowFooterDecorative,
        },
        slots: { 'row-footer': '<div class="bar">bar</div>' },
      })

    const footerOf = (wrapper: ReturnType<typeof mountFooter>) =>
      wrapper.get('.bar').element.closest('[role="cell"]')!

    expect(footerOf(mountFooter(true)).getAttribute('aria-hidden')).toBe('true')
    expect(footerOf(mountFooter()).hasAttribute('aria-hidden')).toBe(false)
  })

  it('has only cells and column headers directly under its rows', () => {
    const wrapper = mount(DataGrid<Row>, {
      props: {
        columns: COLUMNS,
        rowKey: (row: Row) => row.id,
        classPrefix: 'test',
        rows: ROWS.slice(0, 2),
        label: 'Jobs',
      },
      slots: { 'row-footer': '<div class="bar">bar</div>' },
    })

    for (const row of wrapper.findAll('[role="row"]'))
      for (const child of Array.from(row.element.children))
        expect(['cell', 'columnheader']).toContain(child.getAttribute('role'))
  })

  it('has a section heading as a row of one cell across the table', () => {
    const wrapper = mountGrid({
      sections: [{ id: 'a', label: 'In progress', rows: ROWS.slice(0, 2) }],
      label: 'Jobs',
    })

    const section = wrapper.get('.data-grid-section')
    expect(section.attributes('role')).toBe('row')
    const cell = section.get('[role="cell"]')
    expect(cell.attributes('aria-colspan')).toBe('2')
    expect(cell.text()).toBe('In progress (2)')
  })

  it('numbers its lines when only those in view are drawn: the count of every line, and each one its place', () => {
    const wrapper = mountGrid({ rows: ROWS, virtual: { rowHeight: 40 }, label: 'Jobs' })

    // The header is the first row
    expect(wrapper.attributes('aria-rowcount')).toBe(String(ROWS.length + 1))
    const indexes = wrapper.findAll('.data-grid-row').map((row) => row.attributes('aria-rowindex'))
    expect(indexes.length).toBeLessThan(ROWS.length)
    expect(indexes[0]).toBe('2')
    expect(indexes.at(-1)).toBe(String(indexes.length + 1))
    expect(wrapper.get('.data-grid-header').attributes('aria-rowindex')).toBe('1')
  })

  // Vue keeps the memo of a line by its place among those drawn, and its key: a line that stays in its
  // place while one is inserted above it (the list scrolls by the line it made room for) is not drawn
  // again unless the number it says is among the keys
  it('renumbers a line that kept its place when one was inserted above it', async () => {
    const wrapper = mountGrid({
      rows: ROWS,
      virtual: { rowHeight: 40, buffer: 2 },
      rowMemo: (row: Row) => [row.name],
      label: 'Jobs',
    })
    const container = wrapper.get('.test-grid-container')
    Object.defineProperty(container.element, 'clientHeight', { value: 400 })
    const scrollTo = async (line: number) => {
      container.element.scrollTop = 40 * line
      await container.trigger('scroll')
    }
    const placeOf = (name: string) =>
      wrapper
        .findAll('.data-grid-row')
        .find((row) => row.text().endsWith(name))
        ?.attributes('aria-rowindex')
    await scrollTo(20)
    expect(placeOf('Row 25')).toBe('27')

    // Both in one render, as the browser does when it keeps the line in view
    const scrolled = scrollTo(21)
    await wrapper.setProps({ rows: [{ id: 100, name: 'Row new' }, ...ROWS] })
    await scrolled

    expect(placeOf('Row 25')).toBe('28')
  })

  it('says nothing of the count when every line is drawn: the browser counts them', () => {
    const wrapper = mountGrid({ rows: ROWS.slice(0, 3), label: 'Jobs' })

    expect(wrapper.attributes('aria-rowcount')).toBeUndefined()
    expect(wrapper.get('.data-grid-row').attributes('aria-rowindex')).toBeUndefined()
  })
})
