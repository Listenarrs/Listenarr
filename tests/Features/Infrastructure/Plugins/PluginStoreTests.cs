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

[Trait("Name", "PluginStoreTests")]
[Trait("Category", "Plugins")]
public sealed class PluginStoreTests : BaseTests
{
    private static readonly PluginRelease Release = new("demo", "Demo", "1.0.0", null, null, "https://catalog.example/demo.zip");
    private readonly Mock<IFileSystem> _files = new(MockBehavior.Strict);
    private readonly Mock<IPluginRepositoryClient> _client = new(MockBehavior.Strict);
    private IPluginStore Store => _provider.GetRequiredService<IPluginStore>();
    private string Root => _applicationPathService.ResolveFromContentRoot("plugins");

    public PluginStoreTests()
    {
        _files.Setup(f => f.EnumerateFileSystemEntries(It.IsAny<string>()))
            .Returns((string path) => Directory.GetFileSystemEntries(path));
        _files.Setup(f => f.DeleteDirectory(It.IsAny<string>(), true))
            .Callback((string path, bool recursive) => Directory.Delete(path, recursive));
        Init(s => s.WithSingleton(_files.Object).WithSingleton(_client.Object));
        Serve(Release);
    }

    [Theory]
    [InlineData(true, false)]
    [InlineData(false, false)]
    [InlineData(false, true)]
    public async Task InstallAsync_InvalidBackendLeavesThePreviousReleaseIntact(bool truncated, bool includeUi)
    {
        // Given the local test assembly contains a harmless composition fixture. Never load its staged copy.
        var fixture = await File.ReadAllBytesAsync(typeof(PluginStoreTests).Assembly.Location);
        await SeedInstalledAsync(fixture);
        var invalid = truncated ? fixture[..(fixture.Length / 2)]
            : await File.ReadAllBytesAsync(typeof(PluginException).Assembly.Location);
        Serve(Release, new PluginPackageBuilder().WithBackend(invalid).WithFrontend(includeUi ? "app.js" : null));

        // When / Then
        await Assert.ThrowsAsync<PluginException>(() => InstallAsync(Release, default));
        Assert.Equal("0.9.0", Assert.Single(await Store.GetInstalledAsync(default)).Version);
        Assert.Equal("demo", Path.GetFileName(Assert.Single(Directory.GetFileSystemEntries(Root))));
        var preserved = await File.ReadAllBytesAsync(Path.Join(Root, "demo", "fixture.dll"));
        Assert.True(fixture.AsSpan().SequenceEqual(preserved));
    }

    [Fact]
    public async Task InstallAsync_AcceptsAnEntryWithALocalGenericBaseWithoutLoadingIt()
    {
        // Given
        var fixture = await File.ReadAllBytesAsync(typeof(PluginStoreTests).Assembly.Location);
        Serve(Release, new PluginPackageBuilder().WithFrontend(null).WithBackend(fixture));

        // When
        await InstallAsync(Release, default);

        // Then
        Assert.Equal("1.0.0", Assert.Single(await Store.GetInstalledAsync(default)).Version);
        Assert.True(File.Exists(Path.Join(Root, "demo", "fixture.dll")));
    }

    [Fact]
    public async Task InstallAsync_PartialCleanupLeavesOnlyRetiredDataAndDoesNotBlockNextUpdate()
    {
        // Given
        await SeedInstalledAsync();
        _files.Setup(f => f.DeleteDirectory(It.IsAny<string>(), true))
            .Callback((string path, bool _) =>
            {
                Assert.StartsWith(".removed-", Path.GetFileName(path));
                File.Delete(Path.Join(path, "ui", "app.js"));
                throw new UnauthorizedAccessException();
            });

        // When
        await InstallAsync(Release, default);
        var retired = Assert.Single(Directory.GetDirectories(Root, ".removed-*"));
        Assert.False(File.Exists(Path.Join(retired, "ui", "app.js")));
        Assert.False(Directory.Exists(Path.Join(Root, ".previous-demo")));
        Assert.Equal("1.0.0", Assert.Single(await Store.GetInstalledAsync(default)).Version);
        var update = Release with { Version = "1.1.0" };
        Serve(update);
        await InstallAsync(update, default);

        // Then
        Assert.Equal("1.1.0", Assert.Single(await Store.GetInstalledAsync(default)).Version);
        Assert.Equal(2, Directory.GetDirectories(Root, ".removed-*").Length);
        Assert.False(Directory.Exists(Path.Join(Root, ".previous-demo")));
    }

