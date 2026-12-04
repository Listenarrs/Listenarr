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

  test('card tests saved values while modal tests unsaved edits without saving', async ({
    page,
    api,
  }) => {
    const saved = {
      id: 'existing-client',
      name: 'Saved client',
      type: 'future-client',
      host: 'saved.local',
      port: 1234,
      useSSL: false,
      isEnabled: true,
      downloadPath: '/saved',
      username: 'saved-user',
      password: 'saved-password',
      settings: { urlBase: '/saved-rpc', category: 'saved-category' },
    }
    await page.route('**/api/v1/download-clients', async (route) => {
      if (route.request().method() !== 'GET') return route.fallback()
      await route.fulfill({ json: [saved] })
    })
    await api.stubDownloadClientDefinitions([
      {
        id: 'future-client',
        displayName: 'Future Client',
        protocols: ['Torrent'],
        defaultPort: 1234,
        selectionOrder: 100,
        portHelp: '',
        settingsFields: [
          { key: 'username', location: 'configuration', group: 'Authentication' },
          { key: 'password', location: 'configuration', group: 'Authentication' },
          { key: 'urlBase', location: 'settings', group: 'Basic' },
          { key: 'category', location: 'settings', group: 'Completed Download Handling' },
        ].map((field) => ({
          ...field,
          label: field.key,
          type: field.key === 'password' ? 'password' : 'text',
          defaultValue: '',
          required: false,
          help: '',
          placeholder: '',
          options: null,
        })),
      },
    ])
    await api.stubDownloadClientTest()
    let saveRequests = 0
    page.on('request', (request) => {
      if (
        request.method() === 'POST' &&
        new URL(request.url()).pathname === '/api/v1/download-clients'
      )
        saveRequests++
    })
    await page.goto('/settings#clients')
    const card = page.locator('.indexer-card').filter({ hasText: saved.name })
    await card.getByRole('button', { name: 'Test', exact: true }).click()
    expect((await api.wait('testDownloadClient')).request.body).toMatchObject(saved)

    await card.getByRole('button', { name: 'Edit', exact: true }).click()
    const dialog = page.getByRole('dialog')
    for (const [key, value] of Object.entries({
      host: 'unsaved.local',
      port: '4321',
      downloadPath: '/unsaved',
      username: 'unsaved-user',
      password: 'unsaved-password',
      urlBase: '/unsaved-rpc',
      category: '',
    }))
      await dialog.locator(`#${key}`).fill(value)
    await dialog.getByRole('button', { name: 'Test', exact: true }).click()
    const tested = (await api.wait('testDownloadClient')).request.body
    expect(tested).toMatchObject({
      id: saved.id,
      host: 'unsaved.local',
      port: 4321,
      downloadPath: '/unsaved',
      username: 'unsaved-user',
      password: 'unsaved-password',
      settings: { urlBase: '/unsaved-rpc' },
    })
    expect(tested.settings).not.toHaveProperty('category')
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
    await card.getByRole('button', { name: 'Test', exact: true }).click()
    expect((await api.wait('testDownloadClient')).request.body).toMatchObject(saved)
    await card.getByRole('button', { name: 'Edit', exact: true }).click()
    await expect(dialog.locator('#host')).toHaveValue(saved.host)
    await expect(dialog.locator('#category')).toHaveValue(saved.settings.category)
    expect(saveRequests).toBe(0)
  })

  for (const insecure of [false, true]) {
    test(`configures an unknown client identifier from its schema${insecure ? ' over insecure LAN HTTP' : ''}`, async ({
      page,
      api,
      baseURL,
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
            ...[
              { key: 'endpointSuffix', label: 'Endpoint suffix', group: 'Basic' },
              {
                key: 'finishedLabel',
                label: 'Finished label',
                group: 'Completed Download Handling',
              },
            ].map((field) => ({
              ...field,
              type: 'text',
              location: 'settings',
              defaultValue: '',
              required: false,
              help: '',
              placeholder: '',
              options: null,
            })),
          ],
        },
      ])
      await api.stubDownloadClientSave()
      await api.stubDownloadClientTest()
      let address = '/settings#clients'
      if (insecure) {
        const origin = new URL(baseURL!)
        origin.hostname = 'listenarr-http.test'
        // Serve the real frontend at a non-loopback HTTP origin; API fixtures remain unchanged.
        await page.route(`${origin.origin}/**`, async (route) => {
          const target = new URL(route.request().url())
          if (target.pathname.startsWith('/api/')) return route.fallback()
          target.hostname = new URL(baseURL!).hostname
          await route.fulfill({ response: await route.fetch({ url: target.toString() }) })
        })
        address = `${origin.origin}/settings#clients`
      }
      await page.goto(address)
      if (insecure) {
        expect(await page.evaluate(() => window.isSecureContext)).toBe(false)
        expect(await page.evaluate(() => typeof crypto.randomUUID)).toBe('undefined')
      }
      await page.getByRole('button', { name: 'Add Download Client', exact: true }).click()
      await api.wait('getClientDefinitions')
      const dialog = page.getByRole('dialog')
      await expect(dialog.locator('#type')).toHaveValue('future-client')
      await expect(dialog.locator('#port')).toHaveValue('1234')
      await dialog.getByLabel('Name', { exact: false }).fill('Future download client')
      await dialog.getByLabel('Host', { exact: false }).fill('future.local')
      await dialog.locator('#providerCode').fill('test-secret')
      for (const [title, key, value] of [
        ['Basic', 'endpointSuffix', '/rpc'],
        ['Completed Download Handling', 'finishedLabel', ' done '],
      ]) {
        const section = dialog.locator('.form-section').filter({
          has: page.getByRole('heading', { name: title, exact: true }),
        })
        await expect(section).toHaveCount(1)
        await section.locator(`#${key}`).fill(value!)
      }
      const hostPadding = await dialog
        .locator('#host')
        .evaluate((input) => getComputedStyle(input).paddingTop)
      expect(hostPadding).not.toBe('0px')
      await expect(dialog.locator('#endpointSuffix')).toHaveCSS('padding-top', hostPadding)
      await dialog.getByRole('button', { name: 'Test', exact: true }).click()
      const tested = await api.wait('testDownloadClient')
      expect(tested.request.body.id).toBe('')
      await dialog.getByRole('button', { name: 'Save', exact: true }).click()
      const { request } = await api.wait('saveDownloadClient')
      expect(request.body).toMatchObject({
        id: '',
        type: 'future-client',
        port: 1234,
        settings: { providerCode: 'test-secret', endpointSuffix: '/rpc', finishedLabel: ' done ' },
      })
    })
  }
})
