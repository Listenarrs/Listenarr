using Listenarr.Application.Common.Exceptions;
using Listenarr.Tests.Common;

namespace Listenarr.Tests.Features.Application.Audiobooks.Moving;

[Trait("Name", "AudiobookDestinationRewriteServiceTests")]
[Trait("Category", "Application")]
public sealed class AudiobookDestinationRewriteServiceTests : BaseTests
{
    [Theory]
    [InlineData("registered-audio")]
    [InlineData("legacy-audio")]
    [InlineData("local-cover")]
    public async Task PrepareImportDestinationAsync_PopulatedBookOutsideRoot_RejectsRewrite(string reference)
    {
        var root = Path.Join(Path.GetTempPath(), "selected-library");
        var existing = Path.Join(Path.GetTempPath(), "other-library", "Book");
        var book = new Audiobook { Id = 85, Title = "Book", BasePath = existing };
        if (reference == "legacy-audio")
            book.FilePath = Path.Join(existing, "Book.m4b");
        else if (reference == "local-cover")
            book.ImageUrl = Path.Join(existing, "cover.jpg");
        else
            book.Files = [new AudiobookFile { Path = Path.Join(existing, "Book.m4b") }];

        var repository = new Mock<IAudiobookRepository>(MockBehavior.Strict);
        repository.Setup(repo => repo.GetByIdSnapshotAsync(85, It.IsAny<CancellationToken>())).ReturnsAsync(book);
        var roots = new Mock<IRootFolderService>(MockBehavior.Strict);
        roots.Setup(service => service.GetAllAsync()).ReturnsAsync([new RootFolder { Path = root }]);
        var fileSystem = new Mock<IFileSystem>(MockBehavior.Strict);
        var normalized = root;
        var reason = string.Empty;
        fileSystem.Setup(service => service.TryValidateMutationTarget(root,
            It.IsAny<IEnumerable<string?>>(), out normalized, out reason)).Returns(true);
        var resolver = new Mock<IFileSystemSemanticsResolver>(MockBehavior.Strict);
        resolver.Setup(service => service.ResolveAsync(root, FileSystemCaseSensitivityMode.Auto, It.IsAny<CancellationToken>()))
            .Returns(new ValueTask<FileSystemSemanticsResolution>(new FileSystemSemanticsResolution(
                FileSystemPathSemantics.CurrentHostDefault, PathIdentityState.Valid, root)));
        using var filesystemGate = new FilesystemMutationCoordinator();
        using var audiobookGate = new AudiobookOperationCoordinator();
        var service = new AudiobookDestinationRewriteService(repository.Object,
            Mock.Of<IConfigurationService>(MockBehavior.Strict), roots.Object, fileSystem.Object, resolver.Object,
            Mock.Of<ILogger<AudiobookDestinationRewriteService>>(), Mock.Of<IRootFolderRelocationService>(MockBehavior.Strict),
            filesystemGate, audiobookGate, Mock.Of<IMoveQueueService>(), Mock.Of<IFileNamingService>(MockBehavior.Strict));

        var exception = await Assert.ThrowsAsync<ApplicationConflictException>(() =>
            service.PrepareImportDestinationAsync(85, root));

        Assert.Equal("import_destination_has_files", exception.Code);
        Assert.Equal(existing, book.BasePath);
        if (reference == "local-cover")
            Assert.Equal(Path.Join(existing, "cover.jpg"), book.ImageUrl);
        repository.Verify(repo => repo.GetByIdSnapshotAsync(85, It.IsAny<CancellationToken>()), Times.Once);
        repository.VerifyNoOtherCalls();
    }

    [Theory]
    [InlineData("move_already_active")]
    [InlineData("move_recovery_required")]
    [InlineData("move_repair_required")]
    [InlineData("move_recovery_ambiguous")]
    [InlineData("root_folder_relocation_active")]
    [InlineData("registration_recovery_pending")]
    [InlineData("rename_recovery_pending")]
    [InlineData("delete_recovery_pending")]
    public async Task RewriteDestinationAsync_BlockedMove_DoesNotRewritePathReferences(string code)
    {
        var repository = new Mock<IAudiobookRepository>(MockBehavior.Strict);
        var moveQueue = new Mock<IMoveQueueService>(MockBehavior.Strict);
        moveQueue.Setup(queue => queue.EnsureFilesystemMutationAllowedAsync(
                85, It.IsAny<CancellationToken>(), false))
            .ThrowsAsync(new ApplicationConflictException(code, "Unresolved move"));
        using var coordinator = new AudiobookOperationCoordinator();
        var service = new AudiobookDestinationRewriteService(
            repository.Object,
            Mock.Of<IConfigurationService>(MockBehavior.Strict),
            Mock.Of<IRootFolderService>(MockBehavior.Strict),
            Mock.Of<IFileSystem>(MockBehavior.Strict),
            Mock.Of<IFileSystemSemanticsResolver>(MockBehavior.Strict),
            Mock.Of<ILogger<AudiobookDestinationRewriteService>>(),
            Mock.Of<IRootFolderRelocationService>(MockBehavior.Strict),
            new FilesystemMutationCoordinator(),
            coordinator,
            moveQueue.Object, Mock.Of<IFileNamingService>());

        var exception = await Assert.ThrowsAsync<ApplicationConflictException>(() =>
            service.RewriteDestinationAsync(85, "New Book", expectedSourcePath: null));

        Assert.Equal(code, exception.Code);
        repository.VerifyNoOtherCalls();
        moveQueue.Verify(queue => queue.EnsureFilesystemMutationAllowedAsync(
            85, It.IsAny<CancellationToken>(), false), Times.Once);
    }