    [Fact]
    public async Task InstallAsync_PublicationFailureRollsBackTheCurrentPackage()
    {
        // Given
        await SeedInstalledAsync();
        // Simulate loss of the staged directory after validation, immediately before publication.
        _files.Setup(f => f.EnumerateFileSystemEntries(Root)).Returns(() =>
        {
            Directory.Delete(Assert.Single(Directory.GetDirectories(Root, ".staging-*")), recursive: true);
            return Directory.GetFileSystemEntries(Root);
        });

        // When
        await Assert.ThrowsAnyAsync<IOException>(() => InstallAsync(Release, default));

        // Then
        Assert.Equal("0.9.0", Assert.Single(await Store.GetInstalledAsync(default)).Version);
        Assert.Equal("demo", Path.GetFileName(Assert.Single(Directory.GetFileSystemEntries(Root))));
    }

    [Fact]
    public async Task InstallAsync_CancellationAfterStagingPreventsPublication()
    {
        // Given
        using var cancellation = new CancellationTokenSource();
        _files.Setup(f => f.EnumerateFileSystemEntries(Root)).Returns(() =>
        {
            Assert.Single(Directory.GetDirectories(Root, ".staging-*"));
            cancellation.Cancel();
            return Directory.GetFileSystemEntries(Root);
        });

        // When / Then
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => InstallAsync(Release, cancellation.Token));
        Assert.Empty(Directory.GetFileSystemEntries(Root));
    }

    [Fact]
    public async Task StageAsync_RechecksRecoveryBackupBeforePublicationAndDiscardsStaging()
    {
        // Given
        await SeedInstalledAsync();
        using var staged = await Store.StageAsync(Release, default);
        var previous = FileService.GetTempDirectory(Path.Join(Root, ".previous-demo"));
        var original = await FileService.GetFileAsync(previous, "original.txt");

        // When / Then
        await Assert.ThrowsAsync<PluginException>(() => staged.PublishAsync(default));
        Assert.Equal("test", await File.ReadAllTextAsync(original));
        Assert.Equal("0.9.0", Assert.Single(await Store.GetInstalledAsync(default)).Version);
        Assert.Empty(Directory.GetDirectories(Root, ".staging-*"));
    }

    private async Task InstallAsync(PluginRelease release, CancellationToken ct)
    {
        using var staged = await Store.StageAsync(release, ct);
        await staged.PublishAsync(ct);
    }

    private async Task SeedInstalledAsync(byte[]? backend = null)
    {
        var directory = FileService.GetTempDirectory(Path.Join(Root, "demo"));
        var builder = new PluginPackageBuilder().WithVersion("0.9.0");
        if (backend is not null)
        {
            builder.WithBackend(backend).WithFrontend(null);
        }

        using var package = builder.Build();
        await PluginPackage.ExtractAsync(package, directory, default);
    }

    private void Serve(PluginRelease release, PluginPackageBuilder? builder = null)
    {
        _client.Setup(c => c.CopyPackageAsync(release.Package, It.IsAny<Stream>(), It.IsAny<CancellationToken>()))
            .Returns(async (string _, Stream destination, CancellationToken ct) =>
            {
                using var package = (builder ?? new PluginPackageBuilder()).WithVersion(release.Version).Build();
                await package.CopyToAsync(destination, ct);
            });
    }
}
