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
import { flushPromises, mount } from '@vue/test-utils'
import { h } from 'vue'
import { PhGear } from '@phosphor-icons/vue'
import ListPage from '@/components/ui/list-page/ListPage.vue'
import DataGrid, { type DataGridColumn } from '@/components/ui/list-page/DataGrid.vue'
import GridStatusBadge from '@/components/ui/list-page/GridStatusBadge.vue'

type Row = { id: string; title: string; note?: string }

const columns: DataGridColumn[] = [
  { key: 'title', label: 'Title', width: 'minmax(0, 3fr)', mobile: { column: '1', row: 1 } },
  { key: 'note', label: 'Note', width: 'minmax(0, 1fr)', mobile: 'hidden' },
  {
    key: 'actions',
    label: '',
    width: '40px',
    align: 'center',
    mobile: { column: '2', row: 1, align: 'end' },
  },
]

const row = (n: number, note?: string): Row => ({ id: `r-${n}`, title: `Row ${n}`, note })

function stubMatchMedia(mobile: boolean) {
  vi.stubGlobal(
    'matchMedia',
    vi.fn().mockImplementation(() => ({
      matches: mobile,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  )
}

describe('ListPage', () => {
  it('shows its title and icon, and filters through its box, which it clears', async () => {
    const wrapper = mount(ListPage, {
      props: {
        title: 'Jobs',
        icon: PhGear,
        filterPlaceholder: 'Filter jobs...',
        filterLabel: 'Filter jobs',
        filter: '',
        'onUpdate:filter': (value: string) => wrapper.setProps({ filter: value }),
      },
      slots: { actions: '<button class="extra">Clear finished</button>', default: '<p>list</p>' },
    })

    expect(wrapper.get('h1').text()).toBe('Jobs')
    expect(wrapper.find('h1 svg').exists()).toBe(true)
    expect(wrapper.get('.list-page-actions .extra').text()).toBe('Clear finished')
    expect(wrapper.text()).toContain('list')
    const input = wrapper.get('.filter-input')
    expect(input.attributes('placeholder')).toBe('Filter jobs...')
    expect(input.attributes('aria-label')).toBe('Filter jobs')
    expect(wrapper.find('.filter-clear').exists()).toBe(false)

    await input.setValue('dune')
    expect(wrapper.props('filter')).toBe('dune')

    await wrapper.get('.filter-clear').trigger('click')
    expect(wrapper.props('filter')).toBe('')
  })
})

describe('GridStatusBadge', () => {
  it('shows its label, coloured by its status', () => {
    const wrapper = mount(GridStatusBadge, {
      props: { status: 'importblocked', label: 'Import Blocked' },
    })

    expect(wrapper.text()).toBe('Import Blocked')
    expect(wrapper.classes()).toEqual(['status-badge', 'importblocked'])
  })
})

describe('DataGrid', () => {
  beforeEach(() => stubMatchMedia(false))
  afterEach(() => vi.unstubAllGlobals())

  function mountGrid(props: Record<string, unknown>, slots: Record<string, unknown> = {}) {
    return mount(DataGrid, {
      props: { columns, rowKey: (r: Row) => r.id, classPrefix: 'things', ...props },
      slots,
    })
  }

  // Virtual scrolling takes every entry for a row of rowHeight, a heading is not
  it('warns when virtual is given with sections', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    mountGrid({ sections: [{ id: 'a', label: 'A', rows: [row(1)] }], virtual: { rowHeight: 40 } })
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('DataGrid'))

    warn.mockClear()
    mountGrid({ rows: [row(1)], virtual: { rowHeight: 40 } })
    expect(warn).not.toHaveBeenCalled()
    warn.mockRestore()
  })

  // A column whose cells are icons: its name stays for screen readers, out of sight, so a narrow
  // column's heading never runs into the next one
  it('keeps the name of a column with a hidden label for screen readers only', () => {
    const wrapper = mountGrid({
      columns: [
        { key: 'go', label: 'Action', width: '3rem', labelHidden: true },
        { key: 'title', label: 'Title', width: '1fr' },
      ],
      rows: [],
    })

    const goHeading = wrapper.get('.things-header .col-go')
    expect(goHeading.text()).toBe('Action')
    expect(goHeading.get('span').classes()).toContain('data-grid-label-hidden')
    expect(wrapper.get('.things-header .col-title').find('.data-grid-label-hidden').exists()).toBe(
      false,
    )
  })

  it('names its columns, with the class of each, under its prefix', () => {
    const wrapper = mountGrid({ rows: [] })

    const header = wrapper.get('.things-header')
    expect(header.findAll(':scope > div').map((cell) => [cell.classes(), cell.text()])).toEqual([
      [['col-title'], 'Title'],
      [['col-note'], 'Note'],
      [['col-actions'], ''],
    ])
    expect(wrapper.classes()).toContain('things-grid-container')
    expect(wrapper.attributes('style')).toContain(
      '--data-grid-columns: minmax(0, 3fr) minmax(0, 1fr) 40px',
    )
  })

  it('shows one row per item, each cell from its slot or its value, "-" when it has none', () => {
    const wrapper = mountGrid(
      {
        rows: [row(1, 'first'), row(2)],
        rowClass: (r: Row) => ({ 'things-row--odd': r.id === 'r-1' }),
        rowAttrs: (r: Row) => ({ 'data-testid': 'thing', 'data-id': r.id }),
      },
      { 'cell-title': ({ row: r }: { row: Row }) => h('strong', r.title.toUpperCase()) },
    )

    const rows = wrapper.findAll('.things-row')
    expect(rows.map((r) => r.attributes('data-id'))).toEqual(['r-1', 'r-2'])
    expect(rows[0]!.attributes('data-testid')).toBe('thing')
    expect(rows[0]!.classes()).toContain('things-row--odd')
    expect(rows[1]!.classes()).not.toContain('things-row--odd')
    expect(rows[0]!.get('.col-title strong').text()).toBe('ROW 1')
    expect(rows[0]!.get('.col-note').text()).toBe('first')
    expect(rows[1]!.get('.col-note .muted').text()).toBe('-')
  })

  // Activity relies on it: a row re-renders when one of its memo keys changes, never for another field
  it('re-renders a row when a memo key changes, and only then', async () => {
    const wrapper = mountGrid({
      rows: [row(1, 'first')],
      rowMemo: (r: Row) => [r.id, r.title],
    })
    const note = () => wrapper.get('.things-row .col-note').text()

    await wrapper.setProps({ rows: [{ ...row(1, 'changed'), title: 'Row 1' }] })
    expect(note()).toBe('first')

    await wrapper.setProps({ rows: [{ ...row(1, 'changed'), title: 'Renamed' }] })
    expect(note()).toBe('changed')
  })

  // One row template serves the memoized and the plain grid, sections included: no second copy
  it('keeps its headings and memoizes the rows of its sections', async () => {
    const sections = (note: string) => [
      { id: 'a', label: 'In progress', rows: [{ ...row(1, note), title: 'Row 1' }] },
      { id: 'b', label: 'Finished', rows: [{ ...row(2, note), title: 'Row 2' }] },
    ]
    const wrapper = mountGrid({
      sections: sections('first'),
      rowMemo: (r: Row) => [r.id, r.title],
    })
    const notes = () => wrapper.findAll('.things-row .col-note').map((cell) => cell.text())

    expect(wrapper.findAll('.things-section').map((heading) => heading.text())).toEqual([
      'In progress (1)',
      'Finished (1)',
    ])
    expect(notes()).toEqual(['first', 'first'])

    await wrapper.setProps({ sections: sections('changed') })
    expect(notes()).toEqual(['first', 'first'])

    // A heading is memoized too, by its label and count
    const grown = sections('changed')
    grown[0]!.rows.push(row(3))
    await wrapper.setProps({ sections: grown })
    expect(wrapper.findAll('.things-section').map((heading) => heading.text())).toEqual([
      'In progress (2)',
      'Finished (1)',
    ])
  })

  // Without memo keys every row re-renders, whatever field changed
  it('re-renders a row of a grid without memo keys when a field changes', async () => {
    const wrapper = mountGrid({ rows: [row(1, 'first')] })

    await wrapper.setProps({ rows: [row(1, 'changed')] })
    expect(wrapper.get('.things-row .col-note').text()).toBe('changed')
  })

  it('shows a field other than its key, with a tooltip, when its column says so', () => {
    const wrapper = mount(DataGrid, {
      props: {
        columns: [
          {
            key: 'details',
            label: 'Details',
            width: '1fr',
            field: 'note',
            title: (r: Row) => `About ${r.title}`,
          },
        ],
        rows: [row(1, 'first')],
        rowKey: (r: Row) => r.id,
        classPrefix: 'things',
      },
    })

    const cell = wrapper.get('.things-row .col-details')
    expect(cell.text()).toBe('first')
    expect(cell.attributes('title')).toBe('About Row 1')
  })

  it('groups its rows under a heading per section, with its count, without empty sections', () => {
    const wrapper = mountGrid({
      sections: [
        { id: 'a', label: 'In progress', rows: [row(1)] },
        { id: 'b', label: 'Finished', rows: [] },
        { id: 'c', label: 'Stale', rows: [row(2), row(3)] },
      ],
    })

    const children = wrapper.findAll('.things-section, .things-row')
    expect(
      children.map((child) =>
        child.classes('things-section') ? child.text() : child.get('.col-title').text(),
      ),
    ).toEqual(['In progress (1)', 'Row 1', 'Stale (2)', 'Row 2', 'Row 3'])
    expect(wrapper.findAll('[data-testid="things-section"]')).toHaveLength(2)
  })

  it('keeps a minimum width, scrolling sideways below it, when asked', () => {
    const wide = mountGrid({ rows: [row(1)], minWidth: '70rem' })
    expect(wide.classes()).toContain('data-grid--min-width')
    expect(wide.attributes('style')).toContain('--data-grid-min-width: 70rem')

    const plain = mountGrid({ rows: [row(1)] })
    expect(plain.classes()).not.toContain('data-grid--min-width')
  })

  it('places its cells on the mobile card as its columns say', () => {
    const wrapper = mountGrid({ rows: [row(1)] })
    const cells = wrapper.get('.things-row').findAll(':scope > div')

    expect(cells[0]!.attributes('style')).toContain('--mobile-column: 1')
    expect(cells[0]!.attributes('style')).toContain('--mobile-row: 1')
    expect(cells[1]!.attributes('data-mobile-hidden')).toBeDefined()
    expect(cells[2]!.classes()).toContain('data-grid-cell--center')
    expect(cells[2]!.classes()).toContain('data-grid-cell--mobile-end')
  })

  describe('virtual scrolling', () => {
    const many = Array.from({ length: 100 }, (_, index) => row(index + 1))

    it('renders only the rows in view on desktop, and follows the scroll', async () => {
      const wrapper = mountGrid({ rows: many, virtual: { rowHeight: 37 } })
      await flushPromises()
      expect(wrapper.classes()).not.toContain('is-static')
      expect(wrapper.get('.things-body-spacer').attributes('style')).toContain('height: 3700px')

      Object.defineProperty(wrapper.element, 'clientHeight', { value: 370, configurable: true })
      wrapper.element.scrollTop = 37 * 50
      await wrapper.trigger('scroll')

      const rows = wrapper.findAll('.things-row')
      expect(rows).toHaveLength(20)
      expect(rows[0]!.get('.col-title').text()).toBe('Row 46')
      expect(wrapper.get('.things-body').attributes('style')).toContain('translateY(1665px)')
    })

    it('renders every row on mobile, or without virtual scrolling', async () => {
      stubMatchMedia(true)
      const mobile = mountGrid({ rows: many, virtual: { rowHeight: 37 } })
      await flushPromises()
      expect(mobile.classes()).toContain('is-static')
      expect(mobile.find('.things-body.is-static').exists()).toBe(true)
      expect(mobile.findAll('.things-row')).toHaveLength(100)

      stubMatchMedia(false)
      const plain = mountGrid({ rows: many })
      await flushPromises()
      expect(plain.classes()).toContain('is-static')
      expect(plain.findAll('.things-row')).toHaveLength(100)
    })
  })
})
