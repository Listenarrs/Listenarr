# Plugins

A plugin can register backend services and API controllers, add views and navigation to the
web app, or do both. Listenarr loads installed packages at startup. No plugin is bundled.

## Before enabling a repository

**Installing a plugin gives its publisher the privileges of the Listenarr process and access to
the browser session of anyone using its UI.** There is no sandbox or publisher signature check.
An index can point to a different host for the package. HTTPS protects transport, but a compromised
repository or package host can still deliver harmful code. Review the repository, release source
and deployment permissions before installing. Run Listenarr as a non-root service user.

The manager requires authentication to be enabled and an interactive administrator session.
API keys, non-administrator accounts and anonymous clients cannot manage plugins. This also
applies on a private network. Installed UI bundles follow the host's normal read access policy.
Disabling authentication does not unload installed plugins.

Keep the content root, its `plugins/` directory and the repository configuration writable only by
the service account and trusted operators. Keep them separate from library, download, import and
other user-writable folders. Anyone able to replace those files can affect the next startup.
Use one Listenarr process per plugin directory. Do not edit that directory during an operation.

## Install, update or remove

1. Go to **Settings → Plugins** as an administrator.
2. Add a trusted public HTTPS index URL without credentials, query parameters or a fragment.
   Adding the index makes its entries available. Installation requires a separate confirmation.
3. Check the id, version and repository shown in the confirmation. Choose **Install** or **Update**.
   The server rechecks that release in the selected repository before downloading the package.
4. To uninstall, choose **Remove** under **Installed**. Removing a repository only removes the
   catalog. Plugin data kept elsewhere, including databases, is not removed by uninstalling.

Settings requests local inventory with `GET /api/v1/plugins?installedOnly=true` and displays it
before refreshing catalog offers. You can remove an installed package while a repository is slow
or unavailable.

Each successful package change stops Listenarr after the response completes. Configure a supervisor
such as Docker with `restart: unless-stopped` to relaunch it. Without a supervisor, start Listenarr
manually. The browser waits for a different server instance before reloading.

By default, Docker stores packages in `/app/plugins`. Mount a dedicated persistent volume there to
keep plugins when replacing the container. The repository list is in
`/app/config/plugin-repositories.json`. For a custom `LISTENARR_CONTENT_ROOT`, provision
`plugins/` and `config/` below that root and grant the service account the required access.
The default Docker entrypoint sets ownership of the plugin root only. Administrators must ensure
that existing mounted packages can be read and retired by the configured service user.

## Repository and package format

The [original example catalog](https://github.com/shuff57/listenarr-plugins) illustrates distribution.
Evaluate third-party releases separately for trust and compatibility with the current host.
An index is a JSON document such as the following.

```json
{
  "name": "Example catalog",
  "plugins": [
    {
      "id": "example",
      "name": "Example",
      "version": "1.0.0",
      "description": "An example UI.",
      "author": "Example publisher",
      "package": "https://example.com/example.zip"
    }
  ]
}
```

An index may list up to 512 distinct plugin ids. The host accepts up to 16 repositories. The first
available catalog for an id supplies the displayed offer. Use numeric versions such as `1.2.3`
for update detection. Package and redirect destinations must also use public HTTPS. The index
limit is 1 MiB. A ZIP may contain up to 1,024 entries, 64 MiB compressed and 256 MiB extracted.

A ZIP has a root-level `plugin.json` with the same id and version as the selected release.

```json
{
  "id": "example",
  "name": "Example",
  "version": "1.0.0",
  "frontend": "example.js",
  "styles": ["example.css"]
}
```

Place these assets under `ui/`. Only explicitly declared JS and CSS files are served, with a
combined limit of 16 MiB per package. Omit unused UI fields. A backend assembly goes next to
`plugin.json` and implements `Listenarr.Api.Plugins.IListenarrPlugin` with a public parameterless
constructor. In a managed ZIP, each root DLL must be a readable managed assembly with a unique
assembly name. At least one must expose a concrete, non-generic entry implementing the host
interface directly or through types in the same assembly. This check reads metadata before
publication and never runs staged code. It cannot verify dependencies or the behavior of
constructors and service registration.

All plugins share one load context. If a bundled dependency is already loaded by Listenarr or by a
plugin with an earlier id, the plugin uses that copy as long as its version is the same or newer.
If it is older, startup logs a warning and withholds the whole plugin. Keep a backup of the working release before updating.

Register plugin-owned services in `ConfigureServices` and keep storage and migrations separate
from the core schema. The frontend registers through `window.LISTENARR.registerPlugin`.
SDK API calls use an API-relative path starting with `/` and follow the host's session and CSRF handling.

The browser binds JS and CSS requests to the release version and the startup instance returned
by `/plugins/manifest`. Reverse proxies must preserve the `X-Listenarr-Instance` response header
and the `v` and `instance` query parameters. A stale request receives HTTP 409 without asset bytes.
On a load error the browser checks the manifest again and reloads the page if the server changed.

Use 1–64 ASCII letters, digits, underscores or hyphens for ids. Avoid reserved device names and
the reserved id `repositories`. Use slash-separated relative entry names containing ASCII letters,
digits, dots, hyphens and underscores. Do not include links, hidden names, parent paths, trailing
dots, duplicate names or case aliases. Folder and manifest ids must match exactly.

Operators may also deploy a trusted package directly into `plugins/<id>/` while Listenarr is
stopped. A DLL placed directly under `plugins/` is a trusted manual backend deployment outside
the manager. It must be removed manually.

## Recovery

Installation validates the complete staged package before renaming it into place. An interrupted
update can leave a `.previous-<id>` backup. Startup ignores staging, retired and backup directories.
After publication, the old package moves to a unique `.removed-<guid>` directory before deletion.
A retained `.removed-*` directory may be incomplete. Never use it for recovery. If a
`.previous-<id>` copy remains, stop Listenarr, inspect and back up the contents, then restore the
known-good directory to `plugins/<id>/` or move the inactive copy outside the plugin root.
If the repository list is unreadable, installed packages can still be removed. Check that
`config/plugin-repositories.json` is a readable, unlinked JSON array of valid repository URLs.
If a plugin fails during service registration, move the affected package outside the plugin root
before restarting. Keep backups of plugin-owned data independently of the package.
