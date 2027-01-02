/*
 * Listenarr - Audiobook Management System
 * Copyright (C) 2024-2026 Listenarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published
 * by the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */
using Listenarr.Application.Plugins;
using Listenarr.Application.Plugins.Contracts;
using Listenarr.Infrastructure.Plugins;
using Listenarr.Tests.Builders;
using Listenarr.Tests.Common;

namespace Listenarr.Tests.Features.Application.Plugins;

[Trait("Name", "PluginManagerTests")]
[Trait("Category", "Plugins")]
public sealed class PluginManagerTests : BaseTests
{
    private const string Repository = "https://catalog.example/plugins.json";
    private const string OtherRepository = "https://second.example/plugins.json";
    private const string Package = "https://catalog.example/demo.zip";
    private static readonly PluginRelease Release = new("demo", "Demo", "1.0.0", null, null, Package);
    private readonly Mock<IPluginRepositoryClient> _client = new(MockBehavior.Strict);
    private PluginManager Manager => _provider.GetRequiredService<PluginManager>();
    private string Root => _applicationPathService.ResolveFromContentRoot("plugins");

    public PluginManagerTests()
    {
        _client.Setup(c => c.GetReleasesAsync(It.IsAny<string>(), It.IsAny<CancellationToken>()))
            .ReturnsAsync([Release]);
        Init(s => s.WithSingleton(_client.Object));
    }

    [Fact]
    public async Task AddRepositoryAsync_SerializesConcurrentChangesAndDeduplicates()
    {
        // Given / When
        await Task.WhenAll(Manager.AddRepositoryAsync(Repository, default),
            Manager.AddRepositoryAsync(OtherRepository, default),
            Manager.AddRepositoryAsync(Repository, default));

        // Then
        Assert.Equal([Repository, OtherRepository], await Manager.GetRepositoriesAsync(default));
        Assert.Equal([OtherRepository], await Manager.RemoveRepositoryAsync(Repository, default));
        Assert.False(Directory.Exists(Root));
    }

    [Fact]
    public async Task InstallAsync_BindsTheSelectedCatalogAndVersionAndOnlyCommitsOnce()
    {
        // Given
        await Manager.AddRepositoryAsync(Repository, default);
        var offer = Assert.Single(await Manager.ListAsync(default));
        Assert.Equal("available", offer.Status);
        Assert.Equal(Repository, offer.Repository);
        using var package = new PluginPackageBuilder().Build();
        Serve(package);

        // When
        await Assert.ThrowsAsync<PluginException>(() =>
            Manager.InstallAsync("demo", OtherRepository, "1.0.0", default));
        await Assert.ThrowsAsync<PluginException>(() =>
            Manager.InstallAsync("demo", Repository, "2.0.0", default));
        await Manager.InstallAsync(offer.Id, offer.Repository!, offer.Version, default);

        // Then
        Assert.Equal("installed", Assert.Single(await Manager.ListAsync(default)).Status);
        _client.Verify(c => c.CopyPackageAsync(Package, It.IsAny<Stream>(), It.IsAny<CancellationToken>()), Times.Once);
        await Assert.ThrowsAsync<PluginException>(() => Manager.UninstallAsync("demo", default));
        Assert.Equal("demo", Path.GetFileName(Assert.Single(Directory.GetFileSystemEntries(Root))));
    }

    [Fact]
    public async Task InstallAsync_InvalidUpdatesPreserveInstalledCopyAndAllowRetry()
    {
        // Given
        await Manager.AddRepositoryAsync(Repository, default);
        await SeedInstalledAsync("0.9.0");
        var offer = Assert.Single(await Manager.ListAsync(default));
        Assert.Equal("update", offer.Status);
        using var wrongVersion = new PluginPackageBuilder().WithVersion("1.1.0").Build();
        Serve(wrongVersion);

        // When
        await Assert.ThrowsAsync<PluginException>(() =>
            Manager.InstallAsync("demo", Repository, "1.0.0", default));

        // Then
        Assert.Equal("0.9.0", Assert.Single(await Manager.ListAsync(default)).Version);
        Assert.Single(Directory.GetFileSystemEntries(Root));
        using var valid = new PluginPackageBuilder().Build();
        Serve(valid);
        await Manager.InstallAsync("demo", Repository, "1.0.0", default);
        Assert.Equal("1.0.0", Assert.Single(await Manager.ListAsync(default)).Version);
        Assert.Single(Directory.GetFileSystemEntries(Root));
    }

