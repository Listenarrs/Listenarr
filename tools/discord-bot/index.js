/*
  Simple Discord bot to integrate with Listenarr API.
  - Reads Listenarr settings from GET /api/v{version}/configuration/settings
  - When enabled, logs in and registers a slash command in the application (or guild) like:
    /<group> <subcommand> title:<string>
  - Presents a select menu of search results, then an embed with a quality select and confirm button

  Usage: (from repo root)
    cd tools/discord-bot
    npm install
    LISTENARR_URL=http://localhost:4545 node index.js

  Notes:
  - This is a minimal reference implementation. In production you should handle secrets securely,
    persist sessions, and add retry/backoff and better error handling.
*/

import discordJs from 'discord.js'
const { Client, GatewayIntentBits, REST, Routes, SlashCommandBuilder, ActionRowBuilder, StringSelectMenuBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, InteractionType, Interaction, PermissionsBitField } = discordJs
import nodeFetch from 'node-fetch'
import makeFetchCookie from 'fetch-cookie'
import { CookieJar } from 'tough-cookie'
import crypto from 'crypto'
import fs from 'fs'
import * as signalR from '@microsoft/signalr'
import sanitizeHtml from 'sanitize-html'
import { fileURLToPath } from 'url'
import path from 'path'
import readline from 'readline'
import { emitDiagnostic } from './diagnostics.js'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

// node-fetch + fetch-cookie + tough-cookie to persist cookies across requests
const jar = new CookieJar()
let fetch = makeFetchCookie(nodeFetch, jar)
emitDiagnostic('discord.antiforgery.initialized')

// Read server-provided API key (if any) so we can authenticate programmatic requests
const LISTENARR_API_KEY = process.env.LISTENARR_API_KEY || null
if (LISTENARR_API_KEY) {
  // Wrap the fetch implementation to automatically add X-Api-Key header when not present
  const rawFetch = fetch
  fetch = async (url, opts) => {
    opts = opts || {}
    opts.headers = opts.headers || {}
    // Do not overwrite an explicit X-Api-Key header set by the caller
    if (!opts.headers['X-Api-Key'] && !opts.headers['x-api-key']) {
      opts.headers['X-Api-Key'] = LISTENARR_API_KEY
    }
    return rawFetch(url, opts)
  }
  emitDiagnostic('discord.api.auth_configured')
}

// Compatibility shim: translate deprecated `flags: 64` option to `flags: 64`
// This avoids the runtime deprecation warning while keeping existing call sites unchanged.
try {
  if (Interaction && Interaction.prototype) {
    const EPHEMERAL_FLAG = 64
    ;['reply', 'editReply', 'deferReply'].forEach(fn => {
      const orig = Interaction.prototype[fn]
      if (typeof orig === 'function') {
        Interaction.prototype[fn] = function (options) {
          try {
            // When called with a string or without options, forward through
            if (!options || typeof options !== 'object') return orig.call(this, options)
            if (options.ephemeral) {
              const { ephemeral, ...rest } = options
              // If flags already present, keep them; otherwise set ephemeral flag.
              if (rest.flags) return orig.call(this, rest)
              return orig.call(this, Object.assign({}, rest, { flags: EPHEMERAL_FLAG }))
            }
          } catch (e) {
            // ignore shim errors and call original
          }
          return orig.call(this, options)
        }
      }
    })
  }
} catch (e) {
  // If we can't patch (older/newer discord.js shapes), ignore and let warnings surface
}

const SESSION_TIMEOUT_MS = 1000 * 60 * 10 // 10 minutes

// Determine Listenarr base URL with several fallbacks:
// 1) process.env.LISTENARR_URL
// 2) tools/discord-bot/.env (key LISTENARR_URL)
// 3) prompt the user (interactive) and persist to .env
// 4) fallback to http://localhost:4545
function readLocalEnvFile(envPath) {
  try {
    if (!fs.existsSync(envPath)) return null
    const txt = fs.readFileSync(envPath, 'utf8')
    const lines = txt.split(/\r?\n/)
    for (const line of lines) {
      const m = line.match(/^\s*LISTENARR_URL\s*=\s*(.+)\s*$/)
      if (m) return m[1].trim().replace(/^"|"$/g, '')
    }
  } catch (e) {
    // ignore
  }
  return null
}

function writeLocalEnvFile(envPath, url) {
  try {
    const content = `LISTENARR_URL=${url}\n`
    fs.writeFileSync(envPath, content, { encoding: 'utf8', flag: 'w' })
    emitDiagnostic('discord.config.url_saved')
  } catch (e) {
    emitDiagnostic('discord.config.url_save_failed')
  }
}

function promptForListenarrUrl(defaultUrl) {
  try {
    if (!process.stdin.isTTY) return defaultUrl
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
    return new Promise(resolve => {
      rl.question(`Enter Listenarr URL [${defaultUrl}]: `, answer => {
        rl.close()
        const val = (answer && answer.trim()) || defaultUrl
        resolve(val)
      })
    })
  } catch (e) {
    return Promise.resolve(defaultUrl)
  }
}

async function resolveListenarrUrl() {
  // env var takes precedence
  if (process.env.LISTENARR_URL && process.env.LISTENARR_URL.trim()) return process.env.LISTENARR_URL.trim()
  const envPath = path.join(__dirname, '.env')
  const local = readLocalEnvFile(envPath)
  if (local) return local
  // prompt interactively and persist
  const defaultUrl = 'http://localhost:4545'
  const chosen = await promptForListenarrUrl(defaultUrl)
  if (chosen && chosen.trim()) {
    writeLocalEnvFile(envPath, chosen.trim())
    return chosen.trim()
  }
  return defaultUrl
}

// listenarrUrl will be resolved at startup (may prompt once and write tools/discord-bot/.env)
let listenarrUrl = 'http://localhost:4545'
resolveListenarrUrl().then(u => { listenarrUrl = (u || listenarrUrl).replace(/\/$/, '') }).catch(() => {})
let listenarrApiVersion = normalizeApiVersion(process.env.LISTENARR_API_VERSION || '1')

