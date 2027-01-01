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
import { expect, test } from '../support/test.js'
import {
  folderSelect,
  incoming,
  incomingBook,
  signedIn,
  stubScanFolders,
} from './support/library-import-scan-helpers.js'

// A page opened signed out is signed in from the login page, with no reload: the job events start then
// (the app asked for them only when it was opened signed in)
test.describe('Library Import after a sign-in made on the login page (API-stubbed)', () => {
  test('selects its folder and lists the scans of the server', async ({ page, api }) => {
    let user: { authenticated: boolean; name?: string } = { authenticated: false }
    await stubScanFolders(api)
    await api.stubJobEventServer()
    // A server that asks for a sign-in, and a session that begins when the form is sent
    await api.stubBootstrap()
    await page.context().route('**/api/v1/configuration/bootstrap', (route) =>
      route.fulfill({ json: { authenticationRequired: true, apiVersion: '1' } }),
    )
    await page.context().route('**/api/v1/account/me', (route) => route.fulfill({ json: user }))
    await page.context().route('**/api/v1/account/login', (route) => {
      user = signedIn
      return route.fulfill({ json: { message: 'Logged in', authType: 'session' } })
    })
    const scan = await api.stubLibraryImportScanJob(incoming.id, 'elsewhere', {
      startedElsewhere: true,
    })
    scan.finish([incomingBook])

    await page.goto('/library-import')
    await page.locator('#username').fill('admin')
    await page.locator('#password').fill('secret')
    await page.getByRole('button', { name: /sign in|log in/i }).click()

    await expect(folderSelect(page)).toHaveValue(String(incoming.id))
    await expect(page.getByTestId('scan-button')).toBeEnabled()
  })
})