    [Fact]
    public async Task InstallAsync_CancellationDuringDownloadCleansStagingAndLeavesOldVersion()
    {
        // Given
        await Manager.AddRepositoryAsync(Repository, default);
        await SeedInstalledAsync("0.9.0");
        using var cancellation = new CancellationTokenSource();
        _client.Setup(c => c.CopyPackageAsync(Package, It.IsAny<Stream>(), cancellation.Token))
            .Returns(() =>
            {
                cancellation.Cancel();
                return Task.FromCanceled(cancellation.Token);
            });

        // When
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() =>
            Manager.InstallAsync("demo", Repository, "1.0.0", cancellation.Token));

        // Then
        Assert.Equal("0.9.0", Assert.Single(await Manager.ListAsync(default)).Version);
        Assert.Single(Directory.GetFileSystemEntries(Root));
        await Manager.UninstallAsync("demo", default);
        Assert.Empty(Directory.GetFileSystemEntries(Root));
    }

    [Fact]
    public async Task InstallAndUninstall_NeverReplaceAnUnrecognizedDirectory()
    {
        // Given
        await Manager.AddRepositoryAsync(Repository, default);
        var directory = FileService.GetTempDirectory(Path.Join(Root, "demo"));
        var unrelated = await FileService.GetFileAsync(directory, "existing.txt");
        using var package = new PluginPackageBuilder().Build();
        Serve(package);

        // When / Then
        await Assert.ThrowsAsync<PluginException>(() => Manager.InstallAsync("demo", Repository, "1.0.0", default));
        await Assert.ThrowsAsync<PluginException>(() => Manager.UninstallAsync("demo", default));
        Assert.Equal("test", await File.ReadAllTextAsync(unrelated));
        Assert.Single(Directory.GetFileSystemEntries(Root));
    }

    [Fact]
    public async Task InstallAsync_DoesNotOverwriteAnInterruptedUpdatesBackup()
    {
        // Given
        await Manager.AddRepositoryAsync(Repository, default);
        var previous = FileService.GetTempDirectory(Path.Join(Root, ".previous-demo"));
        var original = await FileService.GetFileAsync(previous, "original.txt");

        // When / Then
        await Assert.ThrowsAsync<PluginException>(() =>
            Manager.InstallAsync("demo", Repository, "1.0.0", default));
        Assert.Equal("test", await File.ReadAllTextAsync(original));
        Assert.Single(Directory.GetFileSystemEntries(Root));
        _client.Verify(c => c.CopyPackageAsync(It.IsAny<string>(), It.IsAny<Stream>(),
            It.IsAny<CancellationToken>()), Times.Never);
    }

    [DirectoryLinkFact]
    public async Task InstallAsync_RejectsLinkedPluginRootBeforeWriting()
    {
        // Given
        await Manager.AddRepositoryAsync(Repository, default);
        var external = FileService.GetTempDirectory("external");
        Directory.CreateSymbolicLink(Root, external);

        // When / Then
        await Assert.ThrowsAsync<PluginException>(() =>
            Manager.InstallAsync("demo", Repository, "1.0.0", default));
        Assert.Empty(Directory.GetFileSystemEntries(external));
    }

    [Fact]
    public async Task ListAsync_InstalledInventoryAndRemovalDoNotWaitForCatalogRefresh()
    {
        // Given
        await Manager.AddRepositoryAsync(Repository, default);
        await SeedInstalledAsync("0.9.0");
        var started = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var pending = new TaskCompletionSource<IReadOnlyList<PluginRelease>>(TaskCreationOptions.RunContinuationsAsynchronously);
        _client.Setup(c => c.GetReleasesAsync(Repository, It.IsAny<CancellationToken>()))
            .Returns((string _, CancellationToken token) =>
            {
                started.TrySetResult();
                return pending.Task.WaitAsync(token);
            });
        using var timeout = OperationTimeout();
        var refresh = Manager.ListAsync(timeout.Token);

        // When / Then
        try
        {
            await started.Task.WaitAsync(timeout.Token);
            var current = Assert.Single(await Manager.ListAsync(timeout.Token, installedOnly: true));
            Assert.Equal("installed", current.Status);
            Assert.Null(current.Repository);
            await Manager.UninstallAsync(current.Id, timeout.Token);
            Assert.Empty(await Manager.ListAsync(timeout.Token, installedOnly: true));
            Assert.False(refresh.IsCompleted);
        }
        finally
        {
            pending.TrySetResult([]);
            await refresh;
        }
    }

    [Theory]
    [InlineData("add")]
    [InlineData("catalog")]
    [InlineData("package")]
    public async Task UninstallAsync_WinsWhileAnotherMutationWaitsForTheNetwork(string phase)
    {
        // Given
        await Manager.AddRepositoryAsync(Repository, default);
        await SeedInstalledAsync("0.9.0");
        using var timeout = OperationTimeout();
        var ct = timeout.Token;
        var (started, resume) = PauseRequest(phase);
        Task operation = phase == "add"
            ? Manager.AddRepositoryAsync(OtherRepository, ct)
            : Manager.InstallAsync("demo", Repository, "1.0.0", ct);

        // When
        try
        {
            await started.WaitAsync(ct);
            var current = Assert.Single(await Manager.ListAsync(ct, installedOnly: true));
            Assert.Equal("0.9.0", current.Version);
            await Manager.UninstallAsync(current.Id, ct);
            Assert.Empty(await Manager.ListAsync(ct, installedOnly: true));
            Assert.False(operation.IsCompleted);
        }
        finally
        {
            resume.SetResult();
        }

        // Then a late response can neither commit a change nor resurrect a removed package.
        await Assert.ThrowsAsync<PluginException>(() => operation);
        Assert.Empty(Directory.GetFileSystemEntries(Root));
        Assert.Equal([Repository], await Manager.GetRepositoriesAsync(ct));
        _client.Verify(c => c.CopyPackageAsync(Package, It.IsAny<Stream>(), ct),
            phase == "package" ? Times.Once() : Times.Never());
    }

    [Theory]
    [InlineData("catalog")]
    [InlineData("package")]
    public async Task InstallAsync_RevokingAndReaddingRepositoryInvalidatesPendingInstall(string phase)
    {
        // Given
        await Manager.AddRepositoryAsync(Repository, default);
        await SeedInstalledAsync("0.9.0");
        using var timeout = OperationTimeout();
        var ct = timeout.Token;
        var (started, resume) = PauseRequest(phase);
        var operation = Manager.InstallAsync("demo", Repository, "1.0.0", ct);

        // When
        try
        {
            await started.WaitAsync(ct);
            Assert.Empty(await Manager.RemoveRepositoryAsync(Repository, ct));
            _client.Setup(c => c.GetReleasesAsync(Repository, ct)).ReturnsAsync([Release]);
            Assert.Equal([Repository], await Manager.AddRepositoryAsync(Repository, ct));
        }
        finally
        {
            resume.SetResult();
        }

        // Then
        await Assert.ThrowsAsync<PluginException>(() => operation);
        Assert.Equal("0.9.0", Assert.Single(await Manager.ListAsync(ct, installedOnly: true)).Version);
        Assert.Equal("demo", Path.GetFileName(Assert.Single(Directory.GetFileSystemEntries(Root))));
        _client.Verify(c => c.CopyPackageAsync(Package, It.IsAny<Stream>(), ct),
            phase == "package" ? Times.Once() : Times.Never());
    }

    [Fact]
    public async Task InstallAsync_ConcurrentRequestsPublishOnlyOnce()
    {
        // Given
        await Manager.AddRepositoryAsync(Repository, default);
        using var timeout = OperationTimeout();
        var ct = timeout.Token;
        var (started, resume) = PauseRequest("package");
        var first = Manager.InstallAsync("demo", Repository, "1.0.0", ct);
        await started.WaitAsync(ct);

        // When
        var second = Manager.InstallAsync("demo", Repository, "1.0.0", ct);
        resume.SetResult();
        await first;

        // Then
        await Assert.ThrowsAsync<PluginException>(() => second);
        _client.Verify(c => c.CopyPackageAsync(Package, It.IsAny<Stream>(), ct), Times.Once);
        Assert.Equal("demo", Path.GetFileName(Assert.Single(Directory.GetFileSystemEntries(Root))));
    }

    [Fact]
    public async Task AddRepositoryAsync_RechecksTheLimitAfterTheCatalogArrives()
    {
        // Given
        for (var index = 1; index < PluginManager.MaxRepositories; index++)
        {
            await Manager.AddRepositoryAsync($"https://catalog.example/{index}.json", default);
        }

        using var timeout = OperationTimeout();
        var ct = timeout.Token;
        var (started, resume) = PauseRequest("add");
        var pending = Manager.AddRepositoryAsync(OtherRepository, ct);

        // When
        try
        {
            await started.WaitAsync(ct);
            await Manager.AddRepositoryAsync(Repository, ct);
        }
        finally
        {
            resume.SetResult();
        }

        // Then
        await Assert.ThrowsAsync<PluginException>(() => pending);
        var repositories = await Manager.GetRepositoriesAsync(ct);
        Assert.Equal(PluginManager.MaxRepositories, repositories.Count);
        Assert.Contains(Repository, repositories);
        Assert.DoesNotContain(OtherRepository, repositories);
    }

    [Fact]
    public async Task ListAsync_CorruptRepositoryListDoesNotPreventRemovalOrAllowOverwritingIt()
    {
        // Given
        await SeedInstalledAsync("0.9.0");
        var file = await FileService.GetFileAsync(FileService.GetTempDirectory("config"), "plugin-repositories.json", "{");

        // When / Then
        var current = Assert.Single(await Manager.ListAsync(default));
        Assert.Equal("installed", current.Status);
        Assert.Null(current.Repository);
        await Assert.ThrowsAsync<PluginException>(() => Manager.GetRepositoriesAsync(default));
        await Assert.ThrowsAsync<PluginException>(() => Manager.InstallAsync("demo", Repository, "1.0.0", default));
        await Manager.UninstallAsync(current.Id, default);
        Assert.Empty(await Manager.ListAsync(default));
        Assert.Equal("{", await File.ReadAllTextAsync(file));
        _client.VerifyNoOtherCalls();
    }

    [FileLinkFact]
    public async Task ListAsync_LinkedRepositoryFileDoesNotHideInstalledPackages()
    {
        // Given
        await SeedInstalledAsync("0.9.0");
        var file = await FileService.GetFileAsync(FileService.GetTempPath(), "outside.json", "[]");
        File.CreateSymbolicLink(Path.Join(FileService.GetTempDirectory("config"), "plugin-repositories.json"), file);

        // When / Then
        Assert.Equal("demo", Assert.Single(await Manager.ListAsync(default)).Id);
        await Assert.ThrowsAsync<PluginException>(() => Manager.AddRepositoryAsync(Repository, default));
        Assert.Equal("[]", await File.ReadAllTextAsync(file));
        _client.VerifyNoOtherCalls();
    }

    [DirectoryLinkFact]
    public async Task ListAsync_LinkedConfigurationDirectoryDoesNotHideInstalledPackages()
    {
        // Given
        await SeedInstalledAsync("0.9.0");
        var directory = FileService.GetTempDirectory("external");
        Directory.CreateSymbolicLink(_applicationPathService.ConfigRootPath, directory);

        // When / Then
        Assert.Equal("demo", Assert.Single(await Manager.ListAsync(default)).Id);
        await Assert.ThrowsAsync<PluginException>(() => Manager.AddRepositoryAsync(Repository, default));
        Assert.Empty(Directory.GetFileSystemEntries(directory));
        _client.VerifyNoOtherCalls();
    }

    [Fact]
    public async Task AddRepositoryAsync_DoesNotOverwriteCorruptedConfiguration()
    {
        // Given
        var file = await FileService.GetFileAsync(FileService.GetTempDirectory("config"), "plugin-repositories.json", "{");

        // When / Then
        await Assert.ThrowsAsync<PluginException>(() => Manager.AddRepositoryAsync(Repository, default));
        Assert.Equal("{", await File.ReadAllTextAsync(file));
    }

    [Theory]
    [InlineData("http://catalog.example/index.json")]
    [InlineData("https://127.0.0.1/index.json")]
    [InlineData("https://[::1]/")]
    [InlineData("https://service.local/")]
    [InlineData("https://user@catalog.example/")]
    [InlineData("https://catalog.example/?key=example")]
    public async Task AddRepositoryAsync_RejectsInvalidSourcesBeforeFetching(string url)
    {
        // Given / When / Then
        await Assert.ThrowsAsync<PluginException>(() => Manager.AddRepositoryAsync(url, default));
        _client.VerifyNoOtherCalls();
    }

    private static CancellationTokenSource OperationTimeout()
        => new(TimeSpan.FromMilliseconds(CoverageInstrumentation.TimeLimitMilliseconds(typeof(PluginManager), 5000)));

    private (Task Started, TaskCompletionSource Resume) PauseRequest(string phase)
    {
        var started = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var resume = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        if (phase == "package")
        {
            _client.Setup(c => c.CopyPackageAsync(Package, It.IsAny<Stream>(), It.IsAny<CancellationToken>()))
                .Returns(async (string _, Stream destination, CancellationToken ct) =>
                {
                    started.SetResult();
                    await resume.Task.WaitAsync(ct);
                    using var package = new PluginPackageBuilder().Build();
                    await package.CopyToAsync(destination, ct);
                });
        }
        else
        {
            var repository = phase == "add" ? OtherRepository : Repository;
            _client.Setup(c => c.GetReleasesAsync(repository, It.IsAny<CancellationToken>()))
                .Returns(async (string _, CancellationToken ct) =>
                {
                    started.SetResult();
                    await resume.Task.WaitAsync(ct);
                    return (IReadOnlyList<PluginRelease>)[Release];
                });
        }

        return (started.Task, resume);
    }

    private async Task SeedInstalledAsync(string version)
    {
        var directory = FileService.GetTempDirectory(Path.Join(Root, "demo"));
        using var package = new PluginPackageBuilder().WithVersion(version).Build();
        await PluginPackage.ExtractAsync(package, directory, default);
    }

    private void Serve(MemoryStream package)
        => _client.Setup(c => c.CopyPackageAsync(Package, It.IsAny<Stream>(), It.IsAny<CancellationToken>()))
            .Returns((string _, Stream destination, CancellationToken ct) => package.CopyToAsync(destination, ct));
}
