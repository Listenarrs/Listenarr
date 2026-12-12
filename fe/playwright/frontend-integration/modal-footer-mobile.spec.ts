import { libraryAudiobookFixture, expect, test } from '../support/test.js'

// ModalFooter stacks its buttons full width at 480 px and under, with a rule scoped to its own
// markup: a button a modal builds in the footer's slot never matches it (Vue gives the slot
// content the modal's scope id, not the footer's), so the footer must draw its buttons itself.
const PHONE_WIDTH = 400
const PHONE_HEIGHT = 800
const FULL_WIDTH_TOLERANCE_PX = 1

test.describe('Confirm modal footer on a phone', () => {
  test.use({ viewport: { width: PHONE_WIDTH, height: PHONE_HEIGHT } })

  test.beforeEach(async ({ page, api }) => {
    await api.stubLibrary([
      libraryAudiobookFixture({
        id: 301,
        title: 'Missing Book',
        authors: ['Test Author'],
        monitored: true,
      }),
    ])
    await page.goto('/wanted')
    await page.getByRole('button', { name: 'Search All' }).click()
  })

  test('the footer draws the confirm button itself', async ({ page }) => {
    const actions = page.locator('.modal-footer-actions')
    await expect(actions).toBeVisible()

    // Scope ids: the button must carry the same one as the footer's own group
    const scopeId = (element: Element) =>
      element.getAttributeNames().find((name) => name.startsWith('data-v-'))
    const groupScope = await actions.evaluate(scopeId)
    const buttonScope = await actions.locator('button').evaluate(scopeId)
    expect(groupScope).toBeTruthy()
    expect(buttonScope).toBe(groupScope)
  })

  test('the confirm button fills the footer', async ({ page }) => {
    const actions = page.locator('.modal-footer-actions')
    await expect(actions).toBeVisible()

    const actionsBox = (await actions.boundingBox())!
    const confirmBox = (await actions.locator('button').boundingBox())!
    expect(confirmBox.width).toBeGreaterThan(actionsBox.width - FULL_WIDTH_TOLERANCE_PX)
  })
})
