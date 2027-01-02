<p align="center">
  <img src=".github/logo-full.png" alt="Listenarr Logo" width="600">
</p>

<p align="center">
  <strong>Automated Audiobook Collection Management</strong>
</p>

<p align="center">
  <a href="https://github.com/Listenarrs/Listenarr/releases"><img alt="Release" src="https://img.shields.io/github/v/release/Listenarrs/Listenarr?style=flat-square"></a>
  <a href="LICENSE"><img alt="License" src="https://img.shields.io/badge/license-AGPL--3.0-blue?style=flat-square"></a>
  <a href="https://github.com/Listenarrs/Listenarr/releases"><img alt="Downloads" src="https://img.shields.io/github/downloads/Listenarrs/Listenarr/total?style=flat-square"></a>
  <a href="https://hub.docker.com/r/therobbiedavis/listenarr"><img alt="Docker Hub Pulls" src="https://img.shields.io/docker/pulls/therobbiedavis/listenarr.svg"></a>
  <a href="https://github.com/Listenarrs/Listenarr/pkgs/container/listenarr"><img alt="GHCR" src="https://img.shields.io/badge/ghcr.io-listenarr-181717?style=flat-square&logo=github"></a>
  <a href="https://hub.docker.com/r/therobbiedavis/listenarr"><img alt="Docker Hub Mirror" src="https://img.shields.io/badge/docker%20hub-mirror-0db7ed?style=flat-square&logo=docker"></a>
  <a href="#backers"><img alt="Open Collective Backers" src="https://opencollective.com/listenarr/backers/badge.svg"></a>
  <a href="#sponsors"><img alt="Open Collective Sponsors" src="https://opencollective.com/listenarr/sponsors/badge.svg"></a>
</p>

---

Listenarr is a fast, feature-rich, cross-platform audiobook management server. Built with a focus on being a complete solution for all your audiobook downloading needs. Set up your own server and get ready to streamline your audiobook listening!

<p align="center">
  <a href="https://github.com/Listenarrs/Listenarr/tree/canary/preview-images">
    <img src="preview-images/audiobooks.png" alt="Homepage">
  </a>
</p>

## What Listenarr Provides

- [x] **Serve up Audiobooks** from multiple sources (torrents, NZBs) with support for various formats (MP3, M4A, M4B, FLAC, AAC, OGG, OPUS)
- [x] **First-class responsive web interface** that works great on any device (phone, tablet, desktop)
- [x] **Rich metadata support** with automatic enrichment from Audible and Amazon
- [x] **External API integration** for searching across multiple torrent and NZB indexers simultaneously
- [x] **Download management** with support for popular clients (qBittorrent, Transmission, Deluge, SABnzbd, NZBGet)
- [x] **Real-time monitoring** of download progress and status
- [x] **Intelligent file organization** with customizable naming patterns
- [ ] **Full localization support** Soon™️

To see what's coming up, check out our [Roadmap](#roadmap)! If you have a suggestion or feature request, please submit them in [Discussions](https://github.com/Listenarrs/Listenarr/discussions)

## Notice

> [!WARNING]
> Listenarr is being actively developed and should be considered **beta software**. There may be security exploits despite best efforts. Expose this software to the internet at your own risk. The platform may be subject to changes as it is being built out. You may experience data loss and need to restart. The Listenarr team strives to avoid any data loss, but please maintain backups of important data.

## Disclaimer

This app is coded with AI assistance. I started this because my wife (an avid audiobook listener) was reading through multiple series quickly and I wanted an automated way for her to request, download, and listen to new audiobooks. I am a front-end developer and I don't know C#, so I took this as an opportunity to learn and started this project.

> [!NOTE]  
> This is just a fun a side project that solved a need for me; it is not my main priority. I will choose my work, family, and mental health before this project.

## Support

