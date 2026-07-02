/*
 * Listenarr - Audiobook Management System
 * Copyright (C) 2024-2026 Listenarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published
 * by the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */
using System.IO.Compression;
using Listenarr.Application.Plugins;
using Listenarr.Application.Plugins.Contracts;
using Serilog;

namespace Listenarr.Infrastructure.Plugins;

/// <summary>
/// Packages live below an operator-controlled directory, separate from libraries and downloads.
/// Staging and retirement names are never valid plugin ids. Links are never package contents.
/// </summary>
internal sealed record PluginPackage(
    InstalledPlugin Plugin, string DirectoryPath, string? Frontend, string[] Styles, string[] Assemblies)
{
    private const int MaxEntries = 1024;
    private const long MaxUncompressedBytes = 256L * 1024 * 1024;
    private sealed record Manifest(string Id, string? Name, string Version, string? Frontend, string[]? Styles);

    public static bool IsPlainDirectory(string path)
    {
        try
        {
            if ((File.GetAttributes(path) & (FileAttributes.Directory | FileAttributes.ReparsePoint))
                != FileAttributes.Directory)
            {
                throw new PluginException("An ordinary plugin directory is required.");
            }

            return true;
        }
        catch (FileNotFoundException)
        {
            return false;
        }
        catch (DirectoryNotFoundException)
        {
            return false;
        }
    }

    public static async Task<IReadOnlyList<PluginPackage>> DiscoverAsync(string root, CancellationToken ct)
    {
        ct.ThrowIfCancellationRequested();
        if (!IsPlainDirectory(root))
        {
            return [];
        }

        var packages = new List<PluginPackage>();
        foreach (var group in Directory.EnumerateDirectories(root)
                     .GroupBy(Path.GetFileName, StringComparer.OrdinalIgnoreCase))
        {
            ct.ThrowIfCancellationRequested();
            var directory = group.First();
            var id = Path.GetFileName(directory);
            if (id.StartsWith('.') || group.Count() != 1)
            {
                continue;
            }

            try
            {
                packages.Add(await ReadAsync(directory, id, ct));
            }
            catch (Exception ex) when (ex is PluginException or IOException or UnauthorizedAccessException)
            {
                Log.Warning("Ignoring invalid plugin package {PluginId} ({ExceptionType})",
                    PluginManager.IsValidId(id) ? id : "(invalid id)", ex.GetType().Name);
            }
        }

        return packages;
    }

    public static async Task<PluginPackage> ReadAsync(string directory, string id, CancellationToken ct)
    {
        PluginManager.ValidateId(id);
        ct.ThrowIfCancellationRequested();
        if (!FileSystemSafety.TryEnumerateTreeWithoutLinks(directory, out var files, out _, out _))
        {
            throw new PluginException("The plugin directory is missing, linked or unreadable.");
        }

        var manifestPath = Path.Combine(directory, "plugin.json");
        if (!files.Contains(manifestPath, StringComparer.Ordinal))
        {
            throw new PluginException("Missing plugin.json.");
        }

        await using var stream = File.OpenRead(manifestPath);
        var manifest = await PluginData.ReadJsonAsync<Manifest>(stream, ct);
        if (manifest.Id != id || !PluginData.IsVersion(manifest.Version))
        {
            throw new PluginException("Invalid plugin identity or version.");
        }

        var styles = manifest.Styles ?? [];
        if (styles.Length > 32 || styles.Distinct(StringComparer.OrdinalIgnoreCase).Count() != styles.Length)
        {
            throw new PluginException("Invalid plugin styles.");
        }

        long assetBytes = 0;
        foreach (var style in styles)
        {
            ValidateAsset(style, ".css");
        }

        if (manifest.Frontend is not null)
        {
            ValidateAsset(manifest.Frontend, ".js");
        }

        var assemblies = files.Where(file => Path.GetDirectoryName(file) == directory
            && file.EndsWith(".dll", StringComparison.OrdinalIgnoreCase)).Order(StringComparer.Ordinal).ToArray();
        if (assemblies.Length == 0 && manifest.Frontend is null && styles.Length == 0)
        {
            throw new PluginException("The package contains no plugin entry point.");
        }

        return new PluginPackage(
            new InstalledPlugin(id, manifest.Name ?? id, manifest.Version),
            directory, manifest.Frontend, styles, assemblies);

        void ValidateAsset(string asset, string extension)
        {
            if (!IsSafePath(asset) || !asset.EndsWith(extension, StringComparison.OrdinalIgnoreCase)
                || !files.Contains(AssetPath(directory, asset), StringComparer.Ordinal))
            {
                throw new PluginException("Invalid or missing plugin UI asset.");
            }

            var length = new FileInfo(AssetPath(directory, asset)).Length;
            if (length > 16L * 1024 * 1024 - assetBytes)
            {
                throw new PluginException("Plugin UI exceeds the size limit.");
            }

            assetBytes += length;
        }
    }

    public static string AssetPath(string directory, string asset)
        => Path.Combine(directory, "ui", asset.Replace('/', Path.DirectorySeparatorChar));

    private static bool IsSafePath(string name)
        => name is { Length: > 0 and <= 240 }
            && name.Split('/').All(segment => segment is { Length: > 0 and <= 128 }
                && !segment.StartsWith('.') && !segment.EndsWith('.')
                && segment.All(c => char.IsAsciiLetterOrDigit(c) || c is '-' or '_' or '.')
                && !PluginManager.IsReservedName(segment));

    public static async Task ExtractAsync(Stream zip, string staging, CancellationToken ct)
    {
        ct.ThrowIfCancellationRequested();
        if (!IsPlainDirectory(staging) || Directory.EnumerateFileSystemEntries(staging).Any())
        {
            throw new PluginException("Plugin staging must be an empty, unlinked directory.");
        }

        using var archive = new ZipArchive(zip, ZipArchiveMode.Read, leaveOpen: true);
        if (archive.Entries.Count > MaxEntries)
        {
            throw new PluginException("Too many plugin archive entries.");
        }

        var paths = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var components = new Dictionary<string, (string Path, bool Directory)>(StringComparer.OrdinalIgnoreCase);
        long remaining = MaxUncompressedBytes;
        foreach (var entry in archive.Entries)
        {
            ct.ThrowIfCancellationRequested();
            var isDirectory = entry.FullName.EndsWith('/');
            var name = isDirectory ? entry.FullName[..^1] : entry.FullName;
            var kind = (entry.ExternalAttributes >> 16) & 0xF000;
            if (!IsSafePath(name) || !paths.Add(name)
                || (entry.ExternalAttributes & (int)FileAttributes.ReparsePoint) != 0
                || (kind != 0 && kind != (isDirectory ? 0x4000 : 0x8000)))
            {
                throw new PluginException("Invalid, duplicate or linked plugin archive entry.");
            }

            // Reject aliases in ancestor names, and reject a file used as a directory
            // in either entry order. This gives the same result on Linux and Windows.
            var component = name;
            var directory = isDirectory;
            while (true)
            {
                if (components.TryGetValue(component, out var prior) && prior != (component, directory))
                {
                    throw new PluginException("Conflicting plugin archive paths.");
                }

                components[component] = (component, directory);
                var slash = component.LastIndexOf('/');
                if (slash < 0)
                {
                    break;
                }

                component = component[..slash];
                directory = true;
            }

            var target = Path.Combine(staging, name.Replace('/', Path.DirectorySeparatorChar));
            if (isDirectory)
            {
                Directory.CreateDirectory(target);
                continue;
            }

            if (entry.Length > remaining)
            {
                throw new PluginException("Plugin archive exceeds the uncompressed size limit.");
            }

            Directory.CreateDirectory(Path.GetDirectoryName(target)!);
            await using var source = await entry.OpenAsync(ct);
            await using var destination = new FileStream(target, FileMode.CreateNew, FileAccess.Write, FileShare.None,
                bufferSize: 81920, useAsync: true);
            var copied = await PluginData.CopyBoundedAsync(source, destination, entry.Length, ct);
            if (copied != entry.Length)
            {
                throw new PluginException("Incomplete plugin archive entry.");
            }

            remaining -= copied;
        }
    }
}
