import { expect, test } from '../support/test.js'

test.describe('Settings UI integration', () => {
  test.beforeEach(async ({ api }) => {
    await api.stubSettingsPage()
    await api.stubSettingsUpdate()
  })

  test('stubSettings fills in the settings the app expects', async ({ page, api }) => {
    await api.stubSettings({ defaultSearchRegion: 'us' })
    await page.goto('/settings#general')
    await api.wait('getSettings')

    await expect(page.locator('input[placeholder="{Author}/{Series}/{Title}"]')).toHaveValue(
      '{Author}/{Series}/{Title}',
    )
  })

  test('updates the folder naming pattern and completed-file action', async ({ page, api }) => {
    await page.goto('/settings#general')
    await api.wait('getStartupConfig')
    await api.wait('getSettings')

    await page.locator('input[placeholder="{Author}/{Series}/{Title}"]').fill('{Author}/{Title}')
    await page
      .getByText('Completed File Action')
      .locator('..')
      .locator('select')
      .selectOption('copy')
    await page.getByText('Save Settings').click()

    const { request } = await api.wait('saveSettings')
    expect(request.body.folderNamingPattern).toBe('{Author}/{Title}')
    expect(request.body.completedFileAction).toBe('copy')
    await expect(page.getByText('Settings saved successfully')).toBeVisible()
  })

  test('configures an unknown client identifier from its registered settings schema', async ({
    page,
    api,
  }) => {
    await api.stubDownloadClientDefinitions([
      {
        id: 'future-client',
        displayName: 'Future Client',
        protocols: ['Torrent'],
        defaultPort: 1234,
        selectionOrder: 100,
        portHelp: 'Future RPC port',
        settingsFields: [
          {
            key: 'providerCode',
            label: 'Provider code',
            group: 'Authentication',
            type: 'password',
            location: 'settings',
            defaultValue: null,
            required: true,
            help: 'Future credential',
            placeholder: '',
            options: null,
          },
        ],
      },
    ])
    await api.stubDownloadClientSave()
    await page.goto('/settings#clients')
    await page.getByRole('button', { name: 'Add Download Client', exact: true }).click()
    await api.wait('getClientDefinitions')
    const dialog = page.getByRole('dialog')
    await expect(dialog.locator('#type')).toHaveValue('future-client')
    await expect(dialog.locator('#port')).toHaveValue('1234')
    await dialog.getByLabel('Name', { exact: false }).fill('Future download client')
    await dialog.getByLabel('Host', { exact: false }).fill('future.local')
    await dialog.locator('#providerCode').fill('test-secret')
    await dialog.getByRole('button', { name: 'Save', exact: true }).click()
    const { request } = await api.wait('saveDownloadClient')
    expect(request.body).toMatchObject({
      type: 'future-client',
      port: 1234,
      settings: { providerCode: 'test-secret' },
    })
  })
})
