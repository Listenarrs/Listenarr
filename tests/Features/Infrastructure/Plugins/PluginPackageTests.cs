/*
 * Listenarr - Audiobook Management System
 * Copyright (C) 2024-2026 Listenarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published
 * by the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */
using Listenarr.Application.Plugins.Contracts;
using Listenarr.Infrastructure.Plugins;
using Listenarr.Tests.Builders;
using Listenarr.Tests.Common;

namespace Listenarr.Tests.Features.Infrastructure.Plugins;

[Trait("Name", "PluginPackageTests")]
[Trait("Category", "Plugins")]
public sealed class PluginPackageTests : BaseTests
{
    [Fact]
    public async Task ExtractAsync_OnlyPublishesDeclaredAssetsInTheStartupSnapshot()
    {
        // Given
        var directory = FileService.GetTempDirectory(Path.Join("plugins", "demo"));
        using var zip = new PluginPackageBuilder().WithEntry("ui/private.txt").Build();

        // When
        await PluginPackage.ExtractAsync(zip, directory, default);
        var snapshot = await PluginDiscovery.LoadAsync(FileService.GetTempPath());

        // Then
        Assert.True(File.Exists(Path.Join(directory, "plugin.json")));
        Assert.Equal("/* inert */", await File.ReadAllTextAsync(Path.Join(directory, "ui", "app.js")));
        Assert.Empty(snapshot.Assemblies);
        var frontend = Assert.Single(snapshot.Frontends);
        Assert.Equal("demo", frontend.Plugin.Id);
        Assert.Equal("app.js", Assert.Single(frontend.Assets.Keys));
    }

    [Theory]
    [InlineData("../escape.txt")]
    [InlineData(@"..\escape.txt")]
    [InlineData("ui/../../escape.txt")]
    [InlineData("ui//bad.js")]
    [InlineData("/rooted.js")]
    [InlineData(@"\\host\share\escape.txt")]
    [InlineData("C:/rooted.js")]
    [InlineData("ui/con.txt")]
    [InlineData("ui/app.js:stream")]
    [InlineData("ui/app.js.")]
    [InlineData("ui/app.js ")]
    [InlineData("UI/APP.JS")]
    [InlineData("UI/other.js")]
    [InlineData("ui/app.js/child.css")]
    [InlineData("ui")]
    [InlineData("plugin.json")]
    public async Task ExtractAsync_RejectsNonPortableNamesAndDuplicates(string name)
    {
        // Given
        var directory = FileService.GetTempDirectory("staging");
        using var zip = new PluginPackageBuilder().WithEntry(name).Build();

        // When / Then
        await Assert.ThrowsAsync<PluginException>(() => PluginPackage.ExtractAsync(zip, directory, default));
        Assert.False(File.Exists(Path.Join(FileService.GetTempPath(), "escape.txt")));
    }

    [Fact]
    public async Task DiscoverAsync_UnreadableScriptDoesNotSuppressLaterPackages()
    {
        // Given
        var root = FileService.GetTempDirectory("plugins");
        foreach (var id in new[] { "alpha", "beta" })
        {
            using var archive = new PluginPackageBuilder().WithId(id).Build();
            await PluginPackage.ExtractAsync(archive, FileService.GetTempDirectory(Path.Join(root, id)), default);
        }

        using var locked = File.Open(Path.Join(root, "alpha", "ui", "app.js"), FileMode.Open, FileAccess.ReadWrite, FileShare.None);
        Assert.Equal(2, (await PluginPackage.DiscoverAsync(root, default)).Count);

        // When
        var snapshot = await PluginDiscovery.LoadAsync(FileService.GetTempPath());

        // Then
        Assert.Equal("beta", Assert.Single(snapshot.Frontends).Plugin.Id);
        Assert.Empty(snapshot.Assemblies);
    }

    [Fact]
    public async Task ExtractAsync_RejectsLinks()
    {
        // Given
        using var zip = new PluginPackageBuilder().WithEntry("ui/link", attributes: unchecked((int)0xA1FF0000)).Build();

        // When / Then
        await Assert.ThrowsAsync<PluginException>(() =>
            PluginPackage.ExtractAsync(zip, FileService.GetTempDirectory("stage"), default));
    }

    [Theory]
    [InlineData("../app.js")]
    [InlineData("https://assets.example/app.js")]
    [InlineData("//assets.example/app.js")]
    [InlineData("missing.js")]
    [InlineData("app.js?query")]
    [InlineData("app.css")]
    public async Task DiscoverAsync_IgnoresInvalidUiDeclarations(string asset)
    {
        // Given
        var directory = FileService.GetTempDirectory(Path.Join("plugins", "demo"));
        using var zip = new PluginPackageBuilder().WithFrontend(asset).Build();
        await PluginPackage.ExtractAsync(zip, directory, default);

        // When
        var snapshot = await PluginDiscovery.LoadAsync(FileService.GetTempPath());

        // Then
        Assert.Empty(snapshot.Frontends);
    }

    [Theory]
    [InlineData(".staging-123")]
    [InlineData("demo.staging")]
    [InlineData(".previous-demo")]
    [InlineData(".removed-123")]
    [InlineData("other")]
    public async Task DiscoverAsync_RejectsInactiveOrMismatchedDirectories(string name)
    {
        // Given
        var directory = FileService.GetTempDirectory(Path.Join("plugins", name));
        using var zip = new PluginPackageBuilder().Build();
        await PluginPackage.ExtractAsync(zip, directory, default);

        // When / Then
        Assert.Empty((await PluginDiscovery.LoadAsync(FileService.GetTempPath())).Frontends);
    }

    [FileLinkFact]
    public async Task DiscoverAsync_RejectsLinkedAssets()
    {
        // Given
        var directory = FileService.GetTempDirectory(Path.Join("plugins", "demo"));
        using var zip = new PluginPackageBuilder().Build();
        await PluginPackage.ExtractAsync(zip, directory, default);
        var external = await FileService.GetTempFileAsync("external.txt");
        File.CreateSymbolicLink(Path.Join(directory, "ui", "linked.js"), external);

        // When / Then
        Assert.Empty((await PluginDiscovery.LoadAsync(FileService.GetTempPath())).Frontends);
    }

    [DirectoryLinkFact]
    public async Task DiscoverAsync_RejectsLinkedPackageDirectories()
    {
        // Given
        var directory = FileService.GetTempDirectory("outside");
        using var zip = new PluginPackageBuilder().Build();
        await PluginPackage.ExtractAsync(zip, directory, default);
        Directory.CreateSymbolicLink(Path.Join(FileService.GetTempDirectory("plugins"), "demo"), directory);

        // When / Then
        Assert.Empty((await PluginDiscovery.LoadAsync(FileService.GetTempPath())).Frontends);
    }
}