    [Fact]
    public async Task RewriteDestinationAsync_ChecksMoveStateAfterConcurrentEnqueueReleasesGate()
    {
        using var filesystem = new FilesystemMutationCoordinator();
        using var audiobook = new AudiobookOperationCoordinator();
        var repository = new Mock<IAudiobookRepository>(MockBehavior.Strict);
        var moveQueue = new Mock<IMoveQueueService>(MockBehavior.Strict);
        var published = false;
        moveQueue.Setup(queue => queue.EnsureFilesystemMutationAllowedAsync(
                85, It.IsAny<CancellationToken>(), false))
            .Returns(() => published
                ? Task.FromException(new ApplicationConflictException("move_already_active", "Unresolved move"))
                : Task.CompletedTask);
        var service = new AudiobookDestinationRewriteService(repository.Object,
            Mock.Of<IConfigurationService>(MockBehavior.Strict),
            Mock.Of<IRootFolderService>(MockBehavior.Strict), Mock.Of<IFileSystem>(MockBehavior.Strict),
            Mock.Of<IFileSystemSemanticsResolver>(MockBehavior.Strict),
            Mock.Of<ILogger<AudiobookDestinationRewriteService>>(),
            Mock.Of<IRootFolderRelocationService>(MockBehavior.Strict), filesystem, audiobook, moveQueue.Object, Mock.Of<IFileNamingService>());
        var entered = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var release = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(10));
        var enqueue = filesystem.ExecuteExclusiveAsync(token => audiobook.ExecuteExclusiveAsync(85, async inner =>
        {
            entered.SetResult();
            await release.Task.WaitAsync(inner);
            published = true;
        }, token), timeout.Token);
        await entered.Task.WaitAsync(timeout.Token);
        var rewrite = service.RewriteDestinationAsync(85, "New Book", null, timeout.Token);
        try
        {
            Assert.False(rewrite.IsCompleted);
            moveQueue.VerifyNoOtherCalls();
        }
        finally
        {
            release.TrySetResult();
        }
        await enqueue;
        var exception = await Assert.ThrowsAsync<ApplicationConflictException>(() => rewrite);
        Assert.Equal("move_already_active", exception.Code);
        repository.VerifyNoOtherCalls();
        moveQueue.Verify(queue => queue.EnsureFilesystemMutationAllowedAsync(
            85, It.IsAny<CancellationToken>(), false), Times.Once);
    }

    [WindowsFact]
    public async Task RewriteDestinationAsync_PersistedUnixRoot_DoesNotAuthorizeCurrentWindowsDrive()
    {
        var currentDriveRoot = Path.GetPathRoot(Environment.CurrentDirectory)!;
        var destinationPath = Path.Join(
            currentDriveRoot,
            "listenarr-foreign-configured-root",
            Guid.NewGuid().ToString("N"));
        var repository = new Mock<IAudiobookRepository>(MockBehavior.Strict);
        var settings = new Mock<IConfigurationService>(MockBehavior.Strict);
        var rootFolders = new Mock<IRootFolderService>(MockBehavior.Strict);
        var fileSystem = new Mock<IFileSystem>(MockBehavior.Strict);
        var semanticsResolver = new Mock<IFileSystemSemanticsResolver>(MockBehavior.Strict);
        var relocationService = new Mock<IRootFolderRelocationService>(MockBehavior.Strict);

        settings.Setup(service => service.GetApplicationSettingsAsync())
            .ReturnsAsync(new ApplicationSettings { OutputPath = "/" });
        rootFolders.Setup(service => service.GetAllAsync())
            .ReturnsAsync([]);
        semanticsResolver.Setup(service => service.ResolveAsync(
                currentDriveRoot,
                FileSystemCaseSensitivityMode.Auto,
                It.IsAny<CancellationToken>()))
            .Returns(new ValueTask<FileSystemSemanticsResolution>(
                new FileSystemSemanticsResolution(
                    FileSystemPathSemantics.CurrentHostDefault,
                    PathIdentityState.Unavailable,
                    currentDriveRoot,
                    "test")));

        using var operationCoordinator = new AudiobookOperationCoordinator();
        var service = new AudiobookDestinationRewriteService(
            repository.Object,
            settings.Object,
            rootFolders.Object,
            fileSystem.Object,
            semanticsResolver.Object,
            Mock.Of<ILogger<AudiobookDestinationRewriteService>>(),
            relocationService.Object,
            new FilesystemMutationCoordinator(),
            operationCoordinator,
            Mock.Of<IMoveQueueService>(), Mock.Of<IFileNamingService>());

        var exception = await Assert.ThrowsAsync<ApplicationValidationException>(() =>
            service.RewriteDestinationAsync(85, destinationPath, expectedSourcePath: null));

        Assert.Equal("destination_path_outside_roots", exception.Code);
        semanticsResolver.Verify(service => service.ResolveAsync(
            It.IsAny<string>(),
            It.IsAny<FileSystemCaseSensitivityMode>(),
            It.IsAny<CancellationToken>()), Times.Never);
        fileSystem.Verify(service => service.TryValidateMutationTarget(
            It.IsAny<string>(),
            It.IsAny<IEnumerable<string?>>(),
            out It.Ref<string>.IsAny,
            out It.Ref<string>.IsAny), Times.Never);
    }

    [WindowsFact]
    public async Task RewriteDestinationAsync_ForeignExpectedSourceAlias_DoesNotMatchNativeCurrentSource()
    {
        var rootPath = FileService.GetWindowsRootRelativeTempDirectory(
            "destination-rewrite-foreign-expected");
        var sourcePath = Path.Join(rootPath, "Author", "Old Title");
        var destinationPath = Path.Join(rootPath, "Author", "New Title");
        var foreignExpectedSource = TempFileService
            .GetWindowsRootRelativeForeignAlias(sourcePath);

        var repository = new Mock<IAudiobookRepository>(MockBehavior.Strict);
        var settings = new Mock<IConfigurationService>(MockBehavior.Strict);
        var rootFolders = new Mock<IRootFolderService>(MockBehavior.Strict);
        var fileSystem = new Mock<IFileSystem>(MockBehavior.Strict);
        var semanticsResolver = new Mock<IFileSystemSemanticsResolver>(MockBehavior.Strict);
        var relocationService = new Mock<IRootFolderRelocationService>(MockBehavior.Strict);
        var semantics = FileSystemPathSemantics.CurrentHostDefault;

        settings.Setup(service => service.GetApplicationSettingsAsync())
            .ReturnsAsync(new ApplicationSettings { OutputPath = rootPath });
        rootFolders.Setup(service => service.GetAllAsync())
            .ReturnsAsync([]);
        semanticsResolver.Setup(service => service.ResolveAsync(
                rootPath,
                FileSystemCaseSensitivityMode.Auto,
                It.IsAny<CancellationToken>()))
            .Returns(new ValueTask<FileSystemSemanticsResolution>(
                new FileSystemSemanticsResolution(semantics, PathIdentityState.Valid, rootPath)));
        string normalizedTarget = destinationPath;
        string validationReason = string.Empty;
        fileSystem.Setup(service => service.TryValidateMutationTarget(
                destinationPath,
                It.IsAny<IEnumerable<string?>>(),
                out normalizedTarget,
                out validationReason))
            .Returns(true);
        repository.Setup(repo => repo.GetByIdAsync(87))
            .ReturnsAsync(new Audiobook
            {
                Id = 87,
                Title = "Old Title",
                BasePath = sourcePath
            });
        relocationService.Setup(service => service.IsBoundaryProtectedAsync(
                It.IsAny<string>(),
                It.IsAny<FileSystemPathSemantics>(),
                It.IsAny<CancellationToken>()))
            .ReturnsAsync(false);
        repository.Setup(repo => repo.RewritePathReferencesAsync(
                87,
                sourcePath,
                destinationPath,
                semantics,
                semantics,
                It.IsAny<CancellationToken>()))
            .ReturnsAsync(true);

        using var operationCoordinator = new AudiobookOperationCoordinator();
        var service = new AudiobookDestinationRewriteService(
            repository.Object,
            settings.Object,
            rootFolders.Object,
            fileSystem.Object,
            semanticsResolver.Object,
            Mock.Of<ILogger<AudiobookDestinationRewriteService>>(),
            relocationService.Object,
            new FilesystemMutationCoordinator(),
            operationCoordinator,
            Mock.Of<IMoveQueueService>(), Mock.Of<IFileNamingService>());

        var exception = await Assert.ThrowsAsync<ApplicationConflictException>(() =>
            service.RewriteDestinationAsync(
                87,
                destinationPath,
                expectedSourcePath: foreignExpectedSource));

        Assert.Equal("source_path_changed", exception.Code);
        repository.Verify(repo => repo.RewritePathReferencesAsync(
            It.IsAny<int>(),
            It.IsAny<string?>(),
            It.IsAny<string>(),
            It.IsAny<FileSystemPathSemantics>(),
            It.IsAny<FileSystemPathSemantics>(),
            It.IsAny<CancellationToken>(),
            It.IsAny<FileSystemCaseSensitivityMode>()), Times.Never);
    }

    [Fact]
    public async Task RewriteDestinationAsync_SourceOutsideConfiguredRoots_DoesNotUseTargetSemanticsForStaleToken()
    {
        var rootPath = Path.Join(
            Path.GetTempPath(),
            $"listenarr-rewrite-insensitive-target-{Guid.NewGuid():N}");
        var destinationPath = Path.Join(rootPath, "Author", "New Title");
        var sourcePath = OperatingSystem.IsWindows()
            ? @"Z:\Legacy\Author\Book"
            : "/legacy/Author/Book";
        var staleExpectedSource = OperatingSystem.IsWindows()
            ? @"Z:\Legacy\Author\book"
            : "/legacy/Author/book";
        var targetSemantics = new FileSystemPathSemantics(
            FileSystemPathSemantics.CurrentHostDefault.Syntax,
            FileSystemCaseSensitivity.Insensitive);
        var repository = new Mock<IAudiobookRepository>(MockBehavior.Strict);
        var settings = new Mock<IConfigurationService>(MockBehavior.Strict);
        var rootFolders = new Mock<IRootFolderService>(MockBehavior.Strict);
        var fileSystem = new Mock<IFileSystem>(MockBehavior.Strict);
        var semanticsResolver = new Mock<IFileSystemSemanticsResolver>(MockBehavior.Strict);
        var relocationService = new Mock<IRootFolderRelocationService>(MockBehavior.Strict);

        settings.Setup(service => service.GetApplicationSettingsAsync())
            .ReturnsAsync(new ApplicationSettings { OutputPath = rootPath });
        rootFolders.Setup(service => service.GetAllAsync())
            .ReturnsAsync([]);
        semanticsResolver.Setup(service => service.ResolveAsync(
                rootPath,
                FileSystemCaseSensitivityMode.Auto,
                It.IsAny<CancellationToken>()))
            .Returns(new ValueTask<FileSystemSemanticsResolution>(
                new FileSystemSemanticsResolution(
                    targetSemantics,
                    PathIdentityState.Valid,
                    rootPath)));
        string normalizedTarget = destinationPath;
        string validationReason = string.Empty;
        fileSystem.Setup(service => service.TryValidateMutationTarget(
                destinationPath,
                It.IsAny<IEnumerable<string?>>(),
                out normalizedTarget,
                out validationReason))
            .Returns(true);
        repository.Setup(repo => repo.GetByIdAsync(88))
            .ReturnsAsync(new Audiobook
            {
                Id = 88,
                Title = "Book",
                BasePath = sourcePath
            });
        relocationService.Setup(service => service.IsBoundaryProtectedAsync(
                It.IsAny<string>(),
                It.IsAny<FileSystemPathSemantics>(),
                It.IsAny<CancellationToken>()))
            .ReturnsAsync(false);
        repository.Setup(repo => repo.RewritePathReferencesAsync(
                It.IsAny<int>(),
                It.IsAny<string?>(),
                It.IsAny<string>(),
                It.IsAny<FileSystemPathSemantics>(),
                It.IsAny<FileSystemPathSemantics>(),
                It.IsAny<CancellationToken>(),
                It.IsAny<FileSystemCaseSensitivityMode>()))
            .ReturnsAsync(true);

        using var operationCoordinator = new AudiobookOperationCoordinator();
        var service = new AudiobookDestinationRewriteService(
            repository.Object,
            settings.Object,
            rootFolders.Object,
            fileSystem.Object,
            semanticsResolver.Object,
            Mock.Of<ILogger<AudiobookDestinationRewriteService>>(),
            relocationService.Object,
            new FilesystemMutationCoordinator(),
            operationCoordinator,
            Mock.Of<IMoveQueueService>(), Mock.Of<IFileNamingService>());

        var exception = await Assert.ThrowsAsync<ApplicationConflictException>(() =>
            service.RewriteDestinationAsync(
                88,
                destinationPath,
                expectedSourcePath: staleExpectedSource));

        Assert.Equal("source_path_changed", exception.Code);
        repository.Verify(repo => repo.RewritePathReferencesAsync(
            It.IsAny<int>(),
            It.IsAny<string?>(),
            It.IsAny<string>(),
            It.IsAny<FileSystemPathSemantics>(),
            It.IsAny<FileSystemPathSemantics>(),
            It.IsAny<CancellationToken>(),
            It.IsAny<FileSystemCaseSensitivityMode>()), Times.Never);
    }

    [Fact]
    public async Task RewriteDestinationAsync_RepairsLegacyInvalidBasePathWhenExpectedSourceMatchesExactly()
    {
        var rootPath = Path.Join(Path.GetTempPath(), $"listenarr-root-{Guid.NewGuid():N}");
        var destinationPath = Path.Join(rootPath, "Author", "Valid Title");
        const string legacyInvalidSourcePath = "\0invalid";
        var normalizedLegacySourcePath = FileUtils.NormalizeStoredPath(legacyInvalidSourcePath);
        var conservativeSourceSemantics = new FileSystemPathSemantics(
            FileSystemPathSemantics.CurrentHostDefault.Syntax,
            FileSystemCaseSensitivity.Sensitive);
        var repository = new Mock<IAudiobookRepository>(MockBehavior.Strict);
        var settings = new Mock<IConfigurationService>(MockBehavior.Strict);
        var rootFolders = new Mock<IRootFolderService>(MockBehavior.Strict);
        var fileSystem = new Mock<IFileSystem>(MockBehavior.Strict);
        var semanticsResolver = new Mock<IFileSystemSemanticsResolver>(MockBehavior.Strict);
        var relocationService = new Mock<IRootFolderRelocationService>(MockBehavior.Strict);
        var rootSemantics = FileSystemPathSemantics.CurrentHostDefault;

        settings.Setup(service => service.GetApplicationSettingsAsync())
            .ReturnsAsync(new ApplicationSettings { OutputPath = rootPath });
        rootFolders.Setup(service => service.GetAllAsync())
            .ReturnsAsync([
                new RootFolder
                {
                    Id = 1,
                    Name = "Library",
                    Path = rootPath,
                    IsDefault = true,
                    CaseSensitivityMode = FileSystemCaseSensitivityMode.Auto
                }
            ]);
        semanticsResolver.Setup(service => service.ResolveAsync(
                rootPath,
                FileSystemCaseSensitivityMode.Auto,
                It.IsAny<CancellationToken>()))
            .Returns(new ValueTask<FileSystemSemanticsResolution>(
                new FileSystemSemanticsResolution(rootSemantics, PathIdentityState.Valid, rootPath)));
        string normalizedTarget = destinationPath;
        string validationReason = string.Empty;
        fileSystem.Setup(service => service.TryValidateMutationTarget(
                destinationPath,
                It.IsAny<IEnumerable<string?>>(),
                out normalizedTarget,
                out validationReason))
            .Returns(true);
        repository.Setup(repo => repo.GetByIdAsync(85))
            .ReturnsAsync(new Audiobook
            {
                Id = 85,
                Title = "Legacy Title",
                BasePath = legacyInvalidSourcePath
            });
        relocationService.Setup(service => service.IsBoundaryProtectedAsync(
                It.IsAny<string>(),
                It.IsAny<FileSystemPathSemantics>(),
                It.IsAny<CancellationToken>()))
            .ReturnsAsync(false);
        repository.Setup(repo => repo.RewritePathReferencesAsync(
                85,
                normalizedLegacySourcePath,
                destinationPath,
                conservativeSourceSemantics,
                rootSemantics,
                It.IsAny<CancellationToken>()))
            .ReturnsAsync(true);

        using var operationCoordinator = new AudiobookOperationCoordinator();
        var service = new AudiobookDestinationRewriteService(
            repository.Object,
            settings.Object,
            rootFolders.Object,
            fileSystem.Object,
            semanticsResolver.Object,
            Mock.Of<ILogger<AudiobookDestinationRewriteService>>(),
            relocationService.Object,
            new FilesystemMutationCoordinator(),
            operationCoordinator,
            Mock.Of<IMoveQueueService>(), Mock.Of<IFileNamingService>());

        var result = await service.RewriteDestinationAsync(
            85,
            destinationPath,
            expectedSourcePath: legacyInvalidSourcePath);

        Assert.Equal(destinationPath, result.DestinationPath);
        Assert.Equal(normalizedLegacySourcePath, result.SourcePath);
        fileSystem.Verify(service => service.DirectoryExists(It.IsAny<string>()), Times.Never);
        semanticsResolver.Verify(service => service.ResolveAsync(
            rootPath,
            FileSystemCaseSensitivityMode.Auto,
            It.IsAny<CancellationToken>()), Times.AtLeastOnce);
    }

    [Fact]
    public async Task RewriteDestinationAsync_NestedRootUsesMostSpecificSemantics()
    {
        var outerRoot = Path.Join(Path.GetTempPath(), $"listenarr-outer-{Guid.NewGuid():N}");
        var innerRoot = Path.Join(outerRoot, "Sensitive Library");
        var sourcePath = Path.Join(innerRoot, "Author", "Old Title");
        var destinationPath = Path.Join(innerRoot, "Author", "New Title");
        var syntax = FileSystemPathSemantics.CurrentHostDefault.Syntax;
        var outerSemantics = new FileSystemPathSemantics(
            syntax,
            FileSystemCaseSensitivity.Insensitive);
        var innerSemantics = new FileSystemPathSemantics(
            syntax,
            FileSystemCaseSensitivity.Sensitive);
        var repository = new Mock<IAudiobookRepository>(MockBehavior.Strict);
        var settings = new Mock<IConfigurationService>(MockBehavior.Strict);
        var rootFolders = new Mock<IRootFolderService>(MockBehavior.Strict);
        var fileSystem = new Mock<IFileSystem>(MockBehavior.Strict);
        var semanticsResolver = new Mock<IFileSystemSemanticsResolver>(MockBehavior.Strict);
        var relocationService = new Mock<IRootFolderRelocationService>(MockBehavior.Strict);

        settings.Setup(service => service.GetApplicationSettingsAsync())
            .ReturnsAsync(new ApplicationSettings { OutputPath = outerRoot });
        rootFolders.Setup(service => service.GetAllAsync())
            .ReturnsAsync([
                new RootFolder
                {
                    Id = 1,
                    Name = "A Outer",
                    Path = outerRoot,
                    CaseSensitivityMode = FileSystemCaseSensitivityMode.Insensitive
                },
                new RootFolder
                {
                    Id = 2,
                    Name = "Z Inner",
                    Path = innerRoot,
                    CaseSensitivityMode = FileSystemCaseSensitivityMode.Sensitive
                }
            ]);
        semanticsResolver.Setup(service => service.ResolveAsync(
                outerRoot,
                FileSystemCaseSensitivityMode.Auto,
                It.IsAny<CancellationToken>()))
            .Returns(new ValueTask<FileSystemSemanticsResolution>(
                new FileSystemSemanticsResolution(outerSemantics, PathIdentityState.Valid, outerRoot)));
        semanticsResolver.Setup(service => service.ResolveAsync(
                outerRoot,
                FileSystemCaseSensitivityMode.Insensitive,
                It.IsAny<CancellationToken>()))
            .Returns(new ValueTask<FileSystemSemanticsResolution>(
                new FileSystemSemanticsResolution(outerSemantics, PathIdentityState.Valid, outerRoot)));
        semanticsResolver.Setup(service => service.ResolveAsync(
                innerRoot,
                FileSystemCaseSensitivityMode.Sensitive,
                It.IsAny<CancellationToken>()))
            .Returns(new ValueTask<FileSystemSemanticsResolution>(
                new FileSystemSemanticsResolution(innerSemantics, PathIdentityState.Valid, innerRoot)));
        string normalizedTarget = destinationPath;
        string validationReason = string.Empty;
        fileSystem.Setup(service => service.TryValidateMutationTarget(
                destinationPath,
                It.IsAny<IEnumerable<string?>>(),
                out normalizedTarget,
                out validationReason))
            .Returns(true);
        repository.Setup(repo => repo.GetByIdAsync(86))
            .ReturnsAsync(new Audiobook
            {
                Id = 86,
                Title = "Old Title",
                BasePath = sourcePath
            });
        relocationService.Setup(service => service.IsBoundaryProtectedAsync(
                It.IsAny<string>(),
                It.IsAny<FileSystemPathSemantics>(),
                It.IsAny<CancellationToken>()))
            .ReturnsAsync(false);
        repository.Setup(repo => repo.RewritePathReferencesAsync(
                86,
                sourcePath,
                destinationPath,
                innerSemantics,
                innerSemantics,
                It.IsAny<CancellationToken>(),
                FileSystemCaseSensitivityMode.Sensitive))
            .ReturnsAsync(true);

        using var operationCoordinator = new AudiobookOperationCoordinator();
        var service = new AudiobookDestinationRewriteService(
            repository.Object,
            settings.Object,
            rootFolders.Object,
            fileSystem.Object,
            semanticsResolver.Object,
            Mock.Of<ILogger<AudiobookDestinationRewriteService>>(),
            relocationService.Object,
            new FilesystemMutationCoordinator(),
            operationCoordinator,
            Mock.Of<IMoveQueueService>(), Mock.Of<IFileNamingService>());

        var result = await service.RewriteDestinationAsync(86, destinationPath, sourcePath);

        Assert.Equal(destinationPath, result.DestinationPath);
        repository.VerifyAll();
    }

    [LinuxFact]
    public async Task RewriteDestinationAsync_AmbiguousMoreSpecificConfiguredRoot_DoesNotUseBroaderRootSemantics()
    {
        var outerRoot = FileService.GetTempDirectory("destination-rewrite-ambiguous-outer");
        var innerRoot = Path.Join(outerRoot, "Library");
        var ambiguousInnerRoot = "/" + innerRoot;
        Assert.False(FileSystemPathIdentity.TryDetectAbsoluteSyntax(
            ambiguousInnerRoot,
            out _));
        var sourcePath = Path.Join(outerRoot, "Author", "Old Title");
        var destinationPath = Path.Join(innerRoot, "Author", "New Title");
        var outerSemantics = new FileSystemPathSemantics(
            FileSystemPathSyntax.Unix,
            FileSystemCaseSensitivity.Sensitive);
        var repository = new Mock<IAudiobookRepository>(MockBehavior.Strict);
        var settings = new Mock<IConfigurationService>(MockBehavior.Strict);
        var rootFolders = new Mock<IRootFolderService>(MockBehavior.Strict);
        var fileSystem = new Mock<IFileSystem>(MockBehavior.Strict);
        var semanticsResolver = new Mock<IFileSystemSemanticsResolver>(MockBehavior.Strict);
        var relocationService = new Mock<IRootFolderRelocationService>(MockBehavior.Strict);

        settings.Setup(service => service.GetApplicationSettingsAsync())
            .ReturnsAsync(new ApplicationSettings { OutputPath = outerRoot });
        rootFolders.Setup(service => service.GetAllAsync())
            .ReturnsAsync([
                new RootFolder
                {
                    Id = 1,
                    Name = "Outer",
                    Path = outerRoot,
                    CaseSensitivityMode = FileSystemCaseSensitivityMode.Sensitive
                },
                new RootFolder
                {
                    Id = 2,
                    Name = "Legacy Ambiguous Inner",
                    Path = ambiguousInnerRoot,
                    CaseSensitivityMode = FileSystemCaseSensitivityMode.Insensitive
                }
            ]);
        semanticsResolver.Setup(service => service.ResolveAsync(
                outerRoot,
                FileSystemCaseSensitivityMode.Sensitive,
                It.IsAny<CancellationToken>()))
            .Returns(new ValueTask<FileSystemSemanticsResolution>(
                new FileSystemSemanticsResolution(
                    outerSemantics,
                    PathIdentityState.Valid,
                    outerRoot)));
        string normalizedTarget = destinationPath;
        string validationReason = string.Empty;
        fileSystem.Setup(service => service.TryValidateMutationTarget(
                destinationPath,
                It.IsAny<IEnumerable<string?>>(),
                out normalizedTarget,
                out validationReason))
            .Returns(true);
        repository.Setup(repo => repo.GetByIdAsync(89))
            .ReturnsAsync(new Audiobook
            {
                Id = 89,
                Title = "Old Title",
                BasePath = sourcePath
            });
        relocationService.Setup(service => service.IsBoundaryProtectedAsync(
                It.IsAny<string>(),
                It.IsAny<FileSystemPathSemantics>(),
                It.IsAny<CancellationToken>()))
            .ReturnsAsync(false);
        repository.Setup(repo => repo.RewritePathReferencesAsync(
                It.IsAny<int>(),
                It.IsAny<string?>(),
                It.IsAny<string>(),
                It.IsAny<FileSystemPathSemantics>(),
                It.IsAny<FileSystemPathSemantics>(),
                It.IsAny<CancellationToken>(),
                It.IsAny<FileSystemCaseSensitivityMode>()))
            .ReturnsAsync(true);

        using var operationCoordinator = new AudiobookOperationCoordinator();
        var service = new AudiobookDestinationRewriteService(
            repository.Object,
            settings.Object,
            rootFolders.Object,
            fileSystem.Object,
            semanticsResolver.Object,
            Mock.Of<ILogger<AudiobookDestinationRewriteService>>(),
            relocationService.Object,
            new FilesystemMutationCoordinator(),
            operationCoordinator,
            Mock.Of<IMoveQueueService>(), Mock.Of<IFileNamingService>());

        var exception = await Assert.ThrowsAsync<ApplicationValidationException>(() =>
            service.RewriteDestinationAsync(
                89,
                destinationPath,
                expectedSourcePath: sourcePath));

        Assert.Equal("destination_filesystem_identity_unavailable", exception.Code);
        repository.Verify(repo => repo.RewritePathReferencesAsync(
            It.IsAny<int>(),
            It.IsAny<string?>(),
            It.IsAny<string>(),
            It.IsAny<FileSystemPathSemantics>(),
            It.IsAny<FileSystemPathSemantics>(),
            It.IsAny<CancellationToken>(),
            It.IsAny<FileSystemCaseSensitivityMode>()), Times.Never);
    }

    [Fact]
    public async Task RewriteDestinationAsync_ConfiguredRootsExist_DoesNotRequireLegacySettingsRead()
    {
        var rootPath = Path.Join(Path.GetTempPath(), $"listenarr-root-settings-independent-{Guid.NewGuid():N}");
        var sourcePath = Path.Join(rootPath, "Author", "Old Title");
        var destinationPath = Path.Join(rootPath, "Author", "New Title");
        var repository = new Mock<IAudiobookRepository>(MockBehavior.Strict);
        var settings = new Mock<IConfigurationService>(MockBehavior.Strict);
        var rootFolders = new Mock<IRootFolderService>(MockBehavior.Strict);
        var fileSystem = new Mock<IFileSystem>(MockBehavior.Strict);
        var semanticsResolver = new Mock<IFileSystemSemanticsResolver>(MockBehavior.Strict);
        var relocationService = new Mock<IRootFolderRelocationService>(MockBehavior.Strict);
        var rootSemantics = FileSystemPathSemantics.CurrentHostDefault;

        settings.Setup(service => service.GetApplicationSettingsAsync())
            .ThrowsAsync(new InvalidOperationException("Injected legacy settings outage."));
        rootFolders.Setup(service => service.GetAllAsync())
            .ReturnsAsync([
                new RootFolder
                {
                    Id = 1,
                    Name = "Library",
                    Path = rootPath,
                    IsDefault = true,
                    CaseSensitivityMode = FileSystemCaseSensitivityMode.Auto
                }
            ]);
        semanticsResolver.Setup(service => service.ResolveAsync(
                rootPath,
                FileSystemCaseSensitivityMode.Auto,
                It.IsAny<CancellationToken>()))
            .Returns(new ValueTask<FileSystemSemanticsResolution>(
                new FileSystemSemanticsResolution(rootSemantics, PathIdentityState.Valid, rootPath)));
        string normalizedTarget = destinationPath;
        string validationReason = string.Empty;
        fileSystem.Setup(service => service.TryValidateMutationTarget(
                destinationPath,
                It.IsAny<IEnumerable<string?>>(),
                out normalizedTarget,
                out validationReason))
            .Returns(true);
        repository.Setup(repo => repo.GetByIdAsync(86))
            .ReturnsAsync(new Audiobook
            {
                Id = 86,
                Title = "Old Title",
                BasePath = sourcePath
            });
        relocationService.Setup(service => service.IsBoundaryProtectedAsync(
                It.IsAny<string>(),
                It.IsAny<FileSystemPathSemantics>(),
                It.IsAny<CancellationToken>()))
            .ReturnsAsync(false);
        repository.Setup(repo => repo.RewritePathReferencesAsync(
                86,
                sourcePath,
                destinationPath,
                rootSemantics,
                rootSemantics,
                It.IsAny<CancellationToken>()))
            .ReturnsAsync(true);

        using var operationCoordinator = new AudiobookOperationCoordinator();
        var service = new AudiobookDestinationRewriteService(
            repository.Object,
            settings.Object,
            rootFolders.Object,
            fileSystem.Object,
            semanticsResolver.Object,
            Mock.Of<ILogger<AudiobookDestinationRewriteService>>(),
            relocationService.Object,
            new FilesystemMutationCoordinator(),
            operationCoordinator,
            Mock.Of<IMoveQueueService>(), Mock.Of<IFileNamingService>());

        var result = await service.RewriteDestinationAsync(
            86,
            destinationPath,
            expectedSourcePath: null);

        Assert.Equal(86, result.AudiobookId);
        Assert.Equal(destinationPath, result.DestinationPath);
        settings.Verify(service => service.GetApplicationSettingsAsync(), Times.Never);
    }

    [Fact]
    public async Task RewriteDestinationAsync_UpdatesMetadataWithoutSourceFilesystemAccess()
    {
        var rootPath = Path.Join(Path.GetTempPath(), $"listenarr-root-{Guid.NewGuid():N}");
        var sourcePath = Path.Join(rootPath, "Author", "Old Title");
        var destinationPath = Path.Join(rootPath, "Author", "Missing Title");
        var repository = new Mock<IAudiobookRepository>(MockBehavior.Strict);
        var settings = new Mock<IConfigurationService>(MockBehavior.Strict);
        var rootFolders = new Mock<IRootFolderService>(MockBehavior.Strict);
        var fileSystem = new Mock<IFileSystem>(MockBehavior.Strict);
        var semanticsResolver = new Mock<IFileSystemSemanticsResolver>(MockBehavior.Strict);
        var relocationService = new Mock<IRootFolderRelocationService>(MockBehavior.Strict);
        var rootSemantics = FileSystemPathSemantics.CurrentHostDefault;

        settings.Setup(service => service.GetApplicationSettingsAsync())
            .ReturnsAsync(new ApplicationSettings { OutputPath = rootPath });
        rootFolders.Setup(service => service.GetAllAsync())
            .ReturnsAsync([
                new RootFolder
                {
                    Id = 1,
                    Name = "Library",
                    Path = rootPath,
                    IsDefault = true,
                    CaseSensitivityMode = FileSystemCaseSensitivityMode.Auto
                }
            ]);
        semanticsResolver.Setup(service => service.ResolveAsync(
                rootPath,
                FileSystemCaseSensitivityMode.Auto,
                It.IsAny<CancellationToken>()))
            .Returns(new ValueTask<FileSystemSemanticsResolution>(
                new FileSystemSemanticsResolution(rootSemantics, PathIdentityState.Valid, rootPath)));
        string normalizedTarget = destinationPath;
        string validationReason = string.Empty;
        fileSystem.Setup(service => service.TryValidateMutationTarget(
                destinationPath,
                It.IsAny<IEnumerable<string?>>(),
                out normalizedTarget,
                out validationReason))
            .Returns(true);
        repository.Setup(repo => repo.GetByIdAsync(85))
            .ReturnsAsync(new Audiobook
            {
                Id = 85,
                Title = "Old Title",
                BasePath = sourcePath
            });
        relocationService.Setup(service => service.IsBoundaryProtectedAsync(
                It.IsAny<string>(),
                It.IsAny<FileSystemPathSemantics>(),
                It.IsAny<CancellationToken>()))
            .ReturnsAsync(false);
        repository.Setup(repo => repo.RewritePathReferencesAsync(
                85,
                sourcePath,
                destinationPath,
                rootSemantics,
                rootSemantics,
                It.IsAny<CancellationToken>()))
            .ReturnsAsync(true);

        using var operationCoordinator = new AudiobookOperationCoordinator();
        var service = new AudiobookDestinationRewriteService(
            repository.Object,
            settings.Object,
            rootFolders.Object,
            fileSystem.Object,
            semanticsResolver.Object,
            Mock.Of<ILogger<AudiobookDestinationRewriteService>>(),
            relocationService.Object,
            new FilesystemMutationCoordinator(),
            operationCoordinator,
            Mock.Of<IMoveQueueService>(), Mock.Of<IFileNamingService>());

        var result = await service.RewriteDestinationAsync(85, destinationPath, expectedSourcePath: null);

        Assert.Equal(85, result.AudiobookId);
        Assert.Equal(destinationPath, result.DestinationPath);
        Assert.Equal(sourcePath, result.SourcePath);
        fileSystem.Verify(service => service.DirectoryExists(It.IsAny<string>()), Times.Never);
        semanticsResolver.Verify(service => service.ResolveAsync(
            rootPath,
            FileSystemCaseSensitivityMode.Auto,
            It.IsAny<CancellationToken>()), Times.AtLeastOnce);
    }
}
