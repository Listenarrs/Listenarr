using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Logging.Abstractions;
using Listenarr.Application.Common.Exceptions;

using Listenarr.Tests.Common;

namespace Listenarr.Tests.Features.Application.Audiobooks.Files;

[Trait("Name", "AudiobookFileServiceCoordinationTests")]
[Trait("Category", "Application")]
public sealed class AudiobookFileServiceCoordinationTests : BaseTests
{
    [Fact]
    public void EmbeddedIdentifiers_ConflictingAsinCannotDonateIsbn()
    {
        var book = new Audiobook { Asin = "B098765432" };
        Assert.False(AudiobookFileService.ApplyEmbeddedIdentifiers(book,
            new AudioMetadata { Asin = "B012345678", Isbn = "9780306406157" }));
        Assert.Empty(book.Isbn ?? []);
    }
    [Fact]
    public void EmbeddedIdentifiers_ValidateAndPreserveExistingValues()
    {
        var book = new Audiobook();
        Assert.False(AudiobookFileService.ApplyEmbeddedIdentifiers(book,
            new AudioMetadata { Asin = "invalid", Isbn = "123" }));
        Assert.True(AudiobookFileService.ApplyEmbeddedIdentifiers(book,
            new AudioMetadata { Asin = " b012345678 ", Isbn = "978-0-306-40615-7" }));
        Assert.False(AudiobookFileService.ApplyEmbeddedIdentifiers(book,
            new AudioMetadata { Asin = "B012345679", Isbn = "0306406152" }));
        Assert.Equal("B012345678", book.Asin);
        Assert.Equal("9780306406157", Assert.Single(book.Isbn!));
    }

    [Fact]
    public void EmbeddedIdentifiers_SkipUnverifiedSiblingFiles()
    {
        var book = new Audiobook { Files = [new AudiobookFile()] };
        Assert.False(AudiobookFileService.ApplyEmbeddedIdentifiers(book,
            new AudioMetadata { Asin = "B012345678" }));
        Assert.Null(book.Asin);
    }
    [Fact]
    public async Task Registration_ExistingBookPlacement_CannotBeNarrowedByImport()
    {
        var root = FileService.GetTempDirectory("registration-placement-root");
        await AddAuthorizedRootAsync(root);
        var logical = Path.Join(root, "Book");
        var nested = Path.Join(logical, "Chapters");
        Directory.CreateDirectory(nested);
        var audiobook = await _audiobookRepository.AddAsync(new Audiobook
        {
            Title = "Established placement",
            BasePath = logical
        });
        var lease = new Mock<IAudiobookFileRegistrationLease>(MockBehavior.Strict);
        lease.SetupGet(candidate => candidate.PublicPath).Returns(Path.Join(nested, "book.m4b"));
        lease.Setup(candidate => candidate.MatchesCurrentPublication()).Returns(true);
        lease.Setup(candidate => candidate.PrepareCleanupRecovery(audiobook.Id)).Returns(true);
        var service = _provider.GetRequiredService<IAudiobookFileService>();
        foreach (var outcome in new[] { AudiobookFileOwnershipCheckOutcome.Available,
                                       AudiobookFileOwnershipCheckOutcome.AlreadyOwnedByAudiobook })
        {
            Assert.False(await service.RegisterCompatibilityPublicationWithBasePathAsync(
                audiobook, new AudiobookFileOwnershipCheckResult(outcome), lease.Object, nested, "manual-import"));
        }
        Assert.Equal(logical, (await _audiobookRepository.GetByIdSnapshotAsync(audiobook.Id))!.BasePath);
        Assert.Empty(await _audiobookFileRepository.GetByAudiobookIdAsync(audiobook.Id));
        lease.Verify(candidate => candidate.CompletePublication(), Times.Never);
    }

    [Fact]
    public async Task Registration_StalePlacement_CannotReplaceNewerBasePath()
    {
        var root = FileService.GetTempDirectory("stale-placement-registration");
        var original = Path.Join(root, "Old Book");
        var newer = Path.Join(root, "New Book");
        var audiobook = await _audiobookRepository.AddAsync(new Audiobook
        {
            Title = "Stale placement",
            BasePath = newer
        });
        var stale = new Audiobook { Id = audiobook.Id, Title = audiobook.Title, BasePath = original };
        var lease = new Mock<IAudiobookFileRegistrationLease>(MockBehavior.Strict);
        lease.SetupGet(candidate => candidate.PublicPath).Returns(Path.Join(original, "book.m4b"));
        lease.Setup(candidate => candidate.MatchesCurrentPublication()).Returns(true);
        lease.Setup(candidate => candidate.PrepareCleanupRecovery(audiobook.Id)).Returns(true);
        var service = _provider.GetRequiredService<IAudiobookFileService>();
        foreach (var outcome in new[] { AudiobookFileOwnershipCheckOutcome.Available,
                                       AudiobookFileOwnershipCheckOutcome.AlreadyOwnedByAudiobook })
        {
            Assert.False(await service.RegisterCompatibilityPublicationWithBasePathAsync(
                stale, new AudiobookFileOwnershipCheckResult(outcome), lease.Object, original, "manual-import"));
        }
        Assert.Equal(newer, (await _audiobookRepository.GetByIdSnapshotAsync(audiobook.Id))!.BasePath);
        Assert.Empty(await _audiobookFileRepository.GetByAudiobookIdAsync(audiobook.Id));
        lease.Verify(candidate => candidate.CompletePublication(), Times.Never);
    }

