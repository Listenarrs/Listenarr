/*
 * Listenarr - Audiobook Management System
 * Copyright (C) 2024-2026 Listenarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published
 * by the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */
using AsyncKeyedLock;
using Listenarr.Application.Plugins.Contracts;
using Microsoft.Extensions.Logging;

namespace Listenarr.Application.Plugins;

/// <summary>Serializes repository edits and package changes for the single running host.</summary>
public sealed class PluginManager(
    IPluginStore store,
    IPluginRepositoryClient client,
    ILogger<PluginManager> logger) : IDisposable
{
    public const int MaxRepositories = 16;
    // Only local state is protected by _gate. One install at a time bounds private staging
    // space without making inventory, removal or repository edits wait for a download.
    private readonly AsyncNonKeyedLocker _gate = new(1);
    private readonly AsyncNonKeyedLocker _installGate = new(1);
    private long _repositoryRemovals;
    private bool _restartPending;

    public async Task<IReadOnlyList<string>> GetRepositoriesAsync(CancellationToken ct)
    {
        using var state = await _gate.LockAsync(ct);
        return await store.GetRepositoriesAsync(ct);
    }

    public async Task<IReadOnlyList<string>> AddRepositoryAsync(string url, CancellationToken ct)
    {
        var repository = ValidateRepository(url);
        long removals;
        using (await _gate.LockAsync(ct))
        {
            EnsureNoPendingRestart();
            var repositories = await store.GetRepositoriesAsync(ct);
            if (!CanAddRepository(repositories, repository))
            {
                return repositories;
            }

            removals = _repositoryRemovals;
        }

        await client.GetReleasesAsync(repository, ct);

        using (await _gate.LockAsync(ct))
        {
            EnsureStillCurrent(removals);
            var repositories = await store.GetRepositoriesAsync(ct);
            if (!CanAddRepository(repositories, repository))
            {
                return repositories;
            }

            string[] updated = [.. repositories, repository];
            await store.SaveRepositoriesAsync(updated, ct);
            return updated;
        }
    }

    private static bool CanAddRepository(IReadOnlyList<string> repositories, string repository)
    {
        if (repositories.Contains(repository, StringComparer.Ordinal))
        {
            return false;
        }

        if (repositories.Count >= MaxRepositories)
        {
            throw new PluginException("The repository limit has been reached.");
        }

        return true;
    }

    public async Task<IReadOnlyList<string>> RemoveRepositoryAsync(string url, CancellationToken ct)
    {
        var repository = ValidateRepository(url);
        using var state = await _gate.LockAsync(ct);
        EnsureNoPendingRestart();
        var repositories = await store.GetRepositoriesAsync(ct);
        var updated = repositories.Where(item => item != repository).ToArray();
        if (updated.Length != repositories.Count)
        {
            await store.SaveRepositoriesAsync(updated, ct);
            // Removing and re-adding the same URL must not revive an earlier authorization.
            _repositoryRemovals++;
        }

        return updated;
    }

    public async Task<IReadOnlyList<PluginInfo>> ListAsync(CancellationToken ct, bool installedOnly = false)
    {
        IReadOnlyList<string> repositories;
        IReadOnlyList<InstalledPlugin> installed;
        using (await _gate.LockAsync(ct))
        {
            installed = await store.GetInstalledAsync(ct);
            try
            {
                // Installed inventory must never wait on a catalog, even while another request refreshes it.
                repositories = installedOnly ? [] : await store.GetRepositoriesAsync(ct);
            }
            catch (PluginException)
            {
                // The separate repositories endpoint reports the error. Local removal must still work.
                logger.LogWarning("Cannot read the plugin repository list. Showing installed packages only");
                repositories = [];
            }
        }

        var local = installed.ToDictionary(p => p.Id, StringComparer.OrdinalIgnoreCase);
        var byId = new Dictionary<string, PluginInfo>(StringComparer.OrdinalIgnoreCase);
        foreach (var repository in repositories)
        {
            ct.ThrowIfCancellationRequested();
            IReadOnlyList<PluginRelease> releases;
            try
            {
                releases = await client.GetReleasesAsync(repository, ct);
            }
            catch (PluginException)
            {
                // A temporarily unavailable catalog must not hide locally installed packages.
                logger.LogWarning("Unable to refresh a plugin catalog");
                continue;
            }

            foreach (var release in releases)
            {
                local.TryGetValue(release.Id, out var current);
                var status = current is null ? "available"
                    : CanUpdate(current, release) ? "update" : "installed";
                byId.TryAdd(release.Id, new PluginInfo(
                    current?.Id ?? release.Id, current?.Name ?? release.Name ?? release.Id,
                    current?.Version ?? release.Version, release.Description, release.Author,
                    status, current is null ? null : release.Version, repository));
            }
        }

        foreach (var current in installed)
        {
            byId.TryAdd(current.Id, new PluginInfo(
                current.Id, current.Name, current.Version, null, null, "installed", null, null));
        }

        ct.ThrowIfCancellationRequested();
        return byId.Values.OrderBy(p => p.Name, StringComparer.OrdinalIgnoreCase).ToArray();
    }

    public async Task InstallAsync(string id, string repository, string version, CancellationToken ct)
    {
        ValidateId(id);
        using var install = await _installGate.LockAsync(ct);
        long removals;
        using (await _gate.LockAsync(ct))
        {
            EnsureNoPendingRestart();
            await EnsureConfiguredAsync(repository, ct);
            removals = _repositoryRemovals;
        }

        var releases = await client.GetReleasesAsync(repository, ct);
        var release = releases.SingleOrDefault(p => p.Id == id && p.Version == version)
            ?? throw new PluginException("The selected release is no longer available.");
        using (await _gate.LockAsync(ct))
        {
            await CheckReleaseAsync(release, repository, removals, ct);
        }

        using var staged = await store.StageAsync(release, ct);
        using (await _gate.LockAsync(ct))
        {
            await CheckReleaseAsync(release, repository, removals, ct);
            await staged.PublishAsync(ct);
            _restartPending = true;
        }
    }

    private async Task EnsureConfiguredAsync(string repository, CancellationToken ct)
    {
        // Do not fall back to another source with the same id, or accept a URL from the request.
        var repositories = await store.GetRepositoriesAsync(ct);
        if (!repositories.Contains(repository, StringComparer.Ordinal))
        {
            throw new PluginException("The selected repository is no longer configured.");
        }
    }

    private void EnsureStillCurrent(long removals)
    {
        EnsureNoPendingRestart();
        if (removals != _repositoryRemovals)
        {
            throw new PluginException("The repository list changed. Refresh and try again.");
        }
    }

    private async Task CheckReleaseAsync(PluginRelease release, string repository, long removals, CancellationToken ct)
    {
        EnsureStillCurrent(removals);
        await EnsureConfiguredAsync(repository, ct);
        var installed = await store.GetInstalledAsync(ct);
        var current = installed.SingleOrDefault(p => string.Equals(p.Id, release.Id, StringComparison.OrdinalIgnoreCase));
        if (current is not null && !CanUpdate(current, release))
        {
            throw new PluginException("The selected release is not an update for the installed plugin.");
        }
    }

    public async Task UninstallAsync(string id, CancellationToken ct)
    {
        ValidateId(id);
        using var state = await _gate.LockAsync(ct);
        EnsureNoPendingRestart();
        await store.UninstallAsync(id, ct);
        _restartPending = true;
    }

    public static string ValidateRepository(string url)
    {
        if (url?.Trim() is not { Length: > 0 and <= 2048 } value
            || !Uri.TryCreate(value, UriKind.Absolute, out var uri)
            || uri.Scheme != Uri.UriSchemeHttps || uri.Fragment.Length != 0 || uri.Query.Length != 0
            || !OutboundRequestSecurity.TryValidateExternalHttpUri(uri, out _))
        {
            throw new PluginException("Use a public HTTPS repository URL without credentials, query or fragment.");
        }

        if (uri.AbsoluteUri.Length > 2048)
        {
            throw new PluginException("Repository URL exceeds the size limit.");
        }

        return uri.AbsoluteUri;
    }

    public static bool IsValidId(string? id)
        => id is { Length: > 0 and <= 64 }
            && id.All(c => char.IsAsciiLetterOrDigit(c) || c is '-' or '_')
            && !IsReservedName(id) && !id.Equals("repositories", StringComparison.OrdinalIgnoreCase);

    public static void ValidateId(string id)
    {
        if (!IsValidId(id))
        {
            throw new PluginException("Invalid plugin id.");
        }
    }

    public static bool IsReservedName(string name)
    {
        var stem = name.Split('.', 2)[0].ToUpperInvariant();
        return stem is "CON" or "PRN" or "AUX" or "NUL"
            || (stem.Length == 4 && stem[3] is >= '0' and <= '9' && stem[..3] is "COM" or "LPT");
    }

    private static bool CanUpdate(InstalledPlugin installed, PluginRelease release)
        => installed.Id == release.Id && Version.TryParse(release.Version, out var offered)
            && Version.TryParse(installed.Version, out var current) && offered > current;

    private void EnsureNoPendingRestart()
    {
        if (_restartPending)
        {
            throw new PluginException("Restart Listenarr before making another plugin change.");
        }
    }

    public void Dispose()
    {
        _installGate.Dispose();
        _gate.Dispose();
    }
}
