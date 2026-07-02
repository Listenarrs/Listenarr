/*
 * Listenarr - Audiobook Management System
 * Copyright (C) 2024-2026 Listenarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published
 * by the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */
using System.Reflection;
using System.Runtime.Loader;
using Listenarr.Application.Plugins.Contracts;
using Serilog;

namespace Listenarr.Infrastructure.Plugins;

/// <summary>Reads the trusted startup snapshot. No staging or retired package is a candidate.</summary>
public static class PluginDiscovery
{
    public static Task<(IReadOnlyList<Assembly> Assemblies, IReadOnlyList<PluginFrontend> Frontends)>
        LoadAsync(string contentRoot, CancellationToken cancellationToken = default)
        => LoadAsync(contentRoot, LoadAssembly, ResolveShared, cancellationToken);

    internal static async Task<(IReadOnlyList<Assembly> Assemblies, IReadOnlyList<PluginFrontend> Frontends)>
        LoadAsync(string contentRoot, Func<string, Assembly> loadAssembly, Func<AssemblyName, Assembly> resolveShared,
            CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        var root = new ApplicationPathService(contentRoot).ResolveFromContentRoot("plugins");
        var assemblies = new List<Assembly>();
        var frontends = new List<PluginFrontend>();
        try
        {
            if (!PluginPackage.IsPlainDirectory(root))
            {
                return (assemblies, frontends);
            }

            // A flat DLL is an explicit operator deployment. The installer publishes only
            // manifest-bearing directories and cannot place a DLL directly under the root.
            foreach (var file in Directory.EnumerateFiles(root, "*.dll").Order(StringComparer.Ordinal))
            {
                cancellationToken.ThrowIfCancellationRequested();
                try
                {
                    if ((File.GetAttributes(file) & FileAttributes.ReparsePoint) == 0)
                    {
                        assemblies.Add(loadAssembly(file));
                    }
                }
                catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or BadImageFormatException)
                {
                    Log.Warning("Ignoring an unreadable manual plugin assembly ({ExceptionType})", ex.GetType().Name);
                }
            }

            var packages = await PluginPackage.DiscoverAsync(root, cancellationToken);
            foreach (var package in packages.OrderBy(p => p.Plugin.Id, StringComparer.Ordinal))
            {
                cancellationToken.ThrowIfCancellationRequested();
                try
                {
                    var assets = new Dictionary<string, ReadOnlyMemory<byte>>(StringComparer.Ordinal);
                    foreach (var asset in package.Styles.Append(package.Frontend).OfType<string>())
                    {
                        var file = PluginPackage.AssetPath(package.DirectoryPath, asset);
                        assets.Add(asset, await File.ReadAllBytesAsync(file, cancellationToken));
                    }

                    // Only expose a package once all its entry assemblies are available.
                    assemblies.AddRange(LoadPackage(package, loadAssembly, resolveShared, cancellationToken));
                    frontends.Add(new PluginFrontend(package.Plugin, package.Frontend, package.Styles, assets));
                }
                catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or BadImageFormatException or PluginException)
                {
                    Log.Warning("Ignoring unreadable plugin {PluginId} ({ExceptionType})",
                        package.Plugin.Id, ex.GetType().Name);
                }
            }
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or PluginException)
        {
            Log.Warning("Plugin discovery could not finish ({ExceptionType})", ex.GetType().Name);
        }

        return (assemblies, frontends);
    }

    private static List<Assembly> LoadPackage(
        PluginPackage package, Func<string, Assembly> loadAssembly, Func<AssemblyName, Assembly> resolveShared,
        CancellationToken ct)
    {
        var loaded = new List<Assembly>();
        var backend = PluginBackendMetadata.Inspect(package.Assemblies, ct);
        foreach (var file in backend.OrderBy(file => file.HasEntry))
        {
            ct.ThrowIfCancellationRequested();
            try
            {
                var assembly = loadAssembly(file.Path);
                if (assembly.ManifestModule.ModuleVersionId != file.ModuleId)
                {
                    // A different build may already own this identity in the default context.
                    throw new FileLoadException();
                }

                // Metadata cannot see an entry inherited from another assembly. The plugin
                // loader inspects the exported types of everything that loaded.
                loaded.Add(assembly);
            }
            catch (Exception ex) when (!file.HasEntry && ex is IOException or UnauthorizedAccessException or BadImageFormatException)
            {
                // The host or an earlier plugin may already own this assembly name. Continue only if
                // that copy satisfies the bundled version. Otherwise the plugin would fail while
                // registering services and stop the host, so this throws and withholds the package.
                resolveShared(AssemblyName.GetAssemblyName(file.Path));
                Log.Warning("Plugin {PluginId} uses the copy of {Dependency} that is already loaded ({ExceptionType})",
                    package.Plugin.Id, Path.GetFileName(file.Path), ex.GetType().Name);
            }
        }

        return loaded;
    }

    internal static Assembly ResolveShared(AssemblyName name)
    {
        var assembly = AssemblyLoadContext.Default.LoadFromAssemblyName(name);
        // The runtime normally rejects an older copy, but a resolve handler can still return one.
        return assembly.GetName().Version >= name.Version ? assembly : throw new FileLoadException();
    }

    private static Assembly LoadAssembly(string file)
    {
        // Release the file handle before startup completes so updates can retire DLLs on Windows.
        using var stream = File.OpenRead(file);
        return AssemblyLoadContext.Default.LoadFromStream(stream);
    }
}
