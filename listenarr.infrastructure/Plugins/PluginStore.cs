/*
 * Listenarr - Audiobook Management System
 * Copyright (C) 2024-2026 Listenarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published
 * by the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */
using System.Text.Json;
using Listenarr.Application.Plugins;
using Listenarr.Application.Plugins.Contracts;
using Microsoft.Extensions.Logging;

namespace Listenarr.Infrastructure.Plugins;

internal sealed class PluginStore(
    IApplicationPathService paths,
    IFileSystem fileSystem,
    IPluginRepositoryClient client,
    ILogger<PluginStore> logger) : IPluginStore
{
    private readonly string _root = paths.ResolveFromContentRoot("plugins");
    private readonly string _repositories = paths.ResolveFromConfig("plugin-repositories.json");

    public async Task<IReadOnlyList<string>> GetRepositoriesAsync(CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        try
        {
            if (!PluginPackage.IsPlainDirectory(paths.ConfigRootPath))
            {
                return [];
            }

            if (new FileInfo(_repositories).LinkTarget is not null)
            {
                throw new PluginException("Linked repository configuration is not supported.");
            }

            await using var stream = File.OpenRead(_repositories);
            var repositories = await PluginData.ReadJsonAsync<string[]>(stream, cancellationToken);
            if (repositories.Length > PluginManager.MaxRepositories || repositories.Any(url => PluginManager.ValidateRepository(url) != url)
                || repositories.Distinct(StringComparer.Ordinal).Count() != repositories.Length)
            {
                throw new PluginException("Invalid repository configuration.");
            }

            return repositories;
        }
        catch (FileNotFoundException)
        {
            return [];
        }
        catch (Exception ex) when (ex is PluginException or IOException or UnauthorizedAccessException)
        {
            cancellationToken.ThrowIfCancellationRequested();
            // Keep reads strict for mutations. Only listing installed packages can tolerate this failure.
            throw new PluginException("Cannot read the plugin repository list. Check config/plugin-repositories.json and its permissions.");
        }
    }

    public async Task SaveRepositoriesAsync(IReadOnlyList<string> repositories, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (!PluginPackage.IsPlainDirectory(paths.ConfigRootPath))
        {
            Directory.CreateDirectory(paths.ConfigRootPath);
        }

        var temporary = $"{_repositories}.{Guid.NewGuid():N}.tmp";
        try
        {
            await using (var file = new FileStream(temporary, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                await JsonSerializer.SerializeAsync(file, repositories, cancellationToken: cancellationToken);
            }

            RequestCancellationBoundary.EnterNonCancelablePhase(cancellationToken);
            File.Move(temporary, _repositories, overwrite: true);
        }
        finally
        {
            File.Delete(temporary);
        }
    }

    public async Task<IReadOnlyList<InstalledPlugin>> GetInstalledAsync(CancellationToken cancellationToken)
        => (await PluginPackage.DiscoverAsync(_root, cancellationToken)).Select(p => p.Plugin).ToArray();

    public async Task<IStagedPlugin> StageAsync(PluginRelease release, CancellationToken cancellationToken)
    {
        PluginManager.ValidateId(release.Id);
        cancellationToken.ThrowIfCancellationRequested();
        if (!PluginPackage.IsPlainDirectory(_root))
        {
            CreatePrivateDirectory(_root);
        }

        EnsureNoBackup(release.Id);
        var staging = Path.Combine(_root, $".staging-{Guid.NewGuid():N}");
        CreatePrivateDirectory(staging);
        try
        {
            await DownloadAndValidateAsync(release, staging, cancellationToken);
            return new StagedPlugin(this, release, staging);
        }
        catch
        {
            TryCleanDirectory(staging);
            throw;
        }
    }

    private sealed class StagedPlugin(PluginStore owner, PluginRelease release, string directory) : IStagedPlugin
    {
        private string? _directory = directory;

        public async Task PublishAsync(CancellationToken cancellationToken)
        {
            var staging = Interlocked.Exchange(ref _directory, null)
                ?? throw new ObjectDisposedException(nameof(StagedPlugin));
            try
            {
                await owner.PublishAsync(release, staging, cancellationToken);
            }
            finally
            {
                owner.TryCleanDirectory(staging);
            }
        }

        public void Dispose()
        {
            if (Interlocked.Exchange(ref _directory, null) is { } staging)
            {
                owner.TryCleanDirectory(staging);
            }
        }
    }

    private string EnsureNoBackup(string id)
    {
        var previous = Path.Combine(_root, $".previous-{id}");
        if (PluginPackage.IsPlainDirectory(previous))
        {
            throw new PluginException("A previous package needs administrator recovery.");
        }

        return previous;
    }

    private async Task PublishAsync(PluginRelease release, string staging, CancellationToken ct)
    {
        ct.ThrowIfCancellationRequested();
        if (!PluginPackage.IsPlainDirectory(_root) || !PluginPackage.IsPlainDirectory(staging))
        {
            throw new PluginException("The staged package is no longer available.");
        }

        var previous = EnsureNoBackup(release.Id);
        var target = Path.Combine(_root, release.Id);
        var replacing = await CheckTargetAsync(release.Id, target, ct);
        RequestCancellationBoundary.EnterNonCancelablePhase(ct);
        // Same-volume renames keep the old package recoverable if publication fails. A crash
        // between the renames leaves a hidden backup, never a half-extracted active plugin.
        if (replacing)
        {
            Directory.Move(target, previous);
        }

        try
        {
            Directory.Move(staging, target);
        }
        catch (Exception ex) when (replacing && ex is IOException or UnauthorizedAccessException)
        {
            Directory.Move(previous, target);
            throw;
        }

        if (replacing)
        {
            TryRetireBackup(previous);
        }

        logger.LogInformation("Installed plugin {Id} v{Version}", release.Id, release.Version);
    }

    private async Task DownloadAndValidateAsync(PluginRelease release, string staging, CancellationToken ct)
    {
        var archivePath = Path.Combine(_root, $".package-{Guid.NewGuid():N}.zip");
        await using var archive = new FileStream(archivePath, FileMode.CreateNew, FileAccess.ReadWrite,
            FileShare.None, 81920, FileOptions.DeleteOnClose | FileOptions.Asynchronous);
        await client.CopyPackageAsync(release.Package, archive, ct);
        archive.Position = 0;
        try
        {
            await PluginPackage.ExtractAsync(archive, staging, ct);
        }
        catch (InvalidDataException)
        {
            throw new PluginException("Invalid plugin archive.");
        }

        var package = await PluginPackage.ReadAsync(staging, release.Id, ct);
        if (package.Plugin.Version != release.Version)
        {
            throw new PluginException("The package does not match the selected release.");
        }

        PluginBackendMetadata.Inspect(package.Assemblies, ct);
    }

    public async Task UninstallAsync(string id, CancellationToken cancellationToken)
    {
        PluginManager.ValidateId(id);
        cancellationToken.ThrowIfCancellationRequested();
        var target = Path.Combine(_root, id);
        if (!PluginPackage.IsPlainDirectory(_root) || !await CheckTargetAsync(id, target, cancellationToken))
        {
            throw new PluginException("Plugin is not installed.");
        }

        RequestCancellationBoundary.EnterNonCancelablePhase(cancellationToken);
        RetireDirectory(target);
        logger.LogInformation("Uninstalled plugin {Id}", id);
    }

    private void TryRetireBackup(string previous)
    {
        try
        {
            RetireDirectory(previous);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            // Publication succeeded. If retirement itself failed, leave an intact backup for recovery.
            logger.LogWarning("Could not retire a previous plugin package ({ExceptionType})", ex.GetType().Name);
        }
    }

    private void RetireDirectory(string directory)
    {
        // A partially deleted directory must never look like a recoverable backup or block a later update.
        var retired = Path.Combine(_root, $".removed-{Guid.NewGuid():N}");
        Directory.Move(directory, retired);
        TryCleanDirectory(retired);
    }

    private async Task<bool> CheckTargetAsync(string id, string target, CancellationToken ct)
    {
        // A similarly named directory, an unrecognized folder or a link is never ours to replace.
        var matches = fileSystem.EnumerateFileSystemEntries(_root)
            .Where(path => string.Equals(Path.GetFileName(path), id, StringComparison.OrdinalIgnoreCase))
            .ToArray();
        if (matches.Length == 0)
        {
            return false;
        }

        if (matches.Length != 1 || matches[0] != target)
        {
            throw new PluginException("Conflicting plugin directory.");
        }

        await PluginPackage.ReadAsync(target, id, ct);
        return true;
    }

    private static void CreatePrivateDirectory(string directory)
    {
        if (OperatingSystem.IsWindows())
        {
            Directory.CreateDirectory(directory);
        }
        else
        {
            Directory.CreateDirectory(directory,
                UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        }
    }

    private void TryCleanDirectory(string directory)
    {
        try
        {
            if (PluginPackage.IsPlainDirectory(directory)
                && FileSystemSafety.TryEnumerateTreeWithoutLinks(directory, out _, out _, out _))
            {
                fileSystem.DeleteDirectory(directory, recursive: true);
            }
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or PluginException)
        {
            // The rename has already succeeded. A retained directory is never a startup candidate.
            logger.LogWarning("Retained inactive plugin directory ({ExceptionType})", ex.GetType().Name);
        }
    }
}
