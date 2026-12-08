# How to Contribute

We're always looking for people to help make Listenarr even better! There are a number of ways to contribute, from documentation to development.

## Documentation

Setup guides, FAQ, troubleshooting tips - the more information we have in the documentation, the better. Help us improve:

- [Wiki](https://github.com/Listenarrs/Listenarr//wiki) (coming soon)
- Code comments and inline documentation
- README improvements
- Tutorial videos or blog posts

- Canonical contributor guidance and AI-agent rules: see `.github/AGENTS.md`, `.github/CLAUDE.md` and `.github/RULES.md`

## Contributor Dashboard

Use these GitHub views to manage your contributions. Sign in to GitHub first; the links using `author:@me` automatically filter to your own PRs. Bookmark the views you use most often.

| View | Purpose |
|---|---|
| [My Open Pull Requests](https://github.com/Listenarrs/Listenarr/pulls?q=is%3Apr+is%3Aopen+author%3A%40me) | Track your active submissions, including drafts, against the five-open-PR limit. |
| [My Action Required](https://github.com/Listenarrs/Listenarr/pulls?q=is%3Apr+is%3Aopen+author%3A%40me+label%3Aawaiting-contributor) | Drafts and PRs with changes requested on the current head. |
| [Awaiting Maintainer Review](https://github.com/Listenarrs/Listenarr/pulls?q=is%3Apr+is%3Aopen+author%3A%40me+label%3Aawaiting-maintainer) | PRs awaiting maintainer attention or a decision. |
| [My Deferred Backlog](https://github.com/Listenarrs/Listenarr/pulls?q=is%3Apr+is%3Aclosed+is%3Aunmerged+author%3A%40me+label%3Adeferred+-label%3Asuperseded) | Closed, unmerged work explicitly deferred by a maintainer and not superseded. |
| [My Failing Checks](https://github.com/Listenarrs/Listenarr/pulls?q=is%3Apr+is%3Aopen+author%3A%40me+status%3Afailure) | Open PRs with failing status checks; inspect the logs to determine whether the failure is related to your changes. |
| [My Merged Contributions](https://github.com/Listenarrs/Listenarr/pulls?q=is%3Apr+is%3Amerged+author%3A%40me) | Your successfully merged work. |
| [Ready for Development](https://github.com/Listenarrs/Listenarr/issues?q=is%3Aissue+is%3Aopen+label%3Aready-for-development+no%3Aassignee) | Shared list of approved, unassigned issues. Coordinate on the issue before beginning work. |

### Contributor workflow labels

| Label | Meaning | Managed by |
|---|---|---|
| `awaiting-contributor` | Draft or changes requested on the current head by an associated reviewer. | Automation |
| `awaiting-maintainer` | Ready for maintainer review or a decision. | Automation |
| `deferred-backlog` | The author has other closed, unmerged deferred work. Informational only. | Automation |
| `deferred` | Work is postponed but remains actionable. | Maintainers |
| `superseded` | Work has been replaced by another implementation. | Maintainers |
| `maintainer-approved` | An explicit exception to deferred backlog priority. | Maintainers |
| `ready-for-development` | An issue is approved for implementation. | Maintainers |

> [!NOTE]
> Automated status labels apply to eligible human-authored PRs targeting `canary` or `beta`. They may lag behind GitHub activity and do not replace formal reviews, required CI checks, or merge approval. The hourly reconciliation runs at 17 minutes past the hour (UTC).

### Prioritize existing contributions

Before opening a new PR:

1. Address requested changes and investigate relevant failing checks.
2. Complete existing drafts and outstanding submissions.
3. Coordinate with maintainers on deferred work.
4. Consult approved development opportunities and avoid duplicating active work.
5. Submit new work within the five-open-PR limit, including drafts.

Contributors should not be penalized solely for maintainer review delays. Deferred work is not necessarily rejected, and `deferred-backlog` does not automatically block merging or close a PR. Maintainers decide priorities and exceptions. See the [contributor expectations discussion](https://github.com/Listenarrs/Listenarr/discussions/1275) and the [development guidance below](#contributing-code) for the full contribution policy.

## Development

### Tools Required

- **Visual Studio 2022** or higher ([https://www.visualstudio.com/vs/](https://www.visualstudio.com/vs/)). The community version is free and works fine.
- **Rider** (optional alternative to Visual Studio, preferred by many) ([https://www.jetbrains.com/rider/](https://www.jetbrains.com/rider/))
- **VS Code** (recommended for frontend) ([https://code.visualstudio.com/](https://code.visualstudio.com/))
- **Git** ([https://git-scm.com/downloads](https://git-scm.com/downloads))
- **Node.js 26.x (26.12.1 or later)** ([https://nodejs.org/](https://nodejs.org/))
- **.NET 10.0 SDK or higher** ([https://dotnet.microsoft.com/download](https://dotnet.microsoft.com/download))

### Getting Started

1. **Fork Listenarr** on GitHub
2. **Clone** the repository to your development machine
   ```bash
   git clone https://github.com/YOUR-USERNAME/Listenarr.git
   cd Listenarr
   ```
3. **Install root dependencies** (for concurrently)
   ```bash
   npm install
   ```
4. **Install frontend dependencies**
   ```bash
   cd fe
   npm install
   cd ..
   ```
5. **Restore .NET dependencies**
   ```bash
   cd listenarr.api
   dotnet restore
   cd ..
   ```
   If you previously ran Listenarr with local files under `listenarr.api/config`, delete that folder. Development config now lives under `.env/development`, and `listenarr.api/config` should not be used for local configuration.
6. **Start development servers**
  Option A - Single command (recommended, runs both API and web):
  ```bash
  npm run dev
  ```

  Option B - Start services separately (useful for backend debugging):
  ```bash
  # Terminal 1 - Backend (fast restart on code changes)
  cd listenarr.api
  dotnet watch run

  # Terminal 2 - Frontend
  cd fe
  npm run dev
  ```

7. **Open your browser**
   - Frontend: [http://localhost:5173](http://localhost:5173)
   - Backend API: [http://localhost:4545](http://localhost:4545)

### Debugging

#### Visual Studio / Rider
1. Open `listenarr.slnx` in Visual Studio or Rider
2. Set `listenarr.api` as the startup project
3. Press F5 to start debugging
4. The API will be available at [http://localhost:4545](http://localhost:4545)

Note: there is also a `watch` task available in the workspace tasks that runs `dotnet watch run` across the solution when you prefer a single task for backend hot-reloads.

#### VS Code
1. Open the root folder in VS Code
2. Use the provided launch configurations in `.vscode/launch.json`
3. Press F5 to start debugging both frontend and backend

#### Debugging on Mobile/Other Devices
- Update the API URL in `fe/src/services/api.ts` to use your development machine's IP address instead of `localhost`
- Example: `http://192.168.1.100:4545` instead of `http://localhost:4545`

### Contributing Code

**Development priorities and contributor workload:**

- Consult the [Development Priorities project](https://github.com/orgs/Listenarrs/projects/6/) for issue priority and estimated scope. Coordinate on the issue before implementation and avoid duplicating active work.
- The repository already limits contributors to five open PRs, including drafts. Prioritize existing reviews and deferred work before new submissions. Do not close PRs solely to cycle available slots. AI-assisted contributions are welcome, but contributors must understand, review and test their changes; submission volume must not overwhelm review capacity.
- Maintainers can label a closed, unmerged PR `deferred` if it remains actionable, or `superseded` if replaced. Do not automatically classify every closed PR as deferred. Reconcile the backlog with the maintainer as slots become available; urgent work can receive an explicit `maintainer-approved` exception on its PR.
- `awaiting-contributor` means a draft or changes requested on the current head by an associated reviewer; `awaiting-maintainer` means the PR is ready for review or a decision. These are coordination signals, not approval or merge eligibility. A push moves a stale review request back to the maintainer queue for re-review. The workflow reconciles labels from current GitHub state on PR events and hourly at 17 minutes past the hour (UTC), including reviews from forks. Review labels may lag and do not replace GitHub review status.
- `deferred-backlog` flags other closed, unmerged PRs explicitly marked deferred for the same author (excluding superseded work). It is informational, not a blocking check or automatic closure. `ready-for-development` is a manual maintainer signal on issues. Maintainers decide priorities, exceptions and enforcement; do not penalize contributors solely for review delays.
- Only `awaiting-contributor`, `awaiting-maintainer`, and `deferred-backlog` are automation-owned. Reopened PRs are excluded from the deferred backlog, but retain their manual `deferred` label until a maintainer removes it; closing one again returns it to the backlog unless it is merged or superseded. Label names are matched without regard to case.
- Maintainers may run the **Contributor workflow** manually to reconcile all open PRs and clean stale review labels on closed PRs. Missing labels are created by the workflow; existing label definitions are preserved. The workflow never closes PRs, changes project settings, or writes to the project board. Configure native GitHub Project workflows separately to add issues and update status on closure/reopening; keep assignment/priority decisions manual.
- Individual PR failures are reported without preventing unrelated PRs from being processed. Unknown review or backlog data preserves the affected derived labels on open eligible PRs. Authentication and rate-limit errors abort the run; check the workflow summary for incomplete work and retry when the API is available.

**Before you start:**
- If you're adding a new feature, please check [GitHub Issues](https://github.com/Listenarrs/Listenarr/issues) to see if it's already requested
- Comment on the issue so work isn't duplicated
- If adding something not already requested, please create an issue first to discuss it
- Reach out on [Discussions](https://github.com/Listenarrs/Listenarr/discussions) if you have questions

 - Run frontend tests: `cd fe && npm test` (the frontend uses Vitest/Vite; check `fe/package.json` for exact scripts)
- Rebase from Listenarr's `canary` branch (contributors) or `beta` branch (org hotfixes), don't merge
- Make meaningful commits, or squash them before submitting PR
- Feel free to make a pull request before work is complete (mark as draft) - this lets us see progress and provide feedback
- Add tests where applicable (unit/integration)
- Commit with *nix line endings for consistency (We checkout Windows and commit *nix)
- One feature/bug fix per pull request to keep things clean and easy to understand

**Code style:**
- **Backend (C#)**: Use 4 spaces instead of tabs (default in VS 2022/Rider)
- **Frontend (Vue/TS)**: Use 2 spaces for indentation
- Follow existing code patterns and conventions
- Use meaningful variable and function names
- Add comments for complex logic

#### EF Core & DI guidance (important)
This project follows a layered pattern: domain models in `listenarr.domain`, EF mappings and DbContext in `listenarr.infrastructure`, and services/controllers in `listenarr.api`. Follow these rules when working with EF and DI:

- Where to add EF mappings:
  - Add EF model configuration and ValueConverters in `listenarr.infrastructure`. Keep database-specific concerns (migrations, pragmas, converters) in Infrastructure.
  - Centralized converters are in `listenarr.infrastructure/Persistence/Converters/JsonValueConverters.cs`. Add other shared converters there.

- DbContext registration:
  - Use `AddDbContextFactory<ListenArrDbContext>` for hosted/background services that need DbContext outside of HTTP request scope.
  - `AddListenarrInfrastructure` centralizes DbContext/IDbContextFactory registration and scoped `ListenArrDbContext` access. Add separate DbContext registrations only for explicit test overrides.

- Pattern for hosted services:
  - Inject `IDbContextFactory<ListenArrDbContext>` into hosted/background services and create contexts with `await factory.CreateDbContextAsync(cancellationToken)`.
  - Dispose contexts promptly and avoid storing DbContext as a field.

- Test host behavior:
  - Integration tests use `ListenarrWebApplicationFactory` and `Program.Testing.cs` / `ApplyTestHostPatches` for isolated test-host setup and test-specific overrides (e.g. a test SQLite path).
  - Disable or mock heavy external installers/services in the test host by overriding DI or configuration.
  - This prevents CI/tests from spawning external processes while keeping DI consistent.

- New adapters / HttpClients:
  - Register typed or named HttpClients directly in `listenarr.api/Program.cs`, or centralize them in `AddListenarrHttpClients` (`listenarr.infrastructure/Extensions/ServiceRegistrationExtensions.cs`).
  - Register adapter interfaces in the adapters module (see `listenarr.infrastructure/Extensions/ServiceRegistrationExtensions.cs`).
  - If adapter resolution by id/type is required, use `IDownloadClientAdapterFactory`.
  - Keep concrete download-client adapters as thin facades. Put client-specific submission, queue polling, item listing, history lookup, removal, and import path behavior in dedicated workflows/resolvers under `listenarr.infrastructure/DownloadClients/<Client>`. This preserves unique client behavior while keeping adapter responsibilities uniform.
  - Register download-client workflows, protocol helpers, and shared session helpers in `listenarr.infrastructure/DependencyInjection/DownloadClients/DownloadClientRegistrationExtensions.cs`. Keep workflow classes internal unless a real cross-layer seam requires a public interface.
  - Adapters may return full external client snapshots. Do not surface unmatched active external client items in Activity; `DownloadQueueService` owns user-visible filtering after reconciliation so shared clients do not leak unrelated transfers into Listenarr.

- Testing tips:
  - Add unit tests for ValueConverters and ValueComparers to ensure JSON behavior is stable (null handling, empty JSON).
  - Follow `tests/README.md`; backend tests should default to `BaseTests`, repository helpers, DI-resolved services/controllers, and builders such as `AudiobookBuilder` and `ApplicationSettingsBuilder`. Hand-wire setup only for test-specific overrides.
  - Use `WebApplicationFactory<Program>` for integration tests and apply `WithWebHostBuilder` when you need to override services.
  - Use the test-host patching approach to keep tests hermetic (no external network or process calls). Metadata providers (Audible, Audnexus, OpenLibrary) are answered by `tests/Listenarr.FakeProviders` from per-provider fixtures (add a missing one as `tests/Listenarr.FakeProviders/Fixtures/README.md` explains); download clients and trackers use the mocks in `tests/Mocks/{Category}/`.

**Testing:**
- Run backend tests: `dotnet test`
- Run frontend tests: `cd fe && npm run test:unit`
- Run frontend type checks: `cd fe && npm run type-check`
- Test coverage is off by default and never gated: see "Test Coverage" in `fe/README.md` to collect it locally, or run the `Run Tests` workflow manually with the `coverage` input to get a merged report of every test job
- Ensure all tests pass before submitting PR

**Running CI on your fork:**

`npm run ci:fork -- [options]` (`scripts/ci/run-tests.mjs`) runs the `Run Tests` workflow on your fork of Listenarr, without opening a PR or committing: it pushes a snapshot of your working tree (uncommitted and untracked files included) to a throwaway `ci/wip-<branch>` branch of your fork, runs the workflow there, waits, prints one line per job and the logs of the failed steps, then deletes the branch. It needs git and the [GitHub CLI](https://cli.github.com/) signed in (`gh auth login`), and works the same on Linux, macOS and Windows.

- **Fork:** the GitHub remote of your checkout owned by the `gh` user, or `--fork <owner/repo>`. A fork has Actions disabled until you enable them on its Actions tab (or push a `feature/*` branch, which triggers the workflow once).
- **Where the Linux jobs run:** by default on an online self-hosted runner registered on your fork (Settings > Actions > Runners), the first one in the order GitHub lists them; `--runner <name or label>` picks one; `--runner github` uses GitHub-hosted runners. `backend-tests-windows` always runs on GitHub's Windows runner. A self-hosted runner needs Docker (privileged), `sudo`, PowerShell, Node.js and a workspace and `/tmp` on a regular filesystem such as ext4 (not overlayfs or ZFS).
- **Runner order:** with several runners, set which one is tried first, by runner name; the next online one is used when the first is offline. For one run: `--prefer my-pc,my-server`. For every run: `LISTENARR_CI_RUNNERS=my-pc,my-server` in your environment (e.g. `export LISTENARR_CI_RUNNERS=my-pc,my-server` in `~/.bashrc`, or `setx LISTENARR_CI_RUNNERS my-pc,my-server` on Windows); `--prefer` wins over it. Runners not listed are not used.
- **Only some jobs:** `--jobs unit-tests,e2e-tests`. Other workflow inputs: `--input coverage=true`.
- **A pushed branch:** `--ref <branch>` runs the branch as it is on your fork, without a snapshot, so the run stays in the branch's Actions history.
- **Other options:** `--tag <t>` (several snapshots at once), `--keep-branch`, `--no-wait` (print the run URL and return); `--help` lists them all.

### Compatibility and migration development policy

The compatibility boundary for a pull request is the branch it targets. Databases, filesystem artifacts, API states, and recovery formats that were produced only by an unmerged feature branch or intermediate PR image are development artifacts, not supported upgrade inputs.

- Do not keep production compatibility paths solely for intermediate versions of an unmerged PR.
- Preserve and regression-test compatibility with schemas and persisted data that actually exist on the target branch.
- Once an EF migration is merged into a supported branch it is immutable history. Before merge, superseded branch-only migrations should be removed and the final migration set regenerated with EF from the target branch model snapshot.
- Do not hand-edit EF scaffolding to emulate intermediate branch schemas. Put unavoidable data repair for real target-branch upgrades in explicit, tested startup/reconciliation primitives.

### Branching Model

Listenarr follows a **canary → beta → main** release flow:

```mermaid
sequenceDiagram
    participant main as main (stable)
    participant testing as beta (candidate)
    participant develop as canary (alpha)
    participant PR
    activate develop
    PR ->> develop: Feature
    PR ->> develop: Feature
    PR ->> develop: Feature
    develop ->> testing: Code freeze 
    activate testing
    PR ->> develop: Feature
    PR ->> testing: Fix
    PR ->> testing: Fix
    PR ->> develop: Feature
    testing ->> main: Release
    testing ->> develop: Rebase
    deactivate testing
    deactivate develop
```

| Branch | Role | Who merges here |
|---|---|---|
| `canary` | Alpha — all new feature work | **All contributors** via PR |
| `beta` | Release candidate — stabilisation only | **Org members only** via PR (fixes) |
| `main` | Stable release | CI release workflow only |

**Lifecycle in detail:**
1. Feature PRs from contributors (and org members) are always opened against `canary`.
2. When enough features have accumulated, an org member performs a **code freeze**: `canary` is merged into `beta` to create a release candidate.
3. Feature work continues into `canary` uninterrupted during the beta window.
4. Org members open **fix PRs** targeting `beta` to stabilise the release candidate.
5. Once stable, `beta` is merged into `main` and a release tag is created.
6. After the release, `beta` is **rebased back into `canary`** so all fixes are carried forward.
7. PRs to `main` will be closed without review.

### Pull Request Guidelines

**Branch naming:**
- Always branch off the latest `canary` when starting new feature work
- Use meaningful branch names that describe what is being added/fixed
- **Strongly recommended**: include the issue number in your branch name — this encourages opening (and discussing) an issue before writing code, and makes it easy to cross-reference work

Good examples:
- `123-audible-integration`
- `456-download-queue`
- `789-fix-search-results`
- `feature/audible-integration`
- `feature/download-queue`
- `bugfix/search-results`
- `enhancement/ui-improvements`

Bad examples:
- `new-feature`
- `fix-bug`
- `patch`
- `beta`

**PR process:**
1. **Target branch**:
   - **Feature branches** → `canary` (all contributors)
   - **Hotfixes** → `beta` (org members only)
   - PRs to `main` will be commented on and closed
   - Never open a PR directly from `beta` or `canary` in your fork — always use a dedicated feature branch
   > **Note for maintainers:** Require the trusted `release-policy/label` commit status (expected source: GitHub Actions) in the canary ruleset. `preview-version-label` is a read-only preview of the PR's proposed policy, not an enforcement check. The trusted workflow uses only base-branch code and current GitHub PR metadata. Allow `pull_request_target` specifically for `.github/workflows/trusted-release-label.yml` in Actions event policies; do not disable repository-wide protections. During rollout, keep the new required-status ruleset disabled until the trusted workflow is on canary and has successfully reported statuses on open PRs. Use the workflow's manual PR-number dispatch to refresh existing PRs before enabling the rule. Existing maintainer bypass privileges are unchanged.
   >
   > Canary PRs require exactly one release label: `patch`, `minor`, `major`, or `no-release`. Use `no-release` for test-only, documentation, or maintenance changes that should run ordinary CI without incrementing the application version or publishing canary artifacts. Do not combine it with a version bump label. Unlike `[skip ci]`, this label does not suppress tests. The changes remain on canary and may be included in the next normal release. Automated version-file PRs also receive `no-release` and keep their explicit recursion-prevention skip-CI marker. Eligible releases enter a non-canceling queue; a higher persisted version supersedes a lower target only after verifying the trigger is in canary history. The queue holds up to 100 waiting runs; if a run fails or is canceled externally, inspect it and rerun as necessary. Manual canary rebuilds reuse the existing tagged source when a tag already exists, rather than replacing artifacts under the same version with different code. Beta/stable promotion triggers are unchanged.
2. **Description**: Provide a clear description of what your PR does
   - Reference related issues (e.g., "Fixes #123")
   - Include screenshots for UI changes
   - List breaking changes if any
3. **Review**: You'll probably get comments or questions from us
   - These are to ensure consistency and maintainability
   - Don't take them personally - we appreciate your contribution!
4. **Response time**: We'll try to respond as soon as possible
   - If it's been a few days without response, please ping us
   - We may have missed the notification

**PR checklist:**
- [ ] Code follows project style guidelines
- [ ] Self-review of code completed
- [ ] Comments added for complex logic
- [ ] Tests added/updated (if applicable)
- [ ] All tests pass
- [ ] No console errors or warnings
- [ ] Documentation updated (if needed)
- [ ] Rebased on latest `canary` branch (or `beta` for org hotfixes)

### API Documentation

If you want to explore the API using Swagger:

1. Start the backend API
   ```bash
   cd listenarr.api
   dotnet run
   ```
2. Navigate to [http://localhost:4545/swagger](http://localhost:4545/swagger)
3. You can test all API endpoints directly from the Swagger UI

### Project Structure

```
Listenarr/
├── fe/                       # Frontend (Vue.js)
│   ├── src/
│   │   ├── components/       # Reusable Vue components
│   │   ├── views/            # Page components
│   │   ├── stores/           # Pinia state management
│   │   ├── services/         # API client services
│   │   └── types/            # TypeScript type definitions
│   └── public/               # Static assets
├── listenarr.api/            # Backend API (ASP.NET Core / .NET 10)
|   ├── Attributes/           # Attributes to be used on endpoints
│   ├── Controllers/          # API endpoints
│   ├── Dtos/                 # Data transfer objects
│   ├── Filters/              # Filters for swagger generation 
│   ├── Middleware/           # Middleware to run on the request pipeline
│   └── Program.cs            # Application entry
├── listenarr.application/    # Application layer
|   ├── Audiobooks/           # Service revolving around Audiobooks management
│   ├── Common/             
│   ├── Downloads/            # Download related services
│   ├── Extensions/          
│   ├── Interfaces/           # Defines all application interface for other layers
│   ├── Mapping/              # Conversion between DTO and domain objects
│   ├── Metadata/             # Services to handle metadata
│   ├── Notification/         # Notification related services
│   ├── Search/               # All searching related services
│   └── Security/             # Security related services
├── listenarr.domain/         # Defines domain model
│   ├── Common/               # Static methods
│   └── Models/               # Domain objects
├── listenarr.infrastructure/ # Defines domain model
│   ├── Adapters/             # External download client implementations
│   ├── Cache/                # Caching implementations
│   ├── Extensions/           # Dpendancy injection extensions 
│   ├── Factories/            # External download client implementations
│   ├── Ffmpeg/               # Ffmpeg interface
│   ├── Filesystem/           # File system manipulations
│   ├── OpenLibrary/          # Open library interface
│   ├── Persistence/          # Data base interface
│   ├── Platform/             # Interface with the OS
│   ├── Search/               # Search providers interfaces
│   ├── Security/             # API security specificity
│   ├── Services/             
│   └── SignalR/              # SignalR notification interface
├── tests/                    # Backend tests
├── .github/                  # GitHub configuration
├── docker-compose.yml        # Docker setup
└── README.md                 # Main documentation
```

The following should be kept in mind while adding or moving files:
* **listenarr.api**: Organised by contracts
  * DTOs
  * Controllers
* **listenarr.application**: Organised by features
  * Interfaces
  * Downloads
  * Audiobooks
  * ...
* **listenarr.domain**: Organised by business logic, rules, behaviors
  * Models/Configurations
  * Models/Enumerations
  * Models/Exceptions
  * ...
* **listenarr.infrastructure**: Organised by technology
  * OpenLibrary
  * Persistence
  * SignalR
  * ...

Note: Those are general guidelines we will try to enforce during code review or discussions. The architecture is a WIP, currently, application holds most of the buisness and orchestration logic. The buisness logic should move progressively to the domain layer. Technical specifities should also be ported to the infrastructure when possible.


### Technology Stack

**Backend:**
- ASP.NET Core Web API
- Entity Framework Core with SQLite
- C# / .NET 10.0+

**Frontend:**
- Vue 3 (Composition API)
- TypeScript
- Pinia (state management)
- Vue Router
- Vite (build tool)

## Localization

We plan to support multiple languages in the future. If you'd like to help translate Listenarr into your language, please let us know on [Discussions](https://github.com/Listenarrs/Listenarr/discussions).

## Feature Requests

Got an idea for a new feature? Here's how to suggest it:

1. Check [GitHub Discussions](https://github.com/Listenarrs/Listenarr/discussions) to see if it's already been suggested
2. If not, create a new discussion in the "Ideas" category
3. Clearly describe the feature and why it would be useful
4. Include mockups or examples if applicable

## Bug Reports

Found a bug? Please report it!

1. Check [GitHub Issues](https://github.com/Listenarrs/Listenarr/issues) to see if it's already reported
2. If not, create a new issue with:
   - Clear title describing the bug
   - Steps to reproduce
   - Expected behavior
   - Actual behavior
   - Screenshots (if applicable)
   - Environment details (OS, browser, .NET version, Node version)

## Code of Conduct

### Our Pledge

We are committed to providing a welcoming and inspiring community for all. Please be respectful and constructive in your interactions with other contributors.

### Expected Behavior

- Be respectful and inclusive
- Provide constructive feedback
- Accept constructive criticism gracefully
- Focus on what's best for the community
- Show empathy towards other community members

### Unacceptable Behavior

- Harassment, discrimination, or offensive comments
- Personal attacks or insults
- Trolling or inflammatory comments
- Publishing others' private information
- Any conduct that would be inappropriate in a professional setting

## Questions?

If you have any questions about contributing, please:

1. Check the [Wiki](https://github.com/Listenarrs/Listenarr/wiki) (coming soon)
2. Ask in [GitHub Discussions](https://github.com/Listenarrs/Listenarr/discussions)
3. Open an issue if you think something is unclear in this guide

---

## Layering rules & migration steps (practical)
- Backend project boundaries are documented in `BACKEND_ARCHITECTURE.md`. Keep infrastructure-shaped dependencies out of `listenarr.application`; add an application-owned port and implement the adapter in infrastructure/API instead.
- Keep contracts (interfaces, DTOs, domain models) in `listenarr.application` or `listenarr.domain`.
- Keep framework-dependent implementations (EF Core, HttpClients, filesystem) in `listenarr.infrastructure`.
- `listenarr.api` should only compose services, host controllers, and register DI; do not add new interfaces that duplicate application/infrastructure contracts.
- Migration checklist for misplaced interface + implementation found in `listenarr.api`:
  1. Move the interface/DTO to `listenarr.application` or `listenarr.domain`.
  2. Move the concrete implementation to the appropriate `listenarr.infrastructure` feature/technology folder (for example `Cache`, `Filesystem`, or `Services` when no narrower home exists).
  3. Add registration in `listenarr.infrastructure/Extensions/InfrastructureServiceRegistrationExtensions.cs` (e.g., `services.AddScoped<IFoo, Foo>();`).
  4. In `listenarr.api/Program.cs` call the infrastructure registration extension instead of registering types inline.
  5. Delete the old API placeholder files and run `dotnet test` to verify no regressions.
- Add a small DI/registration unit test (DependencyInjectionTests) that asserts required services are resolvable; run it early in CI to catch layering regressions.
- Create EF Core migrations with `dotnet ef migrations add` only. Do not hand-author migration `.cs`, `.Designer.cs`, or model snapshot files; generated migrations may be reviewed, but the scaffold is the source of truth so EF discovery metadata and accumulated snapshots stay complete.

Thank you for contributing to Listenarr! 🎵📚
