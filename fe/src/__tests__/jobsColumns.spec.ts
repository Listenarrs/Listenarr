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
import { jobColumns } from '@/views/system/jobsColumns'

describe('the columns of the Jobs page', () => {
  // The Action column is as narrow as its icon button: a visible heading would run into Job's
  it('hides the Action heading from sight, not from screen readers', () => {
    expect(jobColumns.find((column) => column.key === 'action')).toMatchObject({
      label: 'Action',
      labelHidden: true,
    })
  })
})
