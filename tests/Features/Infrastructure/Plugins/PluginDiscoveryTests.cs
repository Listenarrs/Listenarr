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
using Listenarr.Application.Plugins.Contracts;
using Listenarr.Infrastructure.Plugins;
using Listenarr.Tests.Builders;
using Listenarr.Tests.Common;

namespace Listenarr.Tests.Features.Infrastructure.Plugins;

[Trait("Name", "PluginDiscoveryTests")]
[Trait("Category", "Plugins")]
public sealed class PluginDiscoveryTests : BaseTests
{
    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task LoadAsync_ConflictingDependencyRequiresACompatibleLoadedCopy(bool compatible)
    {
        // Given two local metadata fixtures and a fake loader. Never load the files as code.
        await SeedPackagesAsync();
        var shared = typeof(PluginException).Assembly;
        var alpha = FakeEntry();
        var beta = FakeEntry();
        var attempts = new List<string>();

        // When
        var snapshot = await PluginDiscovery.LoadAsync(FileService.GetTempPath(), Load, Resolve, default);

        // Then
        string[] first = ["alpha/shared.dll", "alpha/entry.dll", "beta/shared.dll"];
        Assert.Equal(compatible ? [.. first, "beta/entry.dll"] : first, attempts);
        Assert.Equal(compatible ? [shared, alpha, beta] : [shared, alpha], snapshot.Assemblies);
        Assert.Equal(compatible ? ["alpha", "beta"] : ["alpha"], snapshot.Frontends.Select(item => item.Plugin.Id));

        Assembly Resolve(AssemblyName name)
        {
            Assert.Equal(shared.GetName().FullName, name.FullName);
            return compatible ? shared : throw new FileLoadException();
        }

        Assembly Load(string path)
        {
            var id = Path.GetFileName(Path.GetDirectoryName(path));
            var name = Path.GetFileName(path);
            attempts.Add($"{id}/{name}");
            if (name == "shared.dll")
            {
                return id == "alpha" ? shared : throw new FileLoadException();
            }

            return id == "alpha" ? alpha : beta;
        }
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task LoadAsync_FailedOrSubstitutedEntryWithholdsOnlyItsOwnPackage(bool substituted)
    {
        // Given
        await SeedPackagesAsync();
        var beta = FakeEntry();

        // When
        var snapshot = await PluginDiscovery.LoadAsync(
            FileService.GetTempPath(), Load, _ => throw new FileLoadException(), default);

        // Then
        Assert.Equal([typeof(PluginException).Assembly, beta], snapshot.Assemblies);
        Assert.Equal("beta", Assert.Single(snapshot.Frontends).Plugin.Id);

        Assembly Load(string path)
        {
            if (Path.GetFileName(path) == "shared.dll" || substituted
                && Path.GetFileName(Path.GetDirectoryName(path)) == "alpha")
            {
                return typeof(PluginException).Assembly;
            }

            return Path.GetFileName(Path.GetDirectoryName(path)) == "beta" ? beta : throw new FileLoadException();
        }
    }

    [Fact]
    public void ResolveShared_AcceptsTheLoadedVersionAndRejectsANewerRequest()
    {
        var name = typeof(PluginException).Assembly.GetName();
        Assert.Same(typeof(PluginException).Assembly, PluginDiscovery.ResolveShared(name));

        var newer = new AssemblyName(name.FullName) { Version = new Version(name.Version!.Major + 1, 0) };
        Assert.ThrowsAny<IOException>(() => PluginDiscovery.ResolveShared(newer));
    }

    private async Task SeedPackagesAsync()
    {
        foreach (var id in new[] { "alpha", "beta" })
        {
            var directory = FileService.GetTempDirectory(Path.Join("plugins", id));
            using var archive = new PluginPackageBuilder().WithId(id).Build();
            await PluginPackage.ExtractAsync(archive, directory, default);
            File.Copy(typeof(PluginDiscoveryTests).Assembly.Location, Path.Join(directory, "entry.dll"));
            File.Copy(typeof(PluginException).Assembly.Location, Path.Join(directory, "shared.dll"));
        }
    }

    private static Assembly FakeEntry()
    {
        var entry = new Mock<Assembly>(MockBehavior.Strict);
        entry.SetupGet(a => a.ManifestModule).Returns(typeof(PluginDiscoveryTests).Assembly.ManifestModule);
        return entry.Object;
    }
}
