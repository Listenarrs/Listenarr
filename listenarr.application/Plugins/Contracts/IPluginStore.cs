/*
 * Listenarr - Audiobook Management System
 * Copyright (C) 2024-2026 Listenarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published
 * by the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */
namespace Listenarr.Application.Plugins.Contracts;

/// <summary>Private host state and publication of an approved package.</summary>
public interface IPluginStore
{
    Task<IReadOnlyList<string>> GetRepositoriesAsync(CancellationToken cancellationToken);
    Task SaveRepositoriesAsync(IReadOnlyList<string> repositories, CancellationToken cancellationToken);
    Task<IReadOnlyList<InstalledPlugin>> GetInstalledAsync(CancellationToken cancellationToken);
    Task<IStagedPlugin> StageAsync(PluginRelease release, CancellationToken cancellationToken);
    Task UninstallAsync(string id, CancellationToken cancellationToken);
}

/// <summary>One private, validated package. Dispose abandons any unpublished content.</summary>
public interface IStagedPlugin : IDisposable
{
    Task PublishAsync(CancellationToken cancellationToken);
}

/// <summary>Catalog and package reads. A package URL must originate in a configured catalog.</summary>
public interface IPluginRepositoryClient
{
    Task<IReadOnlyList<PluginRelease>> GetReleasesAsync(string repository, CancellationToken cancellationToken);
    Task CopyPackageAsync(string package, Stream destination, CancellationToken cancellationToken);
}

public sealed record InstalledPlugin(string Id, string Name, string Version);

public sealed record PluginRelease(
    string Id, string? Name, string Version, string? Description, string? Author, string Package);

public sealed record PluginInfo(
    string Id, string Name, string Version, string? Description, string? Author,
    string Status, string? AvailableVersion, string? Repository);

/// <summary>Only fixed, user-facing validation messages may cross this boundary.</summary>
public sealed class PluginException(string message) : Exception(message);
