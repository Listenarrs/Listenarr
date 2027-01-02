import type { Locator } from '@playwright/test'
import { expect, test, type ListenarrApi } from './support/test.js'

const bookCount = 300
const bookTitle = (index: number) => `Mobile Book ${String(index).padStart(3, '0')}`

async function prepareLibrary(api: ListenarrApi) {
  // The fixture restores this test's private database before every case. Keep the
  // displayed order deterministic without changing the suite's shared seed.
  for (const book of await api.library()) {
    await api.send('DELETE', `/api/v1/library/${book.id}`)
  }
  const response = await api.send('POST', '/api/v1/qualityprofile', {
    name: 'High quality audiobooks with a long profile name',
    isDefault: false,
  })
  const profile = (await response.json()) as { id: number }
  for (let index = 1; index <= bookCount; index++) {
    const added = await api.send('POST', '/api/v1/library/add', {
      metadata: {
        title: bookTitle(index),
        // Set authors afterward to avoid starting unrelated author enrichment.
        authors: [],
        narrators: ['Narrator With A Long Name'],
        series: 'A Long Series Name',
        seriesNumber: String(index),
        publisher: 'Example Publisher',
        publishYear: '2026',
      },
      monitored: index % 2 === 0,
      qualityProfileId: profile.id,
      autoSearch: false,
    })
    const { audiobook } = (await added.json()) as { audiobook: { id: number } }
    await api.send('PUT', `/api/v1/library/${audiobook.id}`, {
      authors: ['Author With A Long Name', 'Another Author'],
    })
  }
  expect(await api.library()).toHaveLength(bookCount)
}

async function expectUsableRow(row: Locator, height: number) {
  // toBeVisible alone accepts a button positioned outside an overflow-clipped row.
  await expect
    .poll(() =>
      row.evaluate((element) => {
        const bounds = element.getBoundingClientRect()
        const inside = (rect: DOMRect) =>
          rect.left >= bounds.left &&
          rect.right <= Math.min(bounds.right, window.innerWidth) &&
          rect.top >= bounds.top &&
          rect.bottom <= bounds.bottom
        const badges = [...element.querySelectorAll('.list-badges > div')]
        const actions = [...element.querySelectorAll<HTMLButtonElement>('.list-actions button')]
        return {
          height: Math.round(bounds.height),
          titleHasWidth:
            element.querySelector('.audiobook-title')!.getBoundingClientRect().width > 0,
          badgeCount: badges.length,
          badgesInside: badges.every((badge) => inside(badge.getBoundingClientRect())),
          actions: actions.map((button) => {
            const rect = button.getBoundingClientRect()
            const hit = document.elementFromPoint(
              rect.left + rect.width / 2,
              rect.top + rect.height / 2,
            )
            return {
              name: button.title,
              inside: inside(rect),
              acceptsPointer: hit !== null && button.contains(hit),
            }
          }),
        }
      }),
    )
    .toEqual({
      height,
      titleHasWidth: true,
      badgeCount: 3,
      badgesInside: true,
      actions: [
        { name: 'Edit', inside: true, acceptsPointer: true },
        { name: 'Delete', inside: true, acceptsPointer: true },
      ],
    })
}

test.describe('Audiobook list at phone widths', () => {
  test.use({ viewport: { width: 390, height: 844 } })

  for (const details of [false, true]) {
    test(`keeps actions reachable at 390px with details ${details ? 'on' : 'off'}`, async ({
      page,
      listenarr,
    }, testInfo) => {
      test.setTimeout(180_000)
      await prepareLibrary(listenarr)
      await page.addInitScript(() => {
        localStorage.setItem('listenarr.viewMode', 'list')
        localStorage.setItem('listenarr.showItemDetails', 'false')
      })
      await page.goto('/audiobooks?group=books')
      const detailsToggle = page.getByRole('button', { name: 'Toggle item details', exact: true })
      const first = page.locator('.audiobook-list-item').first()
      await expect(first.locator('.audiobook-title')).toHaveText(bookTitle(1))
      if (details) await detailsToggle.click()
      await expect(detailsToggle).toHaveAttribute('aria-pressed', String(details))
      const height = details ? 120 : 80
      await expectUsableRow(first, height)
      await testInfo.attach(`390px-details-${details ? 'on' : 'off'}`, {
        body: await page.screenshot(),
        contentType: 'image/png',
      })

      // Normal pointer clicks must open both real dialogs; never submit a deletion.
      for (const action of ['Edit', 'Delete']) {
        await first.getByRole('button', { name: action, exact: true }).click()
        const dialog = page.getByRole('dialog')
        await expect(dialog).toBeVisible()
        await expect(dialog).toContainText(`${action} Audiobook`)
        await dialog.getByRole('button', { name: 'Close dialog', exact: true }).click()
        await expect(dialog).toBeHidden()
      }

      const scroller = page.locator('.audiobooks-scroll-container')
      const last = page.locator('.audiobook-list-item').filter({ hasText: bookTitle(bookCount) })

      // A second scroll can hide a change in scrollHeight after the last rows render.
      const headerHeight = 40
      const expectedHeight = headerHeight + bookCount * height
      const scrollHeight = () => scroller.evaluate((element) => element.scrollHeight)
      await expect.poll(scrollHeight).toBe(expectedHeight)
      await scroller.hover()
      for (let i = 0; i < 20; i++) {
        await page.mouse.wheel(0, i % 2 ? -expectedHeight : expectedHeight)
      }
      await page.mouse.wheel(0, -expectedHeight)
      await expect(first.locator('.audiobook-title')).toHaveText(bookTitle(1))
      await expect.poll(() => scroller.evaluate((element) => element.scrollTop)).toBe(0)

      await page.mouse.wheel(0, expectedHeight)
      await expect(last).toBeInViewport({ ratio: 1 })
      await expectUsableRow(last, height)
      await expect.poll(scrollHeight).toBe(expectedHeight)
    })
  }
})