    [Fact]
    public async Task ClaimAudiobookFileAsync_UnresolvedMoveExecution_BlocksBeforeCatalogOrFilesystemClaim()
    {
        var audiobook = new Audiobook
        {
            Id = 41,
            Title = "Claim Move Fence",
            BasePath = Path.GetTempPath()
        };
        var moveQueueService = new Mock<IMoveQueueService>(MockBehavior.Strict);
        moveQueueService.Setup(service => service.EnsureFilesystemMutationAllowedAsync(
                audiobook.Id,
                It.IsAny<CancellationToken>()))
            .ThrowsAsync(new ApplicationConflictException(
                "move_recovery_required",
                "An interrupted move still owns this audiobook's filesystem state."));
        var audiobookRepository = new Mock<IAudiobookRepository>(MockBehavior.Strict);
        var fileRepository = new Mock<IAudiobookFileRepository>(MockBehavior.Strict);
        using var memoryCache = new MemoryCache(new MemoryCacheOptions());
        var service = new AudiobookFileService(
            memoryCache,
            new MetadataExtractionLimiter(),
            audiobookRepository.Object,
            fileRepository.Object,
            Mock.Of<IHistoryRepository>(),
            Mock.Of<IMetadataService>(),
            Mock.Of<IAudiobookMetadataRefreshService>(),
            Mock.Of<IToastService>(),
            Mock.Of<IFfmpegService>(),
            Mock.Of<IFileSystem>(),
            Mock.Of<IFileSystemSemanticsResolver>(),
            Mock.Of<IAudiobookFilePathIdentityResolver>(),
            Mock.Of<IRootFolderService>(),
            NullLogger<AudiobookFileService>.Instance,
            new FilesystemMutationCoordinator(),
            new AudiobookOperationCoordinator(),
            moveQueueService.Object);
        var file = AudiobookFile.CreateUnresolved(
            Path.Join(Path.GetTempPath(), "claim-move-fence.m4b"));

        var exception = await Assert.ThrowsAsync<ApplicationConflictException>(() =>
            service.ClaimAudiobookFileAsync(
                audiobook,
                file,
                file.Path!));

        Assert.Equal("move_recovery_required", exception.Code);
        audiobookRepository.VerifyNoOtherCalls();
        fileRepository.VerifyNoOtherCalls();
    }