[![Discord](https://img.shields.io/badge/Discord-Join-7289DA?style=flat-square&logo=discord)](https://discord.gg/CwZ2Sqp9NF) [![GitHub Issues](https://img.shields.io/badge/GitHub-Issues-red?style=flat-square&logo=github)](https://github.com/Listenarrs/Listenarr/issues)

Join our community on Discord for help, announcements, and discussion: https://discord.gg/CwZ2Sqp9NF

## Setup

The easiest way to get started is to use Docker (recommended for production), pre-built executables, or npm scripts:

### Docker (Recommended for Production)

> **Container images:** GHCR is the preferred registry for Listenarr. Use `ghcr.io/listenarrs/listenarr:<tag>` for the latest builds. A Docker Hub mirror (`docker.io/therobbiedavis/listenarr:<tag>`) is still published for backwards compatibility.

```bash
docker run -d \
  --name listenarr \
  -p 4545:4545 \
  ## OPTIONAL: Set container runtime user/group and file creation mask
  -e PUID=1000 \
  -e PGID=1000 \
  -e UMASK=022 \
  ## OPTIONAL: Used by Discord Bot
  -e LISTENARR_PUBLIC_URL=https://your-domain.com \
  -v listenarr_data:/app/config \
  -v /path/to/audiobooks:/audiobooks #optional \
  -v /path/to/downloadclient-downloads:/downloads #optional \
  ghcr.io/listenarrs/listenarr:canary
```

`PUID` and `PGID` control the user/group the container runs as. `GID` is also accepted as an alias for `PGID` for compatibility with other container stacks. `UMASK` controls default file permissions for newly created files and folders, and legacy `UMASK_SET` is also accepted as a compatibility alias. If `PGID` is omitted, it defaults to the same value as `PUID`. If neither `UMASK` nor `UMASK_SET` is provided, it defaults to `022`.

**Service will be available at:**
- Web App: http://localhost:4545

**Available Tags (GHCR + Docker Hub mirror):**
- ~~`latest` / `stable`~~ - Latest stable release (available soon)
- `canary` - Latest canary build (pre-release)
- `canary-X.Y.Z` - Specific canary version
- `beta` - Latest beta build (pre-release)
- `beta-X.Y.Z` - Specific beta version
- `X.Y.Z` - Specific release version

**Docker Compose (Recommended):**
```yaml
version: '3.8'
services:
  listenarr:
    image: ghcr.io/listenarrs/listenarr:canary
    ports:
      - "4545:4545"
    environment:
      - PUID=1000
      - PGID=1000
      - UMASK=022
      - LISTENARR_PUBLIC_URL=https://your-domain.com ## OPTIONAL: Used by Discord Bot
    volumes:
      - listenarr_data:/app/config
      - /path/to/audiobooks:/audiobooks #optional
      - /path/to/downloadclient-downloads:/downloads #optional
    restart: unless-stopped

# For Docker Hub, replace the image with docker.io/therobbiedavis/listenarr:canary

volumes:
  listenarr_data:
```

### Pre-built Executables

**Download the latest release** from [GitHub Releases](https://github.com/Listenarrs/Listenarr/releases) and extract the archive for your platform.

#### Windows
```cmd
cd .\listenarr-win-x64
.\Listenarr.Api.exe
```

#### Linux
```bash
cd ./listenarr-linux-x64
chmod +x Listenarr.Api
./Listenarr.Api
```

#### macOS
```bash
cd ./listenarr-osx-x64  # or osx-arm64 for Apple Silicon
chmod +x Listenarr.Api
./Listenarr.Api
```

**Prerequisites:**
- **Node.js 26.x (26.12.1 or later)** (required for Discord bot functionality)
- Set environment variable: `LISTENARR_PUBLIC_URL=https://your-domain.com`

**Service will be available at:**
- Web App: http://localhost:4545

**Note:**
- Pre-built executables are self-contained and include all dependencies
- Override port with: `--urls "http://localhost:5656"`
- For production, set `LISTENARR_PUBLIC_URL` to your actual domain

### Production Deployment (Advanced)

For custom deployments or when you need to build from source:

**Prerequisites:**
- .NET 10.0 Runtime or later (for framework-dependent deployments)
- Node.js 26.x (26.12.1 or later) (for Discord bot)
- Set `LISTENARR_PUBLIC_URL` environment variable to your production domain

**Option 1: Use Self-Contained Executables (Recommended)**
```bash
# Build self-contained executable for your platform
dotnet publish listenarr.api/Listenarr.Api.csproj -c Release -r win-x64 --self-contained
cd ./bin/Release/net10.0/win-x64/publish
./Listenarr.Api.exe
```

**Option 2: Framework-Dependent Deployment**
```bash
# Requires .NET Runtime installed on target system
dotnet publish listenarr.api/Listenarr.Api.csproj -c Release
cd ./bin/Release/net10.0/publish
dotnet Listenarr.Api.dll
```

**IIS Deployment (Windows):**
1. Install ASP.NET Core Hosting Bundle
2. Copy published files to IIS site directory
3. Set environment variable in IIS Manager or web.config
4. Ensure Node.js is installed on the server

**Service will be available at:**
- Web App: http://localhost:4545 (or your configured port)
LISTENARR_URL=http://localhost:4545 node index.js

### Browser updates

On HTTPS or localhost, the production app caches its interface for offline use. Library data,
searches and audio streams still require the server. After a deployment, save edits in every
open Listenarr tab before accepting the update. Accepting in one tab reloads all controlled
tabs. Declining keeps the current interface until the update is accepted or all tabs close.

If you roll back to a release without a service worker and the old interface persists, save
your work, close other Listenarr tabs and unregister the Listenarr worker for this site in
your browser's developer tools. Reload the page with the server online.

### Manual Setup

If you prefer to run the services separately:

**Prerequisites:**
- .NET 10.0 SDK or later
- Node.js 26.x (26.12.1 or later)

**Install dependencies:**
```bash
npm run install:all  # Install frontend dependencies
```

**Start development servers:**
```bash
npm run dev          # Start both API and Web (recommended)
# OR run separately:
npm run dev:api      # Start only backend API
npm run dev:web      # Start only frontend web
```

**Services will be available at:**
- Backend API: http://localhost:4545
- Frontend Web: http://localhost:5173

## Discord bot (optional)

Listenarr includes a small reference Discord bot (in `tools/discord-bot`) that registers a slash command and forwards requests to the running Listenarr API. The bot is optional — the preferred integration is configuring the Discord settings from the Listenarr UI so the server manages the registration for you. Use the steps below for local development or to run the bot separately.

Prerequisites:
- A running Listenarr instance (see steps above)
- Node.js 26.x (26.12.1 or later) and npm
- A Discord application with a bot token and application ID

Quick start (development):

1. Create a Discord application and bot at https://discord.com/developers/applications. Copy the Application (client) ID and the Bot Token.
2. Invite the bot to your guild with the following OAuth2 URL (replace <APP_ID>):

```text
https://discord.com/oauth2/authorize?client_id=<APP_ID>&scope=bot%20applications.commands&permissions=27648
```

The `permissions=27648` value requests the View Channels, Send Messages, Manage Messages, and Embed Links permissions which is the bare minimum permissions needed for the bot to function.

3. Configure Listenarr (recommended):

- Open the Listenarr web UI and go to Settings → Integrations → Discord (or the Discord section in Configuration).
- Set the **Discord Application ID** to the Application ID you copied.
- Set the **Discord Bot Token** to the bot token you copied.
- Optionally set **Discord Guild ID** and **Discord Channel ID** so the bot registers commands in a specific guild and limits responses to one channel.
- Enable the Discord integration and Save.

When the Listenarr server has the bot token and application ID saved, the server will register the slash command and manage the bot. The `tools/discord-bot` helper is provided for local development or troubleshooting.

Run the bot standalone (development):

```bash
cd tools/discord-bot
npm install
# Point the helper at your running Listenarr instance (defaults to http://localhost:4545)
LISTENARR_URL=http://localhost:4545 npm start
```

Windows (PowerShell):

```powershell
cd tools\discord-bot
npm install
$env:LISTENARR_URL = 'http://localhost:4545'
npm start
```

Notes and troubleshooting:
- The helper bot reads settings from the Listenarr API; configuring the settings in the Listenarr UI is the recommended path.
- For antiforgery (CSRF) support the helper tries to use `fetch-cookie` + `tough-cookie` if installed — install them to avoid occasional CSRF errors:

```bash
npm install fetch-cookie tough-cookie
```

- If you see permissions errors when deleting messages, ensure the bot has **Manage Messages** in the configured channel or invite it again with the proper permissions.
- The helper borrows ephemeral replies (application interaction tokens) to remove ephemeral messages; this is best-effort and may not work across restarts.

Auto-persist Listenarr URL
---------------------------

To make the helper easier to run, it will automatically persist the Listenarr base URL when first started interactively. Order of precedence:

1. `LISTENARR_URL` environment variable (explicit)
2. `tools/discord-bot/.env` file with `LISTENARR_URL=` (created automatically on first run)
3. Interactive prompt on first run (saved to `.env`)
4. Fallback `http://localhost:4545`

This means you can run the helper once and enter your public domain (for example `https://listenarr.example.com`) when prompted. The URL is saved to `tools/discord-bot/.env` so you don't need to export environment variables on subsequent runs.


## CI/CD

Listenarr uses GitHub Actions for automated building and deployment:

- **Canary Builds** (on `canary` pushes): Builds self-contained executables (Linux x64, Windows x64), creates a GitHub prerelease tagged `v{VERSION}-canary`, and publishes container images tagged `canary` / `canary-X.Y.Z` to GHCR & Docker Hub.
- **Beta Builds** (on `beta` pushes): Builds self-contained executables (Linux x64, Windows x64), creates a GitHub prerelease tagged `v{VERSION}-beta`, and publishes container images tagged `beta` / `beta-X.Y.Z` to GHCR & Docker Hub.
- **Release Builds** (on version tags): Builds executables for Linux x64, Windows x64, and macOS x64. Creates GitHub releases and publishes container images tagged `stable`, `latest`, and `X.Y.Z` to GHCR & Docker Hub.

All workflows push to `ghcr.io/listenarrs/listenarr` and `docker.io/therobbiedavis/listenarr`.

**Contribution branching model:**
- Feature PRs (all contributors) always target `canary`.
- When ready for a release candidate, `canary` is code-frozen and merged into `beta` by an org member.
- Feature development continues into `canary` during the beta window.
- Org members open fix PRs against `beta` to stabilise the release candidate.
- `beta` is merged into `main` for the stable release, then rebased back into `canary` to carry fixes forward.
- PRs directly to `main` will be closed without review.

Version numbers are automatically incremented:
- Canary: Bumped by PR label — `patch`, `minor`, or `major` (e.g., `patch`: 1.2.3 → 1.2.4)
- Beta: No version bump — carries the canary version as-is (stabilisation snapshot)
- Release: Version comes from the pushed tag (e.g., `git tag v1.2.4`); no automatic bump

All builds are CI-first: `dotnet publish` automatically builds the frontend and includes it in the API's `wwwroot`.

## Feature Requests

Got a great idea? Throw it up on [Discussions](https://github.com/Listenarrs/Listenarr/discussions) or vote on another idea. Many great features in Listenarr are driven by our community.

## Technology Stack

### Backend
- **ASP.NET Core** - Web API framework
- **Entity Framework Core** - Database ORM with SQLite
- **C#** with .NET 10.0+

### Frontend
- **Vue 3** - Progressive JavaScript framework
- **TypeScript** - Type-safe development
- **Pinia** - State management
- **Vite** - Lightning-fast build tool
- **Phosphor Icons** - Beautiful icon library

## Project Structure

```
Listenarr/
├── listenarr.api/              # C# Backend API
│   ├── Controllers/            # API Endpoints
│   ├── Models/                 # Data Models
│   ├── Services/               # Business Logic
│   ├── Dockerfile.runtime      # Runtime Docker image for combined API + frontend
│   ├── Program.cs              # Entry Point
│   └── ...
├── .env/development/config/    # Development runtime data (generated, gitignored)
│   ├── appsettings/            # Application configuration files
│   ├── cache/                  # Image cache storage
│   ├── database/               # SQLite database files
│   ├── logs/                   # Application log files
│   └── temp/                   # Temporary download storage
├── fe/                         # Vue.js Frontend
│   ├── src/
│   │   ├── components/         # Vue Components
│   │   ├── views/              # Pages
│   │   ├── stores/             # Pinia Stores
│   │   └── services/           # API Services
│   └── public/                 # Static Assets
├── docker-compose.yml          # Docker Configuration
└── README.md
```

## Configuration

### API Sources

Configure your search APIs in the Settings page:

- Multiple torrent/NZB indexer support
- API key management
- Priority-based search ordering
- Connection testing

### Logging Configuration

You can control the application logging level in three ways:

- Environment variable (recommended for Docker): set LISTENARR_LOG_LEVEL to one of Verbose (or Trace), Debug, Information, Warning, Error, Fatal (or Critical) (e.g., `LISTENARR_LOG_LEVEL=Debug`).
- Configuration file: create or edit `config/appsettings/appsettings.json` under the active content root. In local development this is `.env/development/config/appsettings/appsettings.json`; in Docker this is `/app/config/appsettings/appsettings.json`. Set either `Serilog:MinimumLevel:Default` or `Logging:LogLevel:Default` to the desired level.
- Runtime args / orchestration: pass environment variables via `docker run -e LISTENARR_LOG_LEVEL=Debug` or `docker-compose` environment section.

Docker users: the provided `docker-compose.yml` includes an example `LISTENARR_LOG_LEVEL` entry. For local development, edit `.env/development/config/appsettings/appsettings.json` after first startup; for a published non-Docker deployment, edit `config/appsettings/appsettings.json` under that deployment's content root.


### Download Clients

Supported download clients:

- **qBittorrent** - Popular torrent client with web UI
- **Transmission** - Cross-platform torrent client
- **Deluge** - Torrent client via Deluge Web JSON-RPC
  - Connect to the Web UI port (default `8112`), not the daemon RPC port. Enable
    Deluge's **Label** plugin when using a category; Listenarr creates missing
    labels automatically. An optional URL Base supports reverse-proxy prefixes.
  - **Add paused** lets you start submitted torrents manually in Deluge. An optional
    **Post-import Category** applies a label after a successful import; leave it
    blank to keep the current category.
- **SABnzbd** - Usenet downloader
- **NZBGet** - Efficient usenet client

### Application Settings

- Custom output paths and file organization
- Configurable naming patterns
- Automatic metadata fetching
- Library management options

#### Audiobook naming and placement

Folder naming patterns define the audiobook's library directory, and file naming patterns define the names and any additional subdirectories of its audio files. Token names are case-insensitive. For example, `{Author}/{Title}` does not add a series folder, and `{Title}` does not automatically include the subtitle. Include `{Series}` or `{Subtitle}` explicitly when wanted.

When optional metadata is missing, empty components and their associated separators or empty brackets are omitted. For example, `{Author}/{Series}/{Title}` becomes `{Author}/{Title}` for a book without a series. Integer series positions can be padded with `{SeriesNumber:00}`; fractional positions such as 4.5 are preserved without padding.

An established audiobook directory remains its placement for subsequent imports and ordinary scans, including books with a custom directory or nested audio files. Changing naming settings does not automatically reorganize existing files; use Organize to preview and apply naming changes. Bulk root changes and root-folder relocations preserve existing relative placement rather than regenerating it from the naming pattern. Legacy full-path patterns derive the book directory from the single-file pattern, with file-specific subdirectories beneath it.

## API Endpoints

### Search
- `GET /api/search?query={query}` - Search all configured APIs
- `POST /api/search/audible?query={query}` - Search Audible metadata

### Library
- `GET /api/library` - Get all audiobooks
- `GET /api/library/{id}` - Get specific audiobook
- `POST /api/library` - Add audiobook
- `PUT /api/library/{id}` - Update audiobook
- `DELETE /api/library/{id}` - Remove audiobook

### Configuration
- `GET /api/configuration` - Get all settings
- `POST /api/configuration` - Save settings

For complete API documentation, see our [API Reference](https://github.com/Listenarrs/Listenarr/wiki/API) (coming soon).

## Development

### Prerequisites

- .NET 10.0 SDK or later
- Node.js 26.x (26.12.1 or later)
- npm (comes with Node.js)

Or open the repository in its dev container (`.devcontainer/`), which provides all of the above plus Docker and the browser dependencies for the Playwright frontend integration tests.

### Available Commands

```bash
npm run dev          # Start both API and Web
npm run dev:api      # Start only backend API
npm run dev:web      # Start only frontend web
npm run build        # Build both for production
npm run test         # Run frontend tests
```

### Building for Production

**Backend:**
```bash
cd listenarr.api
dotnet publish -c Release
```

**Frontend:**
```bash
cd fe
npm run build
```

### CI-first monorepo build

The repository is configured so the API publish will build the frontend and copy the `fe/dist` output into the API `wwwroot`. This produces a single publish artifact that serves both backend and frontend.

To build locally (requires Node + npm):

```bash
# from repo root
dotnet publish listenarr.api/Listenarr.Api.csproj -c Release -o ./publish/local
```

If you want to skip the frontend build (no Node on host):

```bash
dotnet publish listenarr.api/Listenarr.Api.csproj -c Release -o ./publish/local /p:SkipFrontendBuild=true
```

To build a runtime Docker image from the publish output (CI-first):

```bash
# from repo root
# Optional: clean generated Docker publish output first.
rm -rf listenarr.api/docker-publish
dotnet publish listenarr.api/Listenarr.Api.csproj -c Release -r linux-x64 --self-contained false /p:UseAppHost=false -o listenarr.api/docker-publish/amd64
docker build -f listenarr.api/Dockerfile.runtime --build-arg TARGETARCH=amd64 -t <your-image> .
```

### Version Management

Application versions are managed in `listenarr.api/Listenarr.Api.csproj` with a `<Version>` element. CI automatically bumps versions on builds:
- Canary: Bumped by PR label — `patch`/`minor`/`major`; GitHub prerelease tagged `v1.2.4-canary`
- Beta: No version bump — carries the canary version as-is; GitHub prerelease tagged `v1.2.4-beta-<sha>`
- Release: Version from the pushed tag (e.g., `git tag v1.2.4`); tagged `vX.Y.Z`

Bumped versions are persisted via PR to maintain branch protection.


## Roadmap

- [x] User authentication and authorization
- [x] Real-time WebSocket updates for downloads
- [x] Advanced search filters
- [x] Notification system (email, webhooks, Discord)
- [ ] Smart Collections and Reading Lists
- [ ] Progress Scrobbling and Syncing
- [ ] Audiobookshelf integration
- [ ] Multi-language support
- [ ] Backup and restore functionality
- [ ] Plugin system for extensibility

## Contributors

This project exists thanks to all the people who contribute. [Contribute](CONTRIBUTING.md).

Already contributing? Use the [Contributor Dashboard](CONTRIBUTING.md#contributor-dashboard) to track your PRs, requested changes, deferred work, and approved development opportunities.

<a href="https://github.com/Listenarrs/Listenarr/graphs/contributors"><img src="https://opencollective.com/Listenarr/contributors.svg?width=890&button=false" /></a>

## Backers

Thank you to all our backers! 🙏 [Become a backer](https://opencollective.com/Listenarr#backer)

<a href="https://opencollective.com/Listenarr#backer"><img src="https://opencollective.com/listenarr/backers.svg?width=890"></a>

## Sponsors

Support this project by becoming a sponsor. Your logo will show up here with a link to your website. [Become a sponsor](https://opencollective.com/Listenarr#sponsor)

<a href="https://opencollective.com/Listenarr#sponsor"><img src="https://opencollective.com/listenarr/sponsors.svg?width=890"></a>

## License

- [GNU Affero General Public License v3.0](LICENSE)
- Copyright 2024-2026 Listenarr Contributors

This program is free software: you can redistribute it and/or modify it under the terms of the GNU Affero General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version.

The AGPL-3.0 license ensures that any modifications made to Listenarr, including when hosted as a network service, must be shared with users. This protects the open-source nature of the project and prevents proprietary forks.

## Acknowledgments

- [Audnexus](https://audnex.us/) - Audible metadata API
- [Audible](https://www.audible.com) - Direct catalog and metadata source
- [Sonarr](https://sonarr.tv/) / [Radarr](https://radarr.video/) - Inspiration for the *arr naming and architecture
- Vue.js and .NET communities
- All the open-source libraries that make this project possible

---

<p align="center">
  <strong>Disclaimer:</strong> This project is for educational and personal use. Ensure you comply with all applicable laws and terms of service when using download clients and API sources.
</p>