function normalizeApiVersion(value) {
  const normalized = String(value || '').trim().replace(/^v/i, '')
  if (!normalized) return '1'
  if (/^\d+(?:\.0+)+$/.test(normalized)) return normalized.split('.')[0] || '1'
  return normalized
}

function applyApiVersionFromPayload(payload) {
  try {
    if (!payload || typeof payload !== 'object') return
    const next = normalizeApiVersion(payload.apiVersion || payload.ApiVersion || '')
    if (!next || next === listenarrApiVersion) return
    listenarrApiVersion = next
    emitDiagnostic('discord.api.version_updated')
  } catch {}
}

function buildApiUrl(endpoint) {
  const raw = String(endpoint || '').trim()
  if (!raw) return `${listenarrUrl.replace(/\/$/, '')}/api/v${listenarrApiVersion}`
  if (/^https?:\/\//i.test(raw)) return raw
  const withSlash = raw.startsWith('/') ? raw : `/${raw}`
  const normalized = withSlash.replace(/^\/api(?:\/v\d+(?:\.\d+)?)?/i, '')
  return `${listenarrUrl.replace(/\/$/, '')}/api/v${listenarrApiVersion}${normalized}`
}

let currentSettings = null
let client = null
let rest = null
let loggedInToken = null
let signalRConnection = null
// Whether the bot has Manage Messages permission in the configured channel. Set at runtime in ensureClient().
let canManageMessages = false

// In-memory session store for interactions: customId -> { metadata, timestamp }
const sessions = new Map()

// Antiforgery token cache for API requests that require X-XSRF-TOKEN
let cachedXsrfToken = null
let cachedXsrfTokenExpires = 0

async function fetchAntiforgeryTokenForBot() {
  // Return cached token if still valid (5 minutes)
  if (cachedXsrfToken && Date.now() < cachedXsrfTokenExpires) return cachedXsrfToken
  try {
    const resp = await fetch(buildApiUrl('/antiforgery/token'), { method: 'GET' })
    if (!resp.ok) {
      emitDiagnostic('discord.antiforgery.fetch_failed', { statusCode: resp.status })
      return null
    }
    const json = await resp.json()
    const token = json?.token || null
    if (token) {
      cachedXsrfToken = token
      cachedXsrfTokenExpires = Date.now() + (1000 * 60 * 5)
    }
    // Log for debugging
    emitDiagnostic('discord.antiforgery.fetched', { present: !!token })
    return token
  } catch (err) {
    emitDiagnostic('discord.antiforgery.fetch_error')
    return null
  }
}

function stripHtml(html) {
  if (!html) return ''
  // Sanitize HTML and return plain text (no tags)
  return sanitizeHtml(html, { allowedTags: [], allowedAttributes: {} }).trim()
}

function extractYear(dateString) {
  if (!dateString) return null
  try {
    // Handle ISO date strings like "2020-01-01T00:00:00.000Z"
    const date = new Date(dateString)
    if (!isNaN(date.getTime())) {
      return date.getFullYear().toString()
    }
    // Handle year-only strings or extract from date-like strings
    const yearMatch = dateString.match(/\b(19|20)\d{2}\b/)
    return yearMatch ? yearMatch[0] : null
  } catch {
    return null
  }
}

function makeSessionId() {
  return crypto.randomBytes(8).toString('hex')
}

function extractSeriesInfo(md) {
  if (!md) return null

  // Common shapes:
  // md.series -> string OR { name, position|number|index }
  // md.seriesName, md.seriesTitle -> string
  // md.seriesNumber, md.seriesPosition, md.seriesIndex -> number/string
  try {
    // direct string
    if (typeof md.series === 'string' && md.series.trim()) return md.series.trim()

    // series object
    if (md.series && typeof md.series === 'object') {
      const name = md.series.name || md.series.seriesName || md.series.title || md.series.series || null
      const pos = md.series.position || md.series.number || md.series.index || md.series.seriesPosition || null
      if (name) {
        if (pos !== null && pos !== undefined && String(pos).trim() !== '') return `${name} (Book ${pos})`
        return name
      }
    }

    // alternate top-level fields
    const altName = md.seriesName || md.seriesTitle || md.series_title || md.series_name
    const altPos = md.seriesNumber || md.seriesPosition || md.seriesIndex || md.series_number
    if (altName) {
      if (altPos !== null && altPos !== undefined && String(altPos).trim() !== '') return `${altName} (Book ${altPos})`
      return altName
    }

    return null
  } catch (err) {
    emitDiagnostic('discord.metadata.series_parse_failed')
    return null
  }
}

async function fetchSettings() {
  try {
    const resp = await fetch(buildApiUrl('/configuration/settings'))
    if (!resp.ok) {
      emitDiagnostic('discord.settings.http_failed', { statusCode: resp.status })
      return null
    }
    const settings = await resp.json()
    applyApiVersionFromPayload(settings)
    return settings
  } catch (err) {
    emitDiagnostic('discord.settings.fetch_failed')
    return null
  }
}

async function createSignalRConnection() {
  if (signalRConnection) {
    try { await signalRConnection.stop() } catch {}
  }

  const hubUrl = `${listenarrUrl.replace(/\/$/, '')}/hubs/settings`
  emitDiagnostic('discord.signalr.connecting')

  // Include API key as access token for SignalR negotiate when provided so the
  // hub negotiate endpoint accepts the connection in auth-required environments.
  const hubBuilder = new signalR.HubConnectionBuilder()
  if (LISTENARR_API_KEY) {
    hubBuilder.withUrl(hubUrl, { accessTokenFactory: () => LISTENARR_API_KEY })
  } else {
    hubBuilder.withUrl(hubUrl)
  }
  signalRConnection = hubBuilder
    .withAutomaticReconnect()
    .configureLogging(signalR.LogLevel.None)
    .build()

  signalRConnection.on('SettingsUpdated', async (settings) => {
    emitDiagnostic('discord.signalr.settings_updated')
    if (JSON.stringify(settings) !== JSON.stringify(currentSettings)) {
      currentSettings = settings
      await ensureClient(settings)
    }
  })

  signalRConnection.onclose(() => {
    emitDiagnostic('discord.signalr.closed')
  })

  signalRConnection.onreconnected(() => {
    emitDiagnostic('discord.signalr.reconnected')
  })

  try {
    await signalRConnection.start()
    emitDiagnostic('discord.signalr.connected')
  } catch (err) {
    emitDiagnostic('discord.signalr.connect_failed')
  }
}

async function updateBotAppearance(client, settings) {
  if (!client.user) return

  try {
    const updates = {}

    // Update username if configured
    if (settings.discordBotUsername && settings.discordBotUsername.trim()) {
      const newUsername = settings.discordBotUsername.trim()
      if (client.user.username !== newUsername) {
        updates.username = newUsername
        emitDiagnostic('discord.appearance.username_update')
      }
    }

    // Update avatar if configured
    if (settings.discordBotAvatar && settings.discordBotAvatar.trim()) {
      updates.avatar = settings.discordBotAvatar.trim()
      emitDiagnostic('discord.appearance.avatar_update')
    }

    // Apply updates if any changes needed
    if (Object.keys(updates).length > 0) {
      await client.user.setUsername(updates.username)
      if (updates.avatar) {
        // For avatar, we need to fetch the image and convert to buffer
        const avatarResponse = await fetch(updates.avatar)
        if (avatarResponse.ok) {
          const avatarBuffer = await avatarResponse.buffer()
          await client.user.setAvatar(avatarBuffer)
          emitDiagnostic('discord.appearance.avatar_updated')
        } else {
          emitDiagnostic('discord.appearance.avatar_fetch_failed')
        }
      }
      emitDiagnostic('discord.appearance.updated')
    }
  } catch (err) {
    emitDiagnostic('discord.appearance.update_failed')
  }
}

async function ensureClient(settings) {
  if (!settings?.discordBotEnabled) return
  if (!settings?.discordBotToken) {
    emitDiagnostic('discord.auth.token_missing')
    return
  }

  if (client && loggedInToken === settings.discordBotToken) return // already logged in

  // If there's a client logged in with a different token, destroy it first
  if (client) {
    try { await client.destroy() } catch {}
    client = null
    rest = null
    // Reset runtime permission flag when client changes
    canManageMessages = false
  }

  loggedInToken = settings.discordBotToken
  client = new Client({ intents: [GatewayIntentBits.Guilds] })
  rest = new REST({ version: '10' }).setToken(settings.discordBotToken)

  client.on('interactionCreate', async (interaction) => {
    try {
      if (interaction.type === InteractionType.ApplicationCommand) {
        // Slash command
        const group = settings.discordCommandGroupName || 'request'
        const sub = settings.discordCommandSubcommandName || 'audiobook'
        if (interaction.commandName === group && interaction.options.getSubcommand(false) === sub) {
          const title = interaction.options.getString('title') || ''
          const author = interaction.options.getString('author') || ''
          await handleSearchCommand(interaction, title, author)
        }
        // admin config command: set-channel
        // NOTE: temporarily disabled — uncomment to re-enable
        // if (interaction.commandName === 'request-config' && interaction.options.getSubcommand(false) === 'set-channel') {
        //   await handleSetChannelCommand(interaction)
        // }
        // debug command: request-debug perms
        // NOTE: temporarily disabled — uncomment to re-enable
        // if (interaction.commandName === 'request-debug' && interaction.options.getSubcommand(false) === 'perms') {
        //   await handleDebugCommand(interaction)
        // }
      } else if (interaction.isStringSelectMenu()) {
        if (interaction.customId.startsWith('listenarr_results_')) {
          await handleSelectMenuInteraction(interaction)
        } else if (interaction.customId.startsWith('quality_')) {
          await handleQualitySelectInteraction(interaction)
        }
      } else if (interaction.isButton()) {
        await handleButtonInteraction(interaction)
      }
    } catch (err) {
      emitDiagnostic('discord.interaction.failed')
      try { await interaction.reply({ content: 'An error occurred handling your interaction.', flags: 64 }) } catch {}
    }
  })

  client.once('clientReady', () => {
    emitDiagnostic('discord.client.ready')
  })

  await client.login(settings.discordBotToken)

  // Update bot appearance if configured
  await updateBotAppearance(client, settings)

  // Permission check: warn if the bot is configured to post in a channel but lacks Manage Messages
  try {
    if (settings.discordChannelId) {
      const channel = await client.channels.fetch(settings.discordChannelId).catch(() => null)
      if (channel) {
        const perms = channel.permissionsFor(client.user)
        // Set runtime flag based on actual permissions
        canManageMessages = !!(perms && perms.has(PermissionsBitField.Flags.ManageMessages))
        if (!canManageMessages) {
            emitDiagnostic('discord.permissions.manage_messages_missing')

            emitDiagnostic('discord.permissions.grant_manage_messages')
          } else {
            emitDiagnostic('discord.permissions.manage_messages_present')

          }
      }
    }
  } catch (err) {
    emitDiagnostic('discord.permissions.check_failed')
  }

  // Register slash command
  await registerCommands(settings)
}

async function registerCommands(settings) {
  const appId = settings.discordApplicationId
  if (!appId) {
    emitDiagnostic('discord.commands.application_id_missing')
    return
  }

  const group = (settings.discordCommandGroupName || 'request').toLowerCase()
  const sub = (settings.discordCommandSubcommandName || 'audiobook').toLowerCase()

  // Build a command with a subcommand 'audiobook' with title and author options (at least one required)
  const command = new SlashCommandBuilder()
    .setName(group)
    .setDescription('Request items')
    .addSubcommand(sc => sc.setName(sub).setDescription('Request an audiobook')
      .addStringOption(o => o.setName('title').setDescription('Title to search for').setRequired(false))
      .addStringOption(o => o.setName('author').setDescription('Author to search for').setRequired(false)))

  try {
    if (settings.discordGuildId) {
      emitDiagnostic('discord.commands.registering', { guild: true })
      // Commented out admin/debug commands for now: only register the main request command
      await rest.put(Routes.applicationGuildCommands(appId, settings.discordGuildId), { body: [command.toJSON()] })
    } else {
      emitDiagnostic('discord.commands.registering', { guild: false })
      // Commented out admin/debug commands for now: only register the main request command
      await rest.put(Routes.applicationCommands(appId), { body: [command.toJSON()] })
    }
    emitDiagnostic('discord.commands.registered')
  } catch (err) {
    emitDiagnostic('discord.commands.registration_failed', { statusCode: Number.isInteger(err?.status) && err.status >= 100 && err.status <= 599 ? err.status : null })
  }
}

async function handleSearchCommand(interaction, title, author) {
  // If a channel is configured in Listenarr settings, only allow commands from that channel
  if (currentSettings?.discordChannelId && interaction.channelId !== currentSettings.discordChannelId) {
    try { await interaction.reply({ content: `This bot is configured to only respond in <#${currentSettings.discordChannelId}>.`, flags: 64 }) } catch {}
    return
  }

  // Validate that at least one field is provided
  if (!title && !author) {
    try { await interaction.reply({ content: 'Please provide at least a title or author to search for.', flags: 64 }) } catch {}
    return
  }

  await interaction.deferReply({ flags: 64 })

  // Build intelligent query with prefixes based on what was provided
  let query = ''
  if (author && title) {
    query = `AUTHOR:${author} TITLE:${title}`
  } else if (author) {
    query = `AUTHOR:${author}`
  } else if (title) {
    query = `TITLE:${title}`
  }

  // Call Listenarr search by title
  try {
    const resp = await fetch(buildApiUrl(`/search/title?query=${encodeURIComponent(query)}&limit=10`))
    if (!resp.ok) {
      emitDiagnostic('discord.search.http_failed', { statusCode: resp.status })
      await interaction.editReply({ content: `Search failed: ${resp.status}` })
      return
    }

    // Read body as text first to allow better error logging on invalid JSON
    const bodyText = await resp.text()
    let results = null
    try {
      results = JSON.parse(bodyText)
    } catch (parseErr) {
      // Record the failure without including the response body.
      // Never log untrusted response content or parser exception details.

      emitDiagnostic('discord.search.parse_failed')
      await interaction.editReply({ content: 'Search failed while parsing server response. See server logs.' })
      return
    }

    if (!results || results.length === 0) {
      await interaction.editReply({ content: 'No results found.' })
      return
    }

    // Build select menu options defensively so a single malformed result doesn't break everything
    const options = []
    const sliced = results.slice(0, 10)
    for (let idx = 0; idx < sliced.length; idx++) {
      const r = sliced[idx]
      try {
        const md = r.metadata || r || {}
        const titleLabel = (md.title || r.title || 'Unknown')
        // Normalize to string
        const titleStr = (typeof titleLabel === 'string') ? titleLabel : JSON.stringify(titleLabel)

        // Extract authors/narrators safely
        let authors = ''
        if (Array.isArray(md.authors)) {
          const first = md.authors[0]
          if (first && typeof first === 'object' && first.name) authors = md.authors.map(a => a.name).join(', ')
          else authors = md.authors.map(a => String(a)).join(', ')
        } else if (Array.isArray(md.narrators)) {
          const first = md.narrators[0]
          if (first && typeof first === 'object' && first.name) authors = md.narrators.map(n => n.name).join(', ')
          else authors = md.narrators.map(n => String(n)).join(', ')
        }

  const year = md.publishYear || (md.releaseDate ? extractYear(md.releaseDate) : '') || ''
  const seriesInfo = extractSeriesInfo(md) || ''
  // Include series in the label so users can see it when choosing
  const label = `${titleStr}${seriesInfo ? ` — ${seriesInfo}` : ''}${authors ? ` by ${authors}` : ''}${year ? ` (${year})` : ''}`.slice(0, 100)
        const value = md.asin || r.asin || `idx:${idx}`
        if (label && value) options.push({ label, value })
      } catch (optErr) {

        emitDiagnostic('discord.search.option_failed', { index: idx })
        // skip this option
      }
    }

    if (!options.length) {
      await interaction.editReply({ content: 'No valid results found to select.' })
      return
    }
    // If there is only one result, skip the select menu and show the confirm embed directly
    if (results.length === 1) {
      const md = results[0].metadata || results[0]

  // Save to a new session id for confirm flow
  const confirmSessionId = `confirm_${makeSessionId()}`
  // Store the interaction token so we can delete the ephemeral reply later (if needed)
  const appIdForEphemeral = (currentSettings && currentSettings.discordApplicationId) || process.env.DISCORD_APPLICATION_ID || process.env.DISCORD_APP_ID || (client && client.application && client.application.id)
  sessions.set(confirmSessionId, { metadata: md, timestamp: Date.now(), requestingUserId: interaction.user?.id, ephemeralReplyToken: interaction.token, ephemeralAppId: appIdForEphemeral })
      emitDiagnostic('discord.session.single_result')

      // Fetch quality profiles
      let profiles = []
      try {
        const qp = await fetch(buildApiUrl('/qualityprofile'))
        if (qp.ok) profiles = await qp.json()
      } catch (err) {
        emitDiagnostic('discord.quality.fetch_failed')
      }

      const embed = new EmbedBuilder()
        .setTitle(md.title || 'Unknown')
        .setDescription(stripHtml(md.description || '').slice(0, 2048))
      if (md.imageUrl) embed.setThumbnail(md.imageUrl)
      if (md.authors) {
        const authors = md.authors || []
        const authorNames = authors.map(a => typeof a === 'object' ? a.name : a).filter(name => name).slice(0, 3)
        embed.addFields({ name: 'Author(s)', value: authorNames.join(', ') || 'Unknown' })
      }
      if (md.narrators) {
        const narrators = md.narrators || []
        const narratorNames = narrators.map(n => typeof n === 'object' ? n.name : n).filter(name => name).slice(0, 3)
        embed.addFields({ name: 'Narrator(s)', value: narratorNames.join(', ') || 'Unknown' })
      }
      if (md.publisher) {
        embed.addFields({ name: 'Publisher', value: (md.publisher || 'Unknown').toString() })
      }
      const publishYear = md.publishYear || extractYear(md.releaseDate)
      if (publishYear) embed.addFields({ name: 'Published Year', value: publishYear })
      const seriesInfo = extractSeriesInfo(md)
      if (seriesInfo) embed.addFields({ name: 'Series', value: seriesInfo })

      const qpOptions = (profiles || []).map(p => ({ label: p.name, value: String(p.id) }))
      const qpSelect = new StringSelectMenuBuilder()
        .setCustomId(`quality_${confirmSessionId}`)
        .setPlaceholder('Choose quality profile (optional)')
        .addOptions(qpOptions.length ? qpOptions : [{ label: 'Default', value: '0' }])

      // Check whether this audiobook already exists in the library
      let existingBook = null
      try {
        const asin = md.asin || md.Asin || md.ASIN
        if (asin) {
          const lb = await fetch(buildApiUrl(`/library/by-asin/${encodeURIComponent(asin)}`))
          if (lb.ok) existingBook = await lb.json()
        }
      } catch (err) {
        emitDiagnostic('discord.library.lookup_failed')
      }

      // Build the confirm button; if the book exists, show green 'Already Added!' or 'Available!'
      let confirmButton = new ButtonBuilder()
        .setCustomId(confirmSessionId)
        .setLabel('Request')
        .setStyle(ButtonStyle.Primary)

      if (existingBook) {
        const hasFiles = Array.isArray(existingBook.files) && existingBook.files.length > 0
        if (hasFiles) {
          confirmButton = new ButtonBuilder()
            .setCustomId(confirmSessionId)
            .setLabel('Available!')
            .setStyle(ButtonStyle.Success)
            .setDisabled(true)
        } else {
          confirmButton = new ButtonBuilder()
            .setCustomId(confirmSessionId)
            .setLabel('Already Added!')
            .setStyle(ButtonStyle.Success)
            .setDisabled(true)
        }
      }

      const row1 = new ActionRowBuilder().addComponents(qpSelect)
      const row2 = new ActionRowBuilder().addComponents(confirmButton)

      // Post the confirm embed as a regular channel message (non-ephemeral) so it can be deleted later
      try {
        // Show the confirm embed ephemerally to the user (do not post non-ephemeral messages)
        try {
          await interaction.editReply({ content: 'See details below. Optionally choose a quality profile, then press Request.', embeds: [embed], components: [row1, row2] })
        } catch (err) {
          // If editing the deferred ephemeral reply fails, fall back to replying ephemerally
          try { await interaction.reply({ content: 'See details below. Optionally choose a quality profile, then press Request.', embeds: [embed], components: [row1, row2], flags: 64 }) } catch {}
        }
      } catch (err) {
        emitDiagnostic('discord.interaction.confirm_fallback')
        try { await interaction.editReply({ content: 'See details below. Optionally choose a quality profile, then press Request.', embeds: [embed], components: [row1, row2] }) } catch {}
      }

      cleanupSessions()
      return
    }

    const select = new StringSelectMenuBuilder()
      .setCustomId(`listenarr_results_${makeSessionId()}`)
      .setPlaceholder('Select a book')
      .addOptions(options)

    // store mapping from session id -> results list for later resolution
  const id = select.data?.custom_id || select.data?.customId || select.customId
  sessions.set(id, { results, timestamp: Date.now(), requestingUserId: interaction.user?.id })
    emitDiagnostic('discord.session.results_created', { count: results.length })

    const row = new ActionRowBuilder().addComponents(select)
    // Post the select menu as a regular channel message so the resulting confirm can be deleted
      try {
        // Post the select menu ephemerally to the interacting user (do not post to channel)
        try {
          const s = sessions.get(id) || {}
          s.requestingUserId = interaction.user?.id
          s.timestamp = Date.now()
          s.results = results
          sessions.set(id, s)
          await interaction.editReply({ content: 'Select a result from the list below:', components: [row] })
        } catch (err) {
          emitDiagnostic('discord.interaction.ephemeral_select_failed')
          try { await interaction.editReply({ content: 'Select a result from the list below:' }) } catch {}
        }
    } catch (err) {
      emitDiagnostic('discord.interaction.select_fallback')
      try { await interaction.editReply({ content: 'Select a result from the list below:', components: [row] }) } catch {}
    }

    // Cleanup stale sessions periodically
    cleanupSessions()
  } catch (err) {
    // Record the failure without including the exception or query.

    emitDiagnostic('discord.search.failed')
    await interaction.editReply({ content: 'Search failed. See server logs.' })
  }
}

async function handleSelectMenuInteraction(interaction) {
  const customId = interaction.customId
  const session = sessions.get(customId)
  if (!session) {
    await interaction.reply({ content: 'Session expired or invalid. Please run the command again.', flags: 64 })
    return
  }

  const selected = interaction.values && interaction.values[0]
  if (!selected) {
    await interaction.reply({ content: 'No selection made.', flags: 64 })
    return
  }

  // Resolve metadata by asin or index
  let metadata = null
  if (selected.startsWith('idx:')) {
    const idx = parseInt(selected.split(':')[1], 10)
    metadata = session.results[idx]?.metadata || session.results[idx]
  } else {
    // fetch metadata endpoint
    try {
      const asin = selected
      // Deprecated route replaced by /api/v{version}/metadata/{asin}; keep compatibility header-wise
      const resp = await fetch(buildApiUrl(`/metadata/${encodeURIComponent(asin)}`))
      if (resp.ok) {
        const data = await resp.json()
        metadata = data.metadata || data
      } else {
        // Fall back: try the explicit Audible metadata route
        const fallback = await fetch(buildApiUrl(`/metadata/audible/${encodeURIComponent(asin)}`))
        if (fallback.ok) {
          metadata = await fallback.json()
        }
      }
    } catch (err) {
      emitDiagnostic('discord.metadata.fetch_failed')
    }

    // If API metadata fetch failed, fall back to search result metadata
    if (!metadata) {
      // Find the original search result by ASIN
      const originalResult = session.results.find(r => (r.metadata?.asin || r.asin) === selected)
      if (originalResult) {
        metadata = originalResult.metadata || originalResult
        emitDiagnostic('discord.metadata.fallback')
      }
    }
  }

  if (!metadata) {
    await interaction.reply({ content: 'Failed to load metadata for the selected item.', flags: 64 })
    return
  }

  // Save to a new session id for confirm flow; carry over ack/message IDs from the results session so we can clean them up later
  const confirmSessionId = `confirm_${makeSessionId()}`
  // Store the interaction token so we can delete the ephemeral reply later (if needed)
  const appIdForEphemeral2 = (currentSettings && currentSettings.discordApplicationId) || process.env.DISCORD_APPLICATION_ID || process.env.DISCORD_APP_ID || (client && client.application && client.application.id)
  sessions.set(confirmSessionId, { metadata, timestamp: Date.now(), ackMessageId: session.ackMessageId, messageId: session.messageId, ephemeralReplyToken: interaction.token, ephemeralAppId: appIdForEphemeral2 })
  emitDiagnostic('discord.session.confirm_created')

  // Fetch quality profiles
  let profiles = []
  try {
    const qp = await fetch(buildApiUrl('/qualityprofile'))
    if (qp.ok) profiles = await qp.json()
  } catch (err) {
    emitDiagnostic('discord.quality.fetch_failed')
  }

  const embed = new EmbedBuilder()
    .setTitle(metadata.title || 'Unknown')
    .setDescription(stripHtml(metadata.description || '').slice(0, 2048))
  if (metadata.imageUrl) embed.setThumbnail(metadata.imageUrl)
  if (metadata.authors) {
    const authors = metadata.authors || []
    const authorNames = authors.map(a => typeof a === 'object' ? a.name : a).filter(name => name).slice(0, 3)
    embed.addFields({ name: 'Author(s)', value: authorNames.join(', ') || 'Unknown' })
  }
  if (metadata.narrators) {
    const narrators = metadata.narrators || []
    const narratorNames = narrators.map(n => typeof n === 'object' ? n.name : n).filter(name => name).slice(0, 3)
    embed.addFields({ name: 'Narrator(s)', value: narratorNames.join(', ') || 'Unknown' })
  }
  if (metadata.publisher) {
    embed.addFields({ name: 'Publisher', value: (metadata.publisher || 'Unknown').toString() })
  }
  // Try publishYear first, then extract from releaseDate
  const publishYear = metadata.publishYear || extractYear(metadata.releaseDate)
  if (publishYear) {
    embed.addFields({ name: 'Published Year', value: publishYear })
  }

  // Series information (if available)
  const seriesInfo = extractSeriesInfo(metadata)
  if (seriesInfo) {
    embed.addFields({ name: 'Series', value: seriesInfo })
  }

  // Quality select
  const qpOptions = (profiles || []).map(p => ({ label: p.name, value: String(p.id) }))
  const qpSelect = new StringSelectMenuBuilder()
    .setCustomId(`quality_${confirmSessionId}`)
    .setPlaceholder('Choose quality profile (optional)')
    .addOptions(qpOptions.length ? qpOptions : [{ label: 'Default', value: '0' }])

  // Check whether this audiobook already exists in the library
  let existingBook = null
  try {
    const asin = metadata.asin || metadata.Asin || metadata.ASIN
    if (asin) {
      const lb = await fetch(buildApiUrl(`/library/by-asin/${encodeURIComponent(asin)}`))
      if (lb.ok) existingBook = await lb.json()
    }
  } catch (err) {
    emitDiagnostic('discord.library.lookup_failed')
  }

  // Button should use the same session key we stored (confirmSessionId).
  let confirmButton = new ButtonBuilder()
    .setCustomId(confirmSessionId)
    .setLabel('Request')
    .setStyle(ButtonStyle.Primary)

  // If the audiobook exists, show a green button and mark appropriately
  if (existingBook) {
    const hasFiles = Array.isArray(existingBook.files) && existingBook.files.length > 0
    if (hasFiles) {
      confirmButton = new ButtonBuilder()
        .setCustomId(confirmSessionId)
        .setLabel('Available!')
        .setStyle(ButtonStyle.Success)
        .setDisabled(true)
    } else {
      confirmButton = new ButtonBuilder()
        .setCustomId(confirmSessionId)
        .setLabel('Already Added!')
        .setStyle(ButtonStyle.Success)
        .setDisabled(true)
    }
  }

  const row1 = new ActionRowBuilder().addComponents(qpSelect)
  const row2 = new ActionRowBuilder().addComponents(confirmButton)

  // Show the confirm embed ephemerally to the user who selected the result
  try {
    await interaction.update({ content: 'See details below. Optionally choose a quality profile, then press Request.', embeds: [embed], components: [row1, row2] })
  } catch (err) {
    // Fallback to replying ephemerally if update fails
    try { await interaction.reply({ content: 'See details below. Optionally choose a quality profile, then press Request.', embeds: [embed], components: [row1, row2], flags: 64 }) } catch (e) {}
  }
}

async function handleQualitySelectInteraction(interaction) {
  // Clean up old sessions first
  cleanupSessions()

  // Extract the confirm session ID from the quality select customId
  // customId is 'quality_confirm_${sessionId}', so we need to remove 'quality_' prefix
  const confirmSessionId = interaction.customId.replace('quality_', '')
  emitDiagnostic('discord.quality.session_lookup')
  const session = sessions.get(confirmSessionId)
  if (!session) {
    emitDiagnostic('discord.session.not_found')

    await interaction.reply({ content: 'Session expired or invalid. Please run the command again.', flags: 64 })
    return
  }

  // Store the selected quality profile in the session
  const selectedQualityId = interaction.values && interaction.values[0]
  session.selectedQualityId = selectedQualityId ? Number(selectedQualityId) : 0
  emitDiagnostic('discord.quality.selected')

  // Update the session timestamp
  session.timestamp = Date.now()

  // Acknowledge the interaction (required for select menus)
  await interaction.deferUpdate()
}

async function handleButtonInteraction(interaction) {
  // Clean up old sessions first
  cleanupSessions()

  const customId = interaction.customId
  emitDiagnostic('discord.interaction.button_received')
  if (!customId.startsWith('confirm_')) {
    await interaction.reply({ content: 'Unknown confirmation action', flags: 64 })
    return
  }

  // The customId is already 'confirm_${sessionId}', which matches how we stored it
  const session = sessions.get(customId)
  emitDiagnostic('discord.session.lookup', { found: !!session })
  if (!session) {
    emitDiagnostic('discord.session.not_found')

    await interaction.reply({ content: 'Session expired. Please run the command again.', flags: 64 })
    return
  }

  emitDiagnostic('discord.session.confirm_found')

  // Update session timestamp to prevent cleanup
  session.timestamp = Date.now()

  // Prevent double-processing: if a request is already being handled for this session, inform the user
  if (session.processing) {
    try {
      await interaction.reply({ content: 'Request is already being processed. Please wait a moment.', flags: 64 })
    } catch {}
    return
  }
  // Mark as processing so subsequent clicks are rejected
  session.processing = true

  // Acknowledge the interaction to give us time to perform API calls and update the original message.
  // We will update the message later via editReply().
  let didDefer = false
  try {
    // Immediately disable components on the original message to prevent double-clicks
    try {
      if (interaction.message && interaction.message.edit) {
        const disabledComponents = (interaction.message.components || []).map(row => ({
          type: row.type,
          components: (row.components || []).map(c => {
            // c may already be a plain object or a MessageComponent; copy and set disabled
            const data = (typeof c.toJSON === 'function') ? c.toJSON() : Object.assign({}, c)
            data.disabled = true
            return data
          })
        }))
        // best-effort edit; ignore errors (may fail if message is ephemeral or permissions missing)
        await interaction.message.edit({ components: disabledComponents }).catch(() => {})
      }
    } catch (e) {
      // ignore
    }

    await interaction.deferUpdate()
    didDefer = true
  } catch (e) {
    // If defer fails, we'll fall back to replying directly later
    didDefer = false
  }

  // Use the selected quality profile from the session (defaults to 0 if not selected)
  const qualityProfileId = session.selectedQualityId !== undefined ? session.selectedQualityId : 0
  emitDiagnostic('discord.quality.profile_resolved', { present: qualityProfileId != null })

  // Make API call to add to library
  try {
  // Deep-clone the metadata so we don't mutate the session object
    const clonedMeta = JSON.parse(JSON.stringify(session.metadata || {}))

    // Helper to normalize array entries to strings (authors, narrators, genres, tags)
    function normalizeStringArray(arr) {
      if (!arr) return undefined
      if (!Array.isArray(arr)) return undefined
      const out = arr.map(a => {
        if (a === null || a === undefined) return null
        if (typeof a === 'string') return a
        if (typeof a === 'object') {
          // Common shapes: { name: 'Foo' } or { author: 'Foo' }
          if (a.name) return String(a.name)
          if (a.author) return String(a.author)
          if (a.authorName) return String(a.authorName)
          if (a.narrator) return String(a.narrator)
          // Fallback to JSON string
          try { return JSON.stringify(a) } catch { return String(a) }
        }
        return String(a)
      }).filter(x => x !== null && x !== undefined)
      return out.length ? out : undefined
    }

    clonedMeta.authors = normalizeStringArray(clonedMeta.authors) || normalizeStringArray(clonedMeta.Authors) || clonedMeta.authors
    clonedMeta.narrators = normalizeStringArray(clonedMeta.narrators) || normalizeStringArray(clonedMeta.Narrators) || clonedMeta.narrators
    clonedMeta.genres = normalizeStringArray(clonedMeta.genres) || normalizeStringArray(clonedMeta.Genres) || clonedMeta.genres
    clonedMeta.tags = normalizeStringArray(clonedMeta.tags) || normalizeStringArray(clonedMeta.Tags) || clonedMeta.tags

    // Normalize series: server expects a string (AudibleBookMetadata.Series)
    function normalizeSeriesField(m) {
      if (!m) return undefined
      const s = m.series || m.Series || m.seriesName || m.seriesTitle || m.SeriesName || m.SeriesTitle
      if (!s) return undefined
      if (typeof s === 'string') return s
      if (typeof s === 'object') {
        // Common object shapes: { name: 'Series Name', position: 1 }
        if (s.name) return String(s.name)
        if (s.title) return String(s.title)
        if (s.series) return String(s.series)
        // Fallback: try to stringify
        try { return JSON.stringify(s) } catch { return String(s) }
      }
      return String(s)
    }

    clonedMeta.series = normalizeSeriesField(clonedMeta)
    // Normalize series number if present
    const seriesNum = clonedMeta.seriesNumber || clonedMeta.series_position || clonedMeta.seriesPosition || clonedMeta.seriesIndex || clonedMeta.SeriesNumber
    if (seriesNum !== undefined && seriesNum !== null) clonedMeta.seriesNumber = String(seriesNum)

    // Ensure publish year is a string when present
    if (clonedMeta.publishYear === undefined && clonedMeta.PublishYear) clonedMeta.publishYear = String(clonedMeta.PublishYear)
    if (clonedMeta.publishYear && typeof clonedMeta.publishYear !== 'string') clonedMeta.publishYear = String(clonedMeta.publishYear)

    // Normalize isbn: server expects List<string>, but Audible metadata may send a plain string
    if (clonedMeta.isbn !== undefined) {
      if (!Array.isArray(clonedMeta.isbn)) {
        clonedMeta.isbn = clonedMeta.isbn ? [String(clonedMeta.isbn)] : []
      }
    } else {
      clonedMeta.isbn = []
    }

    // Normalize series: if it was stringified as "[]" or similar, treat it as null/undefined
    if (typeof clonedMeta.series === 'string') {
      const trimmed = clonedMeta.series.trim()
      if (trimmed === '[]' || trimmed === '{}' || trimmed === 'null' || trimmed === '') {
        clonedMeta.series = undefined
      }
    }

    const body = {
      metadata: clonedMeta,
      monitored: true,
      qualityProfileId: qualityProfileId || undefined,
      autoSearch: true
    }
    // Generate an idempotency key for this request so the server can deduplicate retries
    const idempotencyKey = crypto.randomBytes(12).toString('hex')
    emitDiagnostic('discord.library.add_started')
    const resp = await fetch(buildApiUrl('/library/add'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
      body: JSON.stringify(body)
    })
    if (!resp.ok) {
      // Read body once — node-fetch v3 bodies are single-use streams
      const txt = await resp.text().catch(() => '')
      // If server rejects due to missing CSRF, try fetching antiforgery token and retry once
      if (resp.status === 400 && txt && txt.includes('CSRF')) {
        emitDiagnostic('discord.library.csrf_retry')
        const xsrf = await fetchAntiforgeryTokenForBot()
        if (xsrf) {
          const retryResp = await fetch(buildApiUrl('/library/add'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-XSRF-TOKEN': xsrf, 'Idempotency-Key': idempotencyKey },
            body: JSON.stringify(body)
          })
          if (!retryResp.ok) {
            emitDiagnostic('discord.library.retry_failed', { statusCode: retryResp.status })
            if (didDefer) await interaction.editReply({ content: `Failed to request book: ${retryResp.status}` })
            else await interaction.reply({ content: `Failed to request book: ${retryResp.status}`, flags: 64 })
            return
          }
          emitDiagnostic('discord.library.retry_succeeded', { statusCode: retryResp.status })
          const json2 = await retryResp.json()
          // Friendly response: show title and first author instead of internal id
          const addedTitle2 = session.metadata?.title || json2.audiobook?.title || 'Unknown Title'
          let addedAuthor2 = 'Unknown Author'
          const sourceAuthors2 = session.metadata?.authors || session.metadata?.Authors || json2.audiobook?.authors || json2.audiobook?.Authors
          if (Array.isArray(sourceAuthors2) && sourceAuthors2.length) {
            addedAuthor2 = typeof sourceAuthors2[0] === 'object' ? (sourceAuthors2[0].name || String(sourceAuthors2[0])) : String(sourceAuthors2[0])
          } else if (typeof sourceAuthors2 === 'string') addedAuthor2 = sourceAuthors2
          // Update the message with success text and change button to green "Added"
          const successButton2 = new ButtonBuilder()
            .setCustomId('added') // dummy, since disabled
            .setLabel('Added')
            .setStyle(ButtonStyle.Success)
            .setDisabled(true)
          const successRow2 = new ActionRowBuilder().addComponents(successButton2)
          if (didDefer) await interaction.editReply({ content: `Request submitted! Added ${addedTitle2} by ${addedAuthor2}.`, components: [successRow2] })
          else await interaction.reply({ content: `Request submitted! Added ${addedTitle2} by ${addedAuthor2}.`, components: [successRow2], flags: 64 })
          return
        }
      }
      emitDiagnostic('discord.library.add_failed', { statusCode: resp.status })
      if (didDefer) await interaction.editReply({ content: `Failed to request book: ${resp.status}` })
      else await interaction.reply({ content: `Failed to request book: ${resp.status}`, flags: 64 })
      return
    }
    const json = await resp.json()
    emitDiagnostic('discord.library.add_succeeded')
    const addedTitle = session.metadata?.title || json.audiobook?.title || 'Unknown Title'
    let addedAuthor = 'Unknown Author'
    const sourceAuthors = session.metadata?.authors || session.metadata?.Authors || json.audiobook?.authors || json.audiobook?.Authors
    if (Array.isArray(sourceAuthors) && sourceAuthors.length) {
      addedAuthor = typeof sourceAuthors[0] === 'object' ? (sourceAuthors[0].name || String(sourceAuthors[0])) : String(sourceAuthors[0])
    } else if (typeof sourceAuthors === 'string') addedAuthor = sourceAuthors
    // Update the message with success text and change button to green "Added"
    const successButton = new ButtonBuilder()
      .setCustomId('added') // dummy, since disabled
      .setLabel('Added')
      .setStyle(ButtonStyle.Success)
      .setDisabled(true)
    const successRow = new ActionRowBuilder().addComponents(successButton)
    if (didDefer) await interaction.editReply({ content: `Request submitted! Added ${addedTitle} by ${addedAuthor}.`, components: [successRow] })
    else await interaction.reply({ content: `Request submitted! Added ${addedTitle} by ${addedAuthor}.`, components: [successRow], flags: 64 })
  } catch (err) {
    emitDiagnostic('discord.library.submit_failed')
    try {
      if (didDefer) await interaction.editReply({ content: 'Failed to submit request. See server logs.' })
      else await interaction.reply({ content: 'Failed to submit request. See server logs.', flags: 64 })
    } catch {}
  } finally {
    // Clear processing flag so the session can be used again if needed
    try { delete session.processing } catch {}
  }
}

function cleanupSessions() {
  const now = Date.now()
  const beforeCount = sessions.size
  emitDiagnostic('discord.session.cleanup_started', { count: beforeCount })
  for (const [k, v] of sessions.entries()) {
    if (now - v.timestamp > SESSION_TIMEOUT_MS) {

      sessions.delete(k)
    }
  }
  const afterCount = sessions.size
  if (beforeCount !== afterCount) {
    emitDiagnostic('discord.session.cleanup_completed', { count: beforeCount - afterCount, remaining: afterCount })
  } else {
    emitDiagnostic('discord.session.cleanup_completed', { count: 0, remaining: afterCount })
  }
}

async function start() {
  emitDiagnostic('discord.bot.starting')
  // Resolve the Listenarr URL synchronously from env/.env before making any requests.
  // This avoids a race where the module-level resolver runs async and the initial
  // fetchSettings() call happens with the default 'http://localhost:4545'.
  try {
    const resolved = await resolveListenarrUrl()
    if (resolved && resolved.trim()) listenarrUrl = resolved.trim().replace(/\/$/, '')
  } catch (e) {
    // ignore and fall back to existing value
  }

  // initial fetch (now guaranteed to use the resolved listenarrUrl)
  currentSettings = await fetchSettings()
  if (currentSettings) await ensureClient(currentSettings)

  // Establish SignalR connection for real-time settings updates
  await createSignalRConnection()

  // Graceful shutdown
  process.on('SIGINT', async () => {
    emitDiagnostic('discord.bot.stopping')
    if (signalRConnection) {
      try { await signalRConnection.stop() } catch {}
    }
    if (client) {
      try { await client.destroy() } catch {}
    }
    process.exit(0)
  })

  process.on('SIGTERM', async () => {
    emitDiagnostic('discord.bot.stopping')
    if (signalRConnection) {
      try { await signalRConnection.stop() } catch {}
    }
    if (client) {
      try { await client.destroy() } catch {}
    }
    process.exit(0)
  })
}

start().catch(() => emitDiagnostic('discord.bot.start_failed'))