    [Fact]
    public async Task ClaimAudiobookFileAsync_AcquiresGlobalBoundaryBeforeAudiobookLock()
    {
        var events = new List<string>();
        var globalCoordinator = new RecordingFilesystemMutationCoordinator(events);
        var audiobookCoordinator = new RecordingAudiobookOperationCoordinator(events);
        var physicalPath = Path.GetFullPath(
            Path.Join(Path.GetTempPath(), $"claim-order-{Guid.NewGuid():N}.m4b"));
        var basePath = Path.GetDirectoryName(physicalPath)!;
        var audiobook = new Audiobook
        {
            Id = 42,
            Title = "Claim Order",
            BasePath = basePath
        };
        var audiobookRepository = new Mock<IAudiobookRepository>(MockBehavior.Strict);
        audiobookRepository.Setup(repository => repository.GetByIdSnapshotAsync(
                audiobook.Id,
                It.IsAny<CancellationToken>()))
            .ReturnsAsync(audiobook);
        var fileRepository = new Mock<IAudiobookFileRepository>(MockBehavior.Strict);
        fileRepository.Setup(repository => repository.ClaimAsync(
                It.IsAny<AudiobookFile>(),
                It.IsAny<CancellationToken>()))
            .Returns<AudiobookFile, CancellationToken>((file, _) =>
                Task.FromResult(new AudiobookFileClaimResult(
                    AudiobookFileClaimOutcome.Created,
                    file)));
        var fileSystem = new Mock<IFileSystem>(MockBehavior.Strict);
        fileSystem.Setup(system => system.FileExists(physicalPath)).Returns(true);
        fileSystem.Setup(system => system.IsReparsePoint(physicalPath)).Returns(false);
        var validatedPath = physicalPath;
        var validationReason = string.Empty;
        fileSystem.Setup(system => system.TryValidateMutationTarget(
                physicalPath,
                It.IsAny<IEnumerable<string?>>(),
                out validatedPath,
                out validationReason))
            .Returns(true);
        var semantics = FileSystemPathSemantics.CurrentHostDefault;
        var semanticsResolver = new Mock<IFileSystemSemanticsResolver>(MockBehavior.Strict);
        semanticsResolver.Setup(resolver => resolver.ResolveAsync(
                basePath,
                FileSystemCaseSensitivityMode.Auto,
                It.IsAny<CancellationToken>()))
            .ReturnsAsync(new FileSystemSemanticsResolution(
                semantics,
                PathIdentityState.Valid,
                basePath,
                CanonicalPath: basePath));
        var identityResolver = new Mock<IAudiobookFilePathIdentityResolver>(MockBehavior.Strict);
        identityResolver.Setup(resolver => resolver.ResolveAsync(
                audiobook,
                physicalPath,
                It.IsAny<CancellationToken>()))
            .ReturnsAsync(AudiobookFilePathIdentity.CreateValid(
                physicalPath,
                semantics,
                FileSystemCaseSensitivityMode.Auto,
                basePath));
        var rootFolderService = new Mock<IRootFolderService>(MockBehavior.Strict);
        rootFolderService.Setup(service => service.GetAllAsync()).ReturnsAsync([]);
        var moveQueueService = new Mock<IMoveQueueService>(MockBehavior.Strict);
        moveQueueService.Setup(service => service.EnsureFilesystemMutationAllowedAsync(
                audiobook.Id,
                It.IsAny<CancellationToken>()))
            .Returns(Task.CompletedTask);
        using var memoryCache = new MemoryCache(new MemoryCacheOptions());
        var service = new AudiobookFileService(
            memoryCache,
            new MetadataExtractionLimiter(),
            audiobookRepository.Object,
            fileRepository.Object,
            Mock.Of<IHistoryRepository>(),
            Mock.Of<IMetadataService>(),
            Mock.Of<IAudiobookMetadataRefreshService>(),
            Mock.Of<IToastService>(),
            Mock.Of<IFfmpegService>(),
            fileSystem.Object,
            semanticsResolver.Object,
            identityResolver.Object,
            rootFolderService.Object,
            NullLogger<AudiobookFileService>.Instance,
            globalCoordinator,
            audiobookCoordinator,
            moveQueueService.Object);

        var result = await service.ClaimAudiobookFileAsync(
            audiobook,
            AudiobookFile.CreateUnresolved(physicalPath),
            physicalPath);

        Assert.Equal(AudiobookFileClaimOutcome.Created, result.Outcome);
        Assert.Equal(
            ["global-enter", "audiobook-enter", "audiobook-exit", "global-exit"],
            events);
    }

    private sealed class RecordingFilesystemMutationCoordinator(
        List<string> events) : IFilesystemMutationCoordinator
    {
        public async Task ExecuteExclusiveAsync(
            Func<CancellationToken, Task> operation,
            CancellationToken cancellationToken = default)
        {
            events.Add("global-enter");
            await operation(cancellationToken);
            events.Add("global-exit");
        }

        public async Task<T> ExecuteExclusiveAsync<T>(
            Func<CancellationToken, Task<T>> operation,
            CancellationToken cancellationToken = default)
        {
            events.Add("global-enter");
            var result = await operation(cancellationToken);
            events.Add("global-exit");
            return result;
        }
    }

    private sealed class RecordingAudiobookOperationCoordinator(
        List<string> events) : IAudiobookOperationCoordinator
    {
        public Task ExecuteExclusiveAsync(
            int audiobookId,
            Func<CancellationToken, Task> operation,
            CancellationToken cancellationToken = default) =>
            ExecuteExclusiveAsync([audiobookId], operation, cancellationToken);

        public Task<T> ExecuteExclusiveAsync<T>(
            int audiobookId,
            Func<CancellationToken, Task<T>> operation,
            CancellationToken cancellationToken = default) =>
            ExecuteExclusiveAsync([audiobookId], operation, cancellationToken);

        public async Task ExecuteExclusiveAsync(
            IEnumerable<int> audiobookIds,
            Func<CancellationToken, Task> operation,
            CancellationToken cancellationToken = default)
        {
            events.Add("audiobook-enter");
            await operation(cancellationToken);
            events.Add("audiobook-exit");
        }

        public async Task<T> ExecuteExclusiveAsync<T>(
            IEnumerable<int> audiobookIds,
            Func<CancellationToken, Task<T>> operation,
            CancellationToken cancellationToken = default)
        {
            events.Add("audiobook-enter");
            var result = await operation(cancellationToken);
            events.Add("audiobook-exit");
            return result;
        }
    }
}
