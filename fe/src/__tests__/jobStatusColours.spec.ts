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
import { readFileSync } from 'node:fs'
import { JOB_BAR_LEGEND } from '@/utils/jobBar'

const source = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')
const baseCss = source('../styles/base/base.css')
const badgeSource = source('../components/ui/list-page/GridStatusBadge.vue')
const tagSource = source('../components/ui/JobPhaseTag.vue')
const statusBarSource = source('../components/base/StatusBar.vue')
const legendSource = source('../components/domain/bookMatch/MatchLegend.vue')

// jsdom computes no colours, so the decided ones are read where they are written: a status badge and
// the phase tag of the same meaning share one variable, and Canceled is the app's orange, not the
// purple of a job waiting for the user
function declared(source: string, selector: string, property: string): string | undefined {
  const rule = new RegExp(
    `${selector.replace(/[.]/g, '\\.')}(?:\\s*,[^{,]+)*\\s*\\{([^}]*)\\}`,
  ).exec(source)
  return new RegExp(`(?:^|[;\\s])${property}:\\s*([^;]+);`).exec(rule?.[1] ?? '')?.[1]?.trim()
}

describe('the colours of job and download states', () => {
  it.each([
    ['--grid-status-done', '#51cf66'],
    ['--grid-status-running', '#4dabf7'],
    ['--grid-status-waiting', '#9775fa'],
    ['--grid-status-failed', '#fa5252'],
  ])('defines %s as %s', (name, colour) => {
    expect(baseCss).toContain(`${name}: ${colour};`)
  })

  it.each([
    ['.status-badge.done', '.job-phase-tag--finished', 'var(--grid-status-done)'],
    ['.status-badge.running', '.job-phase-tag--in-progress', 'var(--grid-status-running)'],
    ['.status-badge.failed', '.job-phase-tag--failed', 'var(--grid-status-failed)'],
    ['.status-badge.canceled', '.job-phase-tag--canceled', 'var(--status-warning)'],
  ])('gives %s and %s the same colour', (badge, tag, colour) => {
    const badgeColour = declared(badgeSource, badge, 'color')
    expect(badgeColour).toBe(colour)
    expect(declared(tagSource, tag, 'color')).toBe(colour)
  })

  it('keeps a job waiting for the user apart from a canceled one', () => {
    expect(declared(badgeSource, '.status-badge.waiting', 'color')).toBe(
      'var(--grid-status-waiting)',
    )
    expect(declared(badgeSource, '.status-badge.canceled', 'color')).not.toBe(
      'var(--grid-status-waiting)',
    )
  })

  describe('the bars of the jobs', () => {
    // The colour each bar tone is drawn in: the bar's own, the legend's (idle is their default)
    const barColour = (tone: string) =>
      tone === 'idle'
        ? declared(statusBarSource, '.status-bar', '--status-bar-tone')
        : declared(statusBarSource, `.status-bar-${tone}`, '--status-bar-tone')
    const legendColour = (tone: string) =>
      tone === 'idle'
        ? declared(legendSource, '.match-legend-bar', 'background')
        : declared(legendSource, `.match-legend-bar.${tone}`, 'background')

    it('draws a waiting job in the violet no other state uses, on the bar and in the legend', () => {
      expect(barColour('waiting')).toBe('var(--grid-status-waiting)')
      expect(legendColour('waiting')).toBe('var(--grid-status-waiting)')
    })

    it('gives every legend entry its own colour, Waiting and Stale apart', () => {
      const tones = JOB_BAR_LEGEND.map((entry) => entry.tone)
      expect(new Set(tones).size).toBe(tones.length)
      const colours = tones.map((tone) => legendColour(tone))
      expect(colours.every((colour) => colour !== undefined)).toBe(true)
      expect(new Set(colours).size).toBe(colours.length)
      expect(tones[JOB_BAR_LEGEND.findIndex((entry) => entry.label === 'Stale')]).toBe('idle')
    })
  })
})
