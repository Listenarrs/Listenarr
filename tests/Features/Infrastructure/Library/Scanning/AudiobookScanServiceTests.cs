using System.Diagnostics;
using Microsoft.EntityFrameworkCore;
using Listenarr.Tests.Builders;
using Listenarr.Tests.Common;

namespace Listenarr.Tests.Features.Infrastructure.Library.Scanning;

[Trait("Name", "AudiobookScanServiceTests")]
[Trait("Category", "Infrastructure")]
public sealed class AudiobookScanServiceTests : BaseTests
{
    [LinuxTheory]
    [InlineData(false)]
    [InlineData(true)]
    public Task ScanAsync_LargeFolder_ClosesDiscoveredFileAndDirectoryHandles(bool separateDirectories) =>
        ScanLargeFolderAsync(FileService.GetTempDirectory("scan-service-bounded-handles"), separateDirectories);

    [NetworkStorageTheory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ScanAsync_LargeMountedFolder_ClosesDiscoveredHandles(bool separateDirectories)
    {
        var mountPath = Environment.GetEnvironmentVariable(NetworkStorageTheoryAttribute.PathEnvironmentVariable)!;
        var root = Directory.CreateDirectory(Path.Join(mountPath, "scan-bounded-handles-" + Guid.NewGuid().ToString("N"))).FullName;
        try
        {
            await ScanLargeFolderAsync(root, separateDirectories);
        }
        finally
        {
            Directory.Delete(root, recursive: true);
        }
    }

    private async Task ScanLargeFolderAsync(string root, bool separateDirectories)
    {
        const int fileCount = 600;
        var bookDirectory = Directory.CreateDirectory(Path.Join(root, "Requested Book")).FullName;
        for (var index = 0; index < fileCount; index++)
        {
            var parent = separateDirectories
                ? Directory.CreateDirectory(Path.Join(bookDirectory, $"Disc {index:D4}")).FullName
                : bookDirectory;
            File.WriteAllText(Path.Join(parent, $"{index:D4}.m4b"), "audio");
        }

        var observedHandleCount = 0;
        var fileService = new Mock<IAudiobookFileService>(MockBehavior.Strict);
        fileService.Setup(service => service.EnsureAudiobookFileAsync(
                It.IsAny<Audiobook>(),
                It.IsAny<IAudiobookFileRegistrationLease>(),
                It.IsAny<string?>(),
                It.IsAny<CancellationToken>()))
            .Callback<Audiobook, IAudiobookFileRegistrationLease, string?, CancellationToken>(
                (_, lease, _, _) =>
                {
                    var scanHandles = Directory.EnumerateFiles("/proc/self/fd")
                        .Count(path => new FileInfo(path).LinkTarget is { } target
                            && (target == root || target.StartsWith(root + "/", StringComparison.Ordinal)));
                    observedHandleCount = Math.Max(observedHandleCount, scanHandles);
                    Assert.True(lease.MatchesCurrentPublication());
                    Assert.Equal("audio", File.ReadAllText(lease.MetadataPath));
                })
            .ReturnsAsync(true);
        _services.AddSingleton(fileService.Object);
        Init();
        var audiobook = await _audiobookRepository.AddAsync(new AudiobookBuilder()
            .WithTitle("Requested Book").WithBasePath(bookDirectory).Build());
        await _provider.GetRequiredService<IRootFolderService>().CreateAsync(new RootFolderBuilder()
            .WithPath(root).WithName("Bounded scan root")
            .WithCaseSensitivityMode(FileSystemCaseSensitivityMode.Sensitive).Build());
        var authorization = await _provider.GetRequiredService<IScanPathAuthorizationService>()
            .AuthorizeAsync(root);
        Assert.True(authorization.IsAuthorized, authorization.Error);
        var identity = Assert.IsType<PathIdentitySnapshot>(authorization.Identity);
        var result = await _provider.GetRequiredService<IAudiobookScanService>()
            .ScanAsync(new AudiobookScanCommand(audiobook.Id, root, identity));

        Assert.True(result.IsComplete);
        Assert.Equal(fileCount, result.AttributedFiles.Count);
        Assert.Equal(fileCount, result.CreatedCount);
        Assert.InRange(observedHandleCount, 1, 32);
        fileService.Verify(service => service.EnsureAudiobookFileAsync(
            It.IsAny<Audiobook>(), It.IsAny<IAudiobookFileRegistrationLease>(),
            It.IsAny<string?>(), It.IsAny<CancellationToken>()), Times.Exactly(fileCount));
    }

    [Fact]
    public async Task ScanAsync_NestedDirectoryReplacedAfterDiscovery_PreservesTrackedRows()
    {
        var root = FileService.GetTempDirectory("scan-service-nested-snapshot-race");
        var bookDirectory = Directory.CreateDirectory(Path.Join(root, "Author", "Book")).FullName;
        var original = await FileService.GetFileAsync(bookDirectory, "Book.m4b", "original-audio");
        var displaced = Path.Join(root, "OriginalBook");
        await _applicationSettingsRepository.SaveAsync(new ApplicationSettingsBuilder()
            .WithOutputPath(FileService.GetTempPath()).Build());
        var authorization = await _provider.GetRequiredService<IScanPathAuthorizationService>()
            .AuthorizeAsync(root);
        Assert.True(authorization.IsAuthorized, authorization.Error);
        var identity = Assert.IsType<PathIdentitySnapshot>(authorization.Identity);
        var checks = 0;
        var replaced = false;
        var authorizer = new Mock<IScanPathAuthorizationService>(MockBehavior.Strict);
        authorizer.Setup(service => service.AuthorizeAsync(root, It.IsAny<CancellationToken>()))
            .ReturnsAsync(() =>
            {
                if (++checks == 2)
                {
                    try
                    {
                        Directory.Move(bookDirectory, displaced);
                        Directory.CreateDirectory(bookDirectory);
                        replaced = true;
                    }
                    catch (IOException) when (OperatingSystem.IsWindows())
                    {
                        // Retained native handles may prevent replacement altogether.
                    }
                }
                return authorization;
            });
        Init(builder => builder.WithSingleton(authorizer.Object));
        var audiobook = await _audiobookRepository.AddAsync(new AudiobookBuilder()
            .WithTitle("Book").WithAuthor("Author").WithBasePath(root).Build());
        var tracked = await _audiobookFileRepository.AddAsync(new AudiobookFileBuilder()
            .WithAudiobook(audiobook).WithPath(original).Build());

        var failure = await Record.ExceptionAsync(() =>
            _provider.GetRequiredService<IAudiobookScanService>().ScanAsync(
                new AudiobookScanCommand(audiobook.Id, root, identity)));

        if (replaced) Assert.IsType<InvalidOperationException>(failure);
        else Assert.Null(failure);
        Assert.True(checks >= 2);

        var surviving = Assert.Single(await _audiobookFileRepository.GetByAudiobookIdAsync(audiobook.Id));
        Assert.Equal(tracked.Id, surviving.Id);
        Assert.Equal(original, surviving.Path);
        Assert.Equal("original-audio", await File.ReadAllTextAsync(Path.Join(replaced ? displaced : bookDirectory, "Book.m4b")));
    }

    [Fact]
    public async Task ScanAsync_FileReplacedAfterDiscovery_DoesNotClaimReplacement()
    {
        var root = FileService.GetTempDirectory("scan-service-file-snapshot-race");
        var original = await FileService.GetFileAsync(root, "Requested Book.m4b", "original-audio");
        var displaced = Path.Join(root, "original.displaced");
        await _applicationSettingsRepository.SaveAsync(new ApplicationSettingsBuilder()
            .WithOutputPath(FileService.GetTempPath()).Build());
        var authorization = await _provider.GetRequiredService<IScanPathAuthorizationService>()
            .AuthorizeAsync(root);
        Assert.True(authorization.IsAuthorized, authorization.Error);
        var identity = Assert.IsType<PathIdentitySnapshot>(authorization.Identity);
        var checks = 0;
        var authorizer = new Mock<IScanPathAuthorizationService>(MockBehavior.Strict);
        authorizer.Setup(service => service.AuthorizeAsync(root, It.IsAny<CancellationToken>()))
            .ReturnsAsync(() =>
            {
                if (++checks == 2)
                {
                    File.Move(original, displaced);
                    File.WriteAllText(original, "replacement-audio");
                }
                return authorization;
            });
        Init(builder => builder.WithSingleton(authorizer.Object));
        var audiobook = await _audiobookRepository.AddAsync(new AudiobookBuilder()
            .WithTitle("Requested Book").WithBasePath(root).Build());

        var result = await _provider.GetRequiredService<IAudiobookScanService>().ScanAsync(
            new AudiobookScanCommand(audiobook.Id, root, identity));
        Assert.Equal(0, result.CreatedCount);
        Assert.Empty(await _audiobookFileRepository.GetByAudiobookIdAsync(audiobook.Id));
        Assert.Equal("original-audio", await File.ReadAllTextAsync(displaced));
        Assert.Equal("replacement-audio", await File.ReadAllTextAsync(original));
    }

    [Fact]
    public async Task ScanAsync_StableIdentifierBoundary_DoesNotClaimOutsideExactTitleFile()
    {
        var root = FileService.GetTempDirectory("scan-service-identifier-title");
        var identifierDirectory = Path.Join(root, "Author", "Book B012345678");
        var siblingDirectory = Path.Join(root, "Author", "Sibling");
        Directory.CreateDirectory(identifierDirectory);
        Directory.CreateDirectory(siblingDirectory);
        var inside = await FileService.GetFileAsync(identifierDirectory, "01.m4b", "audio");
        var outside = await FileService.GetFileAsync(siblingDirectory, "Book.m4b", "audio");
        var audiobookToAdd = new AudiobookBuilder()
            .WithTitle("Book")
            .WithAuthor("Author")
            .Build();
        audiobookToAdd.Asin = "B012345678";
        var audiobook = await _audiobookRepository.AddAsync(audiobookToAdd);

        var result = await ScanAsync(audiobook, root);

        var tracked = Assert.Single(
            await _audiobookFileRepository.GetByAudiobookIdAsync(audiobook.Id));
        Assert.Equal(inside, tracked.Path);
        Assert.DoesNotContain(outside, result.AttributedFiles);
        Assert.Equal(identifierDirectory, result.BasePath);
        Assert.Equal(identifierDirectory, (await _audiobookRepository.GetByIdSnapshotAsync(audiobook.Id))!.BasePath);
        Assert.Contains(result.Diagnostics, diagnostic =>
            diagnostic.Code == "OutsideStableIdentifierBoundary"
            && diagnostic.Path == outside);

        using var scope = _provider.CreateScope();
        var manifest = await scope.ServiceProvider
            .GetRequiredService<IMoveSourceManifestService>()
            .BuildAsync(result.Audiobook);
        var entry = Assert.Single(manifest.Entries, candidate =>
            candidate.EntryType == MoveJobEntryType.File);
        Assert.Equal(Path.GetFileName(inside), entry.RelativePath);
    }

    [Fact]
    public async Task ScanAsync_StableIdentifierBoundary_DoesNotClaimOutsideMetadataMatch()
    {
        var root = FileService.GetTempDirectory("scan-service-identifier-metadata");
        var identifierDirectory = Path.Join(root, "Author", "Book B012345678");
        var siblingDirectory = Path.Join(root, "Author", "Sibling");
        Directory.CreateDirectory(identifierDirectory);
        Directory.CreateDirectory(siblingDirectory);
        var inside = await FileService.GetFileAsync(identifierDirectory, "01.m4b", "audio");
        var outside = await FileService.GetFileAsync(siblingDirectory, "unrelated.m4b", "audio");
        var metadata = new Mock<IMetadataService>(MockBehavior.Strict);
        metadata.Setup(service => service.ExtractFileMetadataAsync(
                It.IsAny<MetadataFileSource>()))
            .ReturnsAsync(new AudioMetadata
            {
                Duration = TimeSpan.FromSeconds(1),
                Format = "m4b"
            });
        Init(services => services.WithSingleton<IMetadataService>(metadata.Object));
        var audiobookToAdd = new AudiobookBuilder()
            .WithTitle("Book")
            .WithAuthor("Author")
            .Build();
        audiobookToAdd.Asin = "B012345678";
        var audiobook = await _audiobookRepository.AddAsync(audiobookToAdd);

        var result = await ScanAsync(audiobook, root);

        var tracked = Assert.Single(
            await _audiobookFileRepository.GetByAudiobookIdAsync(audiobook.Id));
        Assert.Equal(inside, tracked.Path);
        Assert.DoesNotContain(outside, result.AttributedFiles);
        metadata.Verify(
            service => service.ExtractFileMetadataAsync(
                It.IsAny<MetadataFileSource>()),
            Times.Once);
    }

    [Fact]
    public async Task ScanAsync_StableIdentifierBoundary_ClaimsInsideMetadataMatch()
    {
        var root = FileService.GetTempDirectory("scan-service-inside-metadata");
        var identifierDirectory = Path.Join(root, "Author", "Book B012345678");
        Directory.CreateDirectory(identifierDirectory);
        var identifierFile = await FileService.GetFileAsync(
            identifierDirectory,
            "01.m4b",
            "audio");
        var metadataFile = await FileService.GetFileAsync(
            identifierDirectory,
            "unrelated.m4b",
            "audio");
        var metadata = new Mock<IMetadataService>(MockBehavior.Strict);
        metadata.SetupSequence(service => service.ExtractFileMetadataAsync(
                It.IsAny<MetadataFileSource>()))
            .ReturnsAsync(new AudioMetadata
            {
                Duration = TimeSpan.FromSeconds(1),
                Format = "m4b"
            })
            .ReturnsAsync(new AudioMetadata
            {
                Asin = "B012345678",
                Title = "Book",
                Artist = "Author",
                Duration = TimeSpan.FromSeconds(1),
                Format = "m4b"
            });
        Init(services => services.WithSingleton<IMetadataService>(metadata.Object));
        var audiobookToAdd = new AudiobookBuilder()
            .WithTitle("Book")
            .WithAuthor("Author")
            .Build();
        audiobookToAdd.Asin = "B012345678";
        var audiobook = await _audiobookRepository.AddAsync(audiobookToAdd);

        var result = await ScanAsync(audiobook, root);

        Assert.Equal(
            [identifierFile, metadataFile],
            result.AttributedFiles.OrderBy(path => path).ToArray());
        Assert.Equal(
            2,
            (await _audiobookFileRepository.GetByAudiobookIdAsync(audiobook.Id)).Count);
        Assert.Equal(identifierDirectory, result.BasePath);
    }

    [Fact]
    public async Task ScanAsync_MetadataReplacementAndRestore_ReadsPinnedFileGeneration()
    {
        var root = FileService.GetTempDirectory("scan-service-metadata-aba");
        var candidate = await FileService.GetFileAsync(
            root,
            "unrelated.m4b",
            "Original Book");
        var displaced = Path.Join(root, "original-generation.bin");
        var metadata = new Mock<IMetadataService>(MockBehavior.Strict);
        metadata.Setup(service => service.ExtractFileMetadataAsync(
                It.IsAny<string>()))
            .Returns<string>(async extractionPath =>
            {
                var displacedOriginal = false;
                try
                {
                    try
                    {
                        File.Move(candidate, displaced);
                        displacedOriginal = true;
                        await File.WriteAllTextAsync(candidate, "Requested Book");
                    }
                    catch (IOException)
                    {
                        // Windows holds a no-delete-share handle during extraction.
                    }

                    var observed = await File.ReadAllTextAsync(extractionPath);
                    return new AudioMetadata
                    {
                        Title = observed,
                        Duration = TimeSpan.FromSeconds(1),
                        Format = "m4b"
                    };
                }
                finally
                {
                    if (displacedOriginal)
                    {
                        File.Delete(candidate);
                        File.Move(displaced, candidate);
                    }
                }
            });
        Init(services => services.WithSingleton<IMetadataService>(metadata.Object));
        var audiobook = await _audiobookRepository.AddAsync(
            new AudiobookBuilder()
                .WithTitle("Requested Book")
                .Build());

        var result = await ScanAsync(audiobook, root);

        Assert.Empty(result.AttributedFiles);
        Assert.Empty(
            await _audiobookFileRepository.GetByAudiobookIdAsync(audiobook.Id));
        Assert.Equal("Original Book", await File.ReadAllTextAsync(candidate));
        metadata.Verify(
            service => service.ExtractFileMetadataAsync(It.IsAny<string>()),
            Times.Once);
    }

    [Fact]
    public async Task ScanAsync_AttributedFileReplacedBeforeRegistration_NeverClaimsReplacementGeneration()
    {
        var root = FileService.GetTempDirectory("scan-service-claim-generation");
        var candidate = await FileService.GetFileAsync(
            root,
            "Requested Book.m4b",
            "original-generation");
        var displaced = Path.Join(root, "original-generation.displaced");
        var replacementSucceeded = false;
        var metadata = new Mock<IMetadataService>(MockBehavior.Strict);
        metadata.Setup(service => service.ExtractFileMetadataAsync(
                It.IsAny<MetadataFileSource>()))
            .Returns<MetadataFileSource>(async fileSource =>
            {
                try
                {
                    File.Move(candidate, displaced);
                    await File.WriteAllTextAsync(candidate, "replacement-generation");
                    replacementSucceeded = true;
                }
                catch (IOException)
                {
                    // Windows stable-registration handles deny delete and rename sharing.
                }

                var observed = await File.ReadAllTextAsync(
                    fileSource.ReadPath);
                return new AudioMetadata
                {
                    Title = "Requested Book",
                    Duration = TimeSpan.FromSeconds(1),
                    Format = observed
                };
            });
        Init(services => services.WithSingleton<IMetadataService>(metadata.Object));
        var audiobook = await _audiobookRepository.AddAsync(
            new AudiobookBuilder()
                .WithTitle("Requested Book")
                .WithBasePath(root)
                .Build());

        await ScanAsync(audiobook, root);

        var tracked = await _audiobookFileRepository.GetByAudiobookIdAsync(audiobook.Id);
        Assert.DoesNotContain(
            tracked,
            file => string.Equals(
                file.Format,
                "replacement-generation",
                StringComparison.Ordinal));
        if (replacementSucceeded)
        {
            Assert.Empty(tracked);
        }
        else
        {
            var claimed = Assert.Single(tracked);
            Assert.Equal("original-generation", claimed.Format);
            Assert.Null(claimed.PhysicalObjectIdentity);
        }
    }

    [Fact]
    public async Task ScanAsync_TrackedPathReplaced_PreservesPathOwnershipWithoutPhysicalBackfill()
    {
        var root = FileService.GetTempDirectory("scan-service-tracked-replacement");
        var candidate = await FileService.GetFileAsync(
            root,
            "Requested Book.m4b",
            "original-generation");
        var audiobook = await _audiobookRepository.AddAsync(
            new AudiobookBuilder()
                .WithTitle("Requested Book")
                .WithBasePath(root)
                .Build());

        var initialResult = await ScanAsync(audiobook, root);
        Assert.Equal(1, initialResult.CreatedCount);
        var original = Assert.Single(
            await _audiobookFileRepository.GetByAudiobookIdAsync(audiobook.Id));
        Assert.Null(original.PhysicalObjectIdentity);
        var displaced = Path.Join(
            Path.GetDirectoryName(root)!,
            $"original-generation-{Guid.NewGuid():N}.m4b");
        File.Move(candidate, displaced);
        await File.WriteAllTextAsync(candidate, "replacement-generation");

        var replacementResult = await ScanAsync(audiobook, root);

        var replacement = Assert.Single(
            await _audiobookFileRepository.GetByAudiobookIdAsync(audiobook.Id));
        Assert.Equal(original.Id, replacement.Id);
        Assert.Null(replacement.PhysicalObjectIdentity);
        Assert.Equal(candidate, replacement.Path);
        Assert.Equal(0, replacementResult.CreatedCount);
        Assert.Empty(replacementResult.RemovedFiles);
        Assert.DoesNotContain(
            replacementResult.Diagnostics,
            diagnostic => diagnostic.Code == "TrackedFileGenerationReplaced");
    }

    [Fact]
    public async Task ScanAsync_TrackedFileSizeChanged_RefreshesStaleMetadata()
    {
        var root = FileService.GetTempDirectory("scan-service-stale-metadata-refresh");
        var candidate = await FileService.GetFileAsync(
            root,
            "Requested Book.m4b",
            "original");
        var metadata = new Mock<IMetadataService>();
        metadata.Setup(service => service.ExtractFileMetadataAsync(
                It.IsAny<MetadataFileSource>()))
            .ReturnsAsync(new AudioMetadata
            {
                Duration = TimeSpan.FromSeconds(1),
                Format = "m4b"
            });
        Init(services => services.WithSingleton<IMetadataService>(metadata.Object));
        var audiobook = await _audiobookRepository.AddAsync(
            new AudiobookBuilder()
                .WithTitle("Requested Book")
                .WithBasePath(root)
                .Build());

        await ScanAsync(audiobook, root);
        var original = Assert.Single(
            await _audiobookFileRepository.GetByAudiobookIdAsync(audiobook.Id));
        var originalSize = original.Size;

        // Replace the tracked file's content under the same name with a different size.
        await File.WriteAllTextAsync(candidate, "a-much-longer-replacement-body");
        var newLength = new FileInfo(candidate).Length;
        Assert.NotEqual(originalSize, newLength);

        var result = await ScanAsync(audiobook, root);

        var refreshed = Assert.Single(
            await _audiobookFileRepository.GetByAudiobookIdAsync(audiobook.Id));
        Assert.Equal(original.Id, refreshed.Id);
        Assert.Equal(candidate, refreshed.Path);
        Assert.Equal(newLength, refreshed.Size);
        Assert.Equal(0, result.CreatedCount);
        Assert.Empty(result.RemovedFiles);
        Assert.Contains(
            result.Diagnostics,
            diagnostic => diagnostic.Code == "FileMetadataRefreshed"
                && diagnostic.Path == candidate);
    }

    [Fact]
    public async Task ScanAsync_TrackedFileUnchanged_DoesNotRefreshMetadata()
    {
        var root = FileService.GetTempDirectory("scan-service-unchanged-no-refresh");
        _ = await FileService.GetFileAsync(
            root,
            "Requested Book.m4b",
            "stable-content");
        var metadata = new Mock<IMetadataService>();
        metadata.Setup(service => service.ExtractFileMetadataAsync(
                It.IsAny<MetadataFileSource>()))
            .ReturnsAsync(new AudioMetadata
            {
                Duration = TimeSpan.FromSeconds(1),
                Format = "m4b"
            });
        Init(services => services.WithSingleton<IMetadataService>(metadata.Object));
        var audiobook = await _audiobookRepository.AddAsync(
            new AudiobookBuilder()
                .WithTitle("Requested Book")
                .WithBasePath(root)
                .Build());

        await ScanAsync(audiobook, root);

        // No content change between scans: the cheap size gate must skip the re-extract.
        var result = await ScanAsync(audiobook, root);

        Assert.DoesNotContain(
            result.Diagnostics,
            diagnostic => diagnostic.Code == "FileMetadataRefreshed");
    }

    [Fact]
    public async Task ScanAsync_MetadataExtractionFails_StaysEligibleUntilItSucceeds()
    {
        // A failed ffprobe falls back to filename-only metadata that still carries a Format (the
        // upper-cased file extension, e.g. "M4B") but no duration. Treating that as a successful
        // extraction would record the replaced file's size, advance the cheap size gate, and skip
        // the file forever even after ffprobe recovers (#1084 review). A fallback must leave the
        // stored size unchanged, so the file is re-probed on the next scan until a real read
        // (one that yields a duration) succeeds.
        var root = FileService.GetTempDirectory("scan-service-refresh-retry");
        var candidate = await FileService.GetFileAsync(
            root,
            "Requested Book.m4b",
            "original");
        var probeSucceeds = true;
        var metadata = new Mock<IMetadataService>();
        metadata.Setup(service => service.ExtractFileMetadataAsync(
                It.IsAny<MetadataFileSource>()))
            .ReturnsAsync(() => probeSucceeds
                ? new AudioMetadata { Duration = TimeSpan.FromSeconds(1), Format = "m4b" }
                // Real CreateFilenameFallback shape when ffprobe fails: a Format from the
                // extension and a Title, but no duration.
                : new AudioMetadata { Title = "Requested Book", Format = "M4B" });
        Init(services => services.WithSingleton<IMetadataService>(metadata.Object));
        var audiobook = await _audiobookRepository.AddAsync(new AudiobookBuilder()
            .WithTitle("Requested Book")
            .WithBasePath(root)
            .Build());

        // First scan: a real extraction tracks the file with its original size.
        await ScanAsync(audiobook, root);
        var original = Assert.Single(
            await _audiobookFileRepository.GetByAudiobookIdAsync(audiobook.Id));
        var originalSize = original.Size;
        Assert.NotNull(originalSize);

        // Replace the tracked file with a different-size body, then make the next probe fail.
        await File.WriteAllTextAsync(candidate, "a-much-longer-replacement-body");
        var newLength = new FileInfo(candidate).Length;
        Assert.NotEqual(originalSize, newLength);
        probeSucceeds = false;

        await ScanAsync(audiobook, root);
        var afterFailure = Assert.Single(
            await _audiobookFileRepository.GetByAudiobookIdAsync(audiobook.Id));
        // The filename fallback (carrying its "M4B" format) must not advance the size gate.
        Assert.Equal(originalSize, afterFailure.Size);

        // The file is not touched again; only ffprobe recovers. Because the size stayed stale, the
        // file is still eligible, so this scan re-probes and records both the new size and metadata.
        probeSucceeds = true;
        await ScanAsync(audiobook, root);

        var afterSuccess = Assert.Single(
            await _audiobookFileRepository.GetByAudiobookIdAsync(audiobook.Id));
        Assert.Equal(newLength, afterSuccess.Size);
        Assert.Equal("m4b", afterSuccess.Format);
    }

    [LinuxFact]
    public async Task ScanAsync_CompatibleMergedV1PhysicalToken_DoesNotReportReplacement()
    {
        var root = FileService.GetTempDirectory(
            "scan-service-compatible-v1-physical-token");
        _ = await FileService.GetFileAsync(
            root,
            "Requested Book.m4b",
            "stable-generation");
        var audiobook = await _audiobookRepository.AddAsync(
            new AudiobookBuilder()
                .WithTitle("Requested Book")
                .WithBasePath(root)
                .Build());

        var initialResult = await ScanAsync(audiobook, root);
        Assert.Equal(1, initialResult.CreatedCount);
        var original = Assert.Single(
            await _audiobookFileRepository.GetByAudiobookIdAsync(audiobook.Id));
        Assert.Null(original.PhysicalObjectIdentity);
        string preferredIdentity;
        using (var lease = PinnedAudiobookFileRegistrationLease.Open(
            Path.Join(root, "Requested Book.m4b")))
        {
            preferredIdentity = lease.PhysicalObjectIdentity;
        }
        Assert.StartsWith("linux-generation:", preferredIdentity, StringComparison.Ordinal);
        var mergedV1AugmentedIdentity =
            LinuxIdentityTestHelper.ToMergedV1AugmentedIdentity(preferredIdentity);

        var factory = _provider.GetRequiredService<IDbContextFactory<ListenArrDbContext>>();
        await using (var db = await factory.CreateDbContextAsync())
        {
            var persisted = await db.AudiobookFiles.SingleAsync(
                file => file.Id == original.Id);
            persisted.ApplyPhysicalObjectIdentity(
                mergedV1AugmentedIdentity,
                DateTime.UtcNow);
            await db.SaveChangesAsync();
        }

        var result = await ScanAsync(audiobook, root);

        var rescanned = Assert.Single(
            await _audiobookFileRepository.GetByAudiobookIdAsync(audiobook.Id));
        Assert.Equal(mergedV1AugmentedIdentity, rescanned.PhysicalObjectIdentity);
        Assert.DoesNotContain(
            result.Diagnostics,
            diagnostic => diagnostic.Code == "TrackedFileGenerationReplaced");
    }

    [Fact]
    public async Task ScanAsync_StableIdentifierBoundary_PreservesExistingOwnedOutsideFileWithoutWideningBasePath()
    {
        var root = FileService.GetTempDirectory("scan-service-owned-outside");
        var identifierDirectory = Path.Join(root, "Author", "Book B012345678");
        var legacyDirectory = Path.Join(root, "Author", "Legacy");
        Directory.CreateDirectory(identifierDirectory);
        Directory.CreateDirectory(legacyDirectory);
        var inside = await FileService.GetFileAsync(identifierDirectory, "01.m4b", "audio");
        var outside = await FileService.GetFileAsync(legacyDirectory, "legacy.m4b", "audio");
        var audiobookToAdd = new AudiobookBuilder()
            .WithTitle("Book")
            .WithAuthor("Author")
            .WithBasePath(identifierDirectory)
            .Build();
        audiobookToAdd.Asin = "B012345678";
        var audiobook = await _audiobookRepository.AddAsync(audiobookToAdd);
        await _audiobookFileRepository.AddAsync(new AudiobookFileBuilder()
            .WithAudiobook(audiobook)
            .WithPath(outside)
            .Build());

        var result = await ScanAsync(audiobook, root);

        Assert.Equal(identifierDirectory, result.BasePath);
        Assert.Equal(
            [inside, outside],
            result.AttributedFiles.OrderBy(path => path).ToArray());
        Assert.Equal(
            2,
            (await _audiobookFileRepository.GetByAudiobookIdAsync(audiobook.Id)).Count);
    }

    [Fact]
    public async Task ScanAsync_SameAuthorSiblingBooks_ClaimsOnlyRequestedBook()
    {
        var root = FileService.GetTempDirectory("shared-scan-service");
        var requestedDirectory = Path.Join(root, "Shared Author", "Book One");
        var siblingDirectory = Path.Join(root, "Shared Author", "Book Two");
        Directory.CreateDirectory(requestedDirectory);
        Directory.CreateDirectory(siblingDirectory);
        var requestedFile = await FileService.GetFileAsync(
            requestedDirectory,
            "Book One.m4b",
            "audio");
        _ = await FileService.GetFileAsync(
            siblingDirectory,
            "Book Two.m4b",
            "audio");
        var audiobook = await _audiobookRepository.AddAsync(new AudiobookBuilder()
            .WithTitle("Book One")
            .WithAuthor("Shared Author")
            .Build());

        var result = await ScanAsync(audiobook, root);

        var tracked = Assert.Single(
            await _audiobookFileRepository.GetByAudiobookIdAsync(audiobook.Id));
        Assert.Equal(requestedFile, tracked.Path);
        Assert.Equal(requestedDirectory, result.Audiobook.BasePath);
        Assert.DoesNotContain(
            result.AttributedFiles,
            path => FileSystemPathIdentity.IsSameOrInside(
                path,
                siblingDirectory,
                FileSystemPathSemantics.CurrentHostDefault));
    }

    [Fact]
    public async Task ScanAsync_CompleteScan_RemovesOnlyVerifiedMissingRow()
    {
        var root = FileService.GetTempDirectory("scan-service-missing");
        var missingPath = Path.Join(root, "Missing Book.m4b");
        var audiobook = await _audiobookRepository.AddAsync(new AudiobookBuilder()
            .WithTitle("Missing Book")
            .WithBasePath(root)
            .Build());
        var tracked = new AudiobookFileBuilder()
            .WithAudiobook(audiobook)
            .WithPath(missingPath)
            .Build();
        await _audiobookFileRepository.AddAsync(tracked);

        var result = await ScanAsync(audiobook, root);

        Assert.True(result.IsComplete);
        Assert.True(result.ReconciliationPerformed);
        var removed = Assert.Single(result.RemovedFiles);
        Assert.Equal(tracked.Id, removed.Id);
        Assert.Empty(
            await _audiobookFileRepository.GetByAudiobookIdAsync(audiobook.Id));
        var history = await _historyRepository.GetByAudiobookIdAsync(audiobook.Id);
        Assert.Contains(history, entry =>
            entry.EventType == "File Removed"
            && entry.Message != null
            && entry.Message.Contains("Verified missing", StringComparison.Ordinal));
    }

    [Fact]
    public async Task ScanAsync_FocusedScope_PreservesMissingRowOutsideScope()
    {
        var root = FileService.GetTempDirectory("scan-service-focused-root");
        var focused = Path.Join(root, "Book", "CD1");
        var outsideMissing = Path.Join(root, "Book", "CD2", "02.mp3");
        Directory.CreateDirectory(focused);
        var audiobook = await _audiobookRepository.AddAsync(new AudiobookBuilder()
            .WithTitle("Book")
            .WithBasePath(Path.Join(root, "Book"))
            .Build());
        var tracked = new AudiobookFileBuilder()
            .WithAudiobook(audiobook)
            .WithPath(outsideMissing)
            .Build();
        await _audiobookFileRepository.AddAsync(tracked);

        var result = await ScanAsync(
            audiobook,
            focused,
            isAuthoritativeScope: false);

        Assert.False(result.ReconciliationPerformed);
        Assert.Empty(result.RemovedFiles);
        Assert.Single(
            await _audiobookFileRepository.GetByAudiobookIdAsync(audiobook.Id));
    }

    [Fact]
    public async Task ScanAsync_ExistingUnattributedLegacyPath_IsNotClaimed()
    {
        var root = FileService.GetTempDirectory("scan-service-legacy");
        var foreignPath = await FileService.GetFileAsync(
            root,
            "Another Book.m4b",
            "audio");
        var audiobook = await _audiobookRepository.AddAsync(new AudiobookBuilder()
            .WithTitle("Requested Book")
            .WithBasePath(root)
            .WithFilePath(foreignPath)
            .Build());

        var result = await ScanAsync(audiobook, root);

        Assert.Empty(
            await _audiobookFileRepository.GetByAudiobookIdAsync(audiobook.Id));
        Assert.Equal(foreignPath, result.Audiobook.FilePath);
        Assert.Contains(result.Diagnostics, diagnostic =>
            diagnostic.Code == "LegacyPathNotAttributed");
    }

    [Fact]
    public async Task ScanAsync_RootDisappearsAfterDiscovery_PreservesTrackedRows()
    {
        var root = FileService.GetTempDirectory("scan-service-root-disappears");
        var missingPath = Path.Join(root, "Missing Book.m4b");
        var fileSystem = new Mock<IFileSystem>(MockBehavior.Strict);
        fileSystem.SetupSequence(system => system.DirectoryExists(root))
            .Returns(true)
            .Returns(false);
        fileSystem.Setup(system => system.IsReparsePoint(root)).Returns(false);
        fileSystem.Setup(system => system.EnumerateFiles(root)).Returns([]);
        fileSystem.Setup(system => system.EnumerateDirectories(root)).Returns([]);
        _services.AddSingleton(fileSystem.Object);
        Init();
        var audiobook = await _audiobookRepository.AddAsync(new AudiobookBuilder()
            .WithTitle("Missing Book")
            .WithBasePath(root)
            .Build());
        await _audiobookFileRepository.AddAsync(new AudiobookFileBuilder()
            .WithAudiobook(audiobook)
            .WithPath(missingPath)
            .Build());

        await Assert.ThrowsAsync<DirectoryNotFoundException>(() =>
            ScanAsync(audiobook, root));

        Assert.Single(
            await _audiobookFileRepository.GetByAudiobookIdAsync(audiobook.Id));
    }

    [Fact]
    public async Task ScanAsync_ConfiguredAuthorityChangesDuringDiscovery_DoesNotMutate()
    {
        var root = FileService.GetTempDirectory("scan-service-authority-race");
        _ = await FileService.GetFileAsync(root, "Race Book.m4b", "audio");
        await _applicationSettingsRepository.SaveAsync(
            new ApplicationSettingsBuilder()
                .WithOutputPath(FileService.GetTempPath())
                .Build());
        var initialAuthorization = await _provider
            .GetRequiredService<IScanPathAuthorizationService>()
            .AuthorizeAsync(root);
        Assert.True(initialAuthorization.IsAuthorized, initialAuthorization.Error);
        var identity = Assert.IsType<PathIdentitySnapshot>(
            initialAuthorization.Identity);
        var physicalIdentity = Assert.IsType<ScanPathPhysicalIdentity>(
            initialAuthorization.PhysicalIdentity);
        var authorization = new Mock<IScanPathAuthorizationService>(
            MockBehavior.Strict);
        authorization.SetupSequence(service => service.AuthorizeAsync(
                root,
                It.IsAny<CancellationToken>()))
            .ReturnsAsync(ScanPathAuthorizationResult.Authorized(
                root,
                identity,
                physicalIdentity))
            .ReturnsAsync(ScanPathAuthorizationResult.Rejected(
                ScanPathAuthorizationFailure.OutsideConfiguredRoots,
                "root changed"));
        _services.AddSingleton(authorization.Object);
        Init();
        var audiobook = await _audiobookRepository.AddAsync(
            new AudiobookBuilder()
                .WithTitle("Race Book")
                .Build());

        var exception = await Assert.ThrowsAsync<InvalidOperationException>(() =>
            _provider.GetRequiredService<IAudiobookScanService>()
                .ScanAsync(new AudiobookScanCommand(
                    audiobook.Id,
                    root,
                    identity)));

        Assert.Contains("root changed", exception.Message);
        Assert.Empty(
            await _audiobookFileRepository.GetByAudiobookIdAsync(audiobook.Id));
        var persisted = Assert.IsType<Audiobook>(
            await _audiobookRepository.GetByIdSnapshotAsync(audiobook.Id));
        Assert.Null(persisted.BasePath);
    }

    [Fact]
    public async Task ScanAsync_PersistedPhysicalAuthorityChanges_DoesNotBlockCurrentPathScan()
    {
        var root = FileService.GetTempDirectory("scan-service-physical-authority-race");
        _ = await FileService.GetFileAsync(root, "Physical Race Book.m4b", "audio");
        await _applicationSettingsRepository.SaveAsync(
            new ApplicationSettingsBuilder()
                .WithOutputPath(FileService.GetTempPath())
                .Build());
        var initialAuthorization = await _provider
            .GetRequiredService<IScanPathAuthorizationService>()
            .AuthorizeAsync(root);
        Assert.True(initialAuthorization.IsAuthorized, initialAuthorization.Error);
        var identity = Assert.IsType<PathIdentitySnapshot>(
            initialAuthorization.Identity);
        var originalPhysical = Assert.IsType<ScanPathPhysicalIdentity>(
            initialAuthorization.PhysicalIdentity);
        var replacementPhysical = originalPhysical with
        {
            ScanRootObjectIdentity =
                $"replacement:{originalPhysical.ScanRootObjectIdentity}"
        };
        var authorization = new Mock<IScanPathAuthorizationService>(
            MockBehavior.Strict);
        authorization.Setup(service => service.AuthorizeAsync(
                root,
                It.IsAny<CancellationToken>()))
            .ReturnsAsync(ScanPathAuthorizationResult.Authorized(
                root,
                identity,
                replacementPhysical));
        _services.AddSingleton(authorization.Object);
        Init();
        var audiobook = await _audiobookRepository.AddAsync(
            new AudiobookBuilder()
                .WithTitle("Physical Race Book")
                .Build());

        var result = await _provider.GetRequiredService<IAudiobookScanService>()
            .ScanAsync(new AudiobookScanCommand(
                audiobook.Id,
                root,
                identity));

        Assert.Single(result.AttributedFiles);
        Assert.Single(
            await _audiobookFileRepository.GetByAudiobookIdAsync(audiobook.Id));
        var persisted = Assert.IsType<Audiobook>(
            await _audiobookRepository.GetByIdSnapshotAsync(audiobook.Id));
        Assert.Equal(root, persisted.BasePath);
    }

    [Fact]
    public async Task ScanAsync_RootReplacedAndRestoredDuringEnumeration_DoesNotMutate()
    {
        var parent = FileService.GetTempDirectory(
            "scan-service-root-aba-parent");
        var root = Path.Join(parent, "library");
        var displaced = Path.Join(parent, "library-displaced");
        Directory.CreateDirectory(root);
        var hostSemantics = FileSystemPathSemantics.CurrentHostDefault;
        await AddAuthorizedRootAsync(
            root,
            caseSensitivityMode: hostSemantics.CaseSensitivity
                == FileSystemCaseSensitivity.Sensitive
                    ? FileSystemCaseSensitivityMode.Sensitive
                    : FileSystemCaseSensitivityMode.Insensitive);
        var missingPath = Path.Join(root, "Missing Book.m4b");
        await _applicationSettingsRepository.SaveAsync(
            new ApplicationSettingsBuilder()
                .WithOutputPath(root)
                .Build());
        var authorization = await _provider
            .GetRequiredService<IScanPathAuthorizationService>()
            .AuthorizeAsync(root);
        Assert.True(authorization.IsAuthorized, authorization.Error);
        var stableAuthorization = new Mock<IScanPathAuthorizationService>(
            MockBehavior.Strict);
        stableAuthorization.Setup(service => service.AuthorizeAsync(
                root,
                It.IsAny<CancellationToken>()))
            .ReturnsAsync(authorization);
        var fileSystem = new Mock<IFileSystem>(MockBehavior.Strict);
        fileSystem.Setup(system => system.DirectoryExists(root)).Returns(true);
        fileSystem.Setup(system => system.IsReparsePoint(It.IsAny<string>()))
            .Returns(false);
        fileSystem.Setup(system => system.EnumerateFiles(root))
            .Returns(() =>
            {
                Directory.Move(root, displaced);
                try
                {
                    Directory.CreateDirectory(root);
                    File.WriteAllText(
                        Path.Join(root, "Missing Book.m4b"),
                        "replacement audio");
                    return Directory.EnumerateFiles(root).ToArray();
                }
                finally
                {
                    if (Directory.Exists(root))
                    {
                        Directory.Delete(root, recursive: true);
                    }

                    Directory.Move(displaced, root);
                }
            });
        fileSystem.Setup(system => system.EnumerateDirectories(root))
            .Returns([]);
        _services.AddSingleton(stableAuthorization.Object);
        _services.AddSingleton(fileSystem.Object);
        Init();
        var audiobook = await _audiobookRepository.AddAsync(
            new AudiobookBuilder()
                .WithTitle("Missing Book")
                .WithBasePath(root)
                .Build());
        await _audiobookFileRepository.AddAsync(
            new AudiobookFileBuilder()
                .WithAudiobook(audiobook)
                .WithPath(missingPath)
                .Build());

        var pathIdentity = Assert.IsType<PathIdentitySnapshot>(
            authorization.Identity);
        var physicalIdentity = Assert.IsType<ScanPathPhysicalIdentity>(
            authorization.PhysicalIdentity);
        var result = await _provider
            .GetRequiredService<IAudiobookScanService>()
            .ScanAsync(new AudiobookScanCommand(
                audiobook.Id,
                root,
                pathIdentity));

        Assert.False(result.IsComplete);
        Assert.False(result.ReconciliationPerformed);
        Assert.Empty(result.AttributedFiles);
        Assert.Empty(result.RemovedFiles);
        Assert.Contains(result.Diagnostics, diagnostic =>
            diagnostic.Code == "ReconciliationSkippedIncompleteScan");
        Assert.Single(
            await _audiobookFileRepository.GetByAudiobookIdAsync(audiobook.Id));
        Assert.False(File.Exists(missingPath));
    }

    [Fact]
    public async Task ScanAsync_ExistingBookDirectoryWithNestedAudio_PreservesPlacement()
    {
        var root = FileService.GetTempDirectory("scan-service-nested-placement");
        var bookDirectory = Path.Join(root, "Author", "Book");
        var nested = Path.Join(bookDirectory, "Chapters B012345678", "MP3");
        Directory.CreateDirectory(nested);
        var path = await FileService.GetFileAsync(nested, "Book.m4b", "audio");
        var seed = new AudiobookBuilder()
            .WithTitle("Book").WithAuthor("Author").WithBasePath(bookDirectory).Build();
        seed.Asin = "B012345678";
        var audiobook = await _audiobookRepository.AddAsync(seed);

        var result = await ScanAsync(audiobook, root);
        Assert.Equal(bookDirectory, result.BasePath);
        Assert.Equal(bookDirectory, result.Audiobook.BasePath);
        Assert.Contains(result.Diagnostics, item => item.Code == "ExistingBasePathPreserved");
        Assert.Equal(path, Assert.Single(await _audiobookFileRepository.GetByAudiobookIdAsync(audiobook.Id)).Path);
    }

    [Fact]
    public async Task ScanAsync_MissingPlacementWithTrackedFiles_RecoversOnlyConsistentDirectory()
    {
        var root = FileService.GetTempDirectory("scan-legacy-placement");
        var bookDirectory = Path.Join(root, "Author", "Legacy Book");
        Directory.CreateDirectory(bookDirectory);
        var path = await FileService.GetFileAsync(bookDirectory, "Legacy Book.m4b", "audio");
        var audiobook = await _audiobookRepository.AddAsync(new AudiobookBuilder()
            .WithTitle("Legacy Book").WithAuthor("Author").Build());
        await _audiobookFileRepository.AddAsync(new AudiobookFileBuilder()
            .WithAudiobook(audiobook).WithPath(path).Build());
        var result = await ScanAsync(audiobook, root);
        Assert.Equal(bookDirectory, result.BasePath);
        Assert.Equal(bookDirectory, (await _audiobookRepository.GetByIdSnapshotAsync(audiobook.Id))!.BasePath);
        Assert.Equal(path, Assert.Single(await _audiobookFileRepository.GetByAudiobookIdAsync(audiobook.Id)).Path);
    }

    [Fact]
    public async Task ScanAsync_MissingPlacementWithConflictingTrackedFile_DoesNotInitialize()
    {
        var root = FileService.GetTempDirectory("scan-legacy-conflict");
        var bookDirectory = Path.Join(root, "Author", "Legacy Book B012345678");
        Directory.CreateDirectory(bookDirectory);
        _ = await FileService.GetFileAsync(bookDirectory, "Legacy Book.m4b", "audio");
        var other = FileService.GetTempDirectory("scan-legacy-outside");
        var oldPath = await FileService.GetFileAsync(other, "Original.m4b", "original");
        var seed = new AudiobookBuilder().WithTitle("Legacy Book").WithAuthor("Author").Build();
        seed.Asin = "B012345678";
        var audiobook = await _audiobookRepository.AddAsync(seed);
        await _audiobookFileRepository.AddAsync(new AudiobookFileBuilder()
            .WithAudiobook(audiobook).WithPath(oldPath).Build());

        var result = await ScanAsync(audiobook, root);
        Assert.Null(result.BasePath);
        Assert.Contains(result.Diagnostics, diagnostic => diagnostic.Code == "LegacyPlacementRepairRequired");
        Assert.Null((await _audiobookRepository.GetByIdSnapshotAsync(audiobook.Id))!.BasePath);
        Assert.Equal(oldPath, Assert.Single(await _audiobookFileRepository.GetByAudiobookIdAsync(audiobook.Id)).Path);
        Assert.Equal("original", await File.ReadAllTextAsync(oldPath));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ScanAsync_CancelledClaim_PreservesPlacementOnlyWhenClaimCommitted(bool committed)
    {
        var root = FileService.GetTempDirectory("scan-cancelled-placement");
        var directory = Path.Join(root, "Author", "New Book");
        Directory.CreateDirectory(directory);
        var path = await FileService.GetFileAsync(directory, "New Book.m4b", "audio");
        using var cancellation = new CancellationTokenSource();
        var fileService = new Mock<IAudiobookFileService>(MockBehavior.Strict);
        fileService.Setup(service => service.ClaimScannedFileWithInitialPlacementAsync(
                It.IsAny<Audiobook>(), It.IsAny<IAudiobookFileRegistrationLease>(),
                It.IsAny<string>(), It.IsAny<string>(), It.IsAny<CancellationToken>()))
            .Returns(async (Audiobook owner, IAudiobookFileRegistrationLease lease, string planned, string _, CancellationToken _) =>
            {
                Assert.Null((await _audiobookRepository.GetByIdSnapshotAsync(owner.Id))!.BasePath);
                if (committed)
                {
                    // Model the single transaction's successful outcome before
                    // cancellation is observed by the caller.
                    var trackedOwner = (await _audiobookRepository.GetByIdAsync(owner.Id))!;
                    await _audiobookFileRepository.AddAsync(new AudiobookFileBuilder()
                        .WithAudiobook(trackedOwner).WithPath(lease.PublicPath).Build());
                    Assert.True(await _audiobookRepository.TryUpdateBasePathAsync(owner.Id, null, planned));
                }
                cancellation.Cancel();
                throw new OperationCanceledException(cancellation.Token);
            });
        _services.AddSingleton(fileService.Object);
        Init();
        var audiobook = await _audiobookRepository.AddAsync(new AudiobookBuilder()
            .WithTitle("New Book").WithAuthor("Author").Build());
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() =>
            ScanAsync(audiobook, root, cancellationToken: cancellation.Token));
        Assert.Equal(committed ? directory : null,
            (await _audiobookRepository.GetByIdSnapshotAsync(audiobook.Id))!.BasePath);
        var files = await _audiobookFileRepository.GetByAudiobookIdAsync(audiobook.Id);
        if (committed) Assert.Equal(path, Assert.Single(files).Path);
        else Assert.Empty(files);
        Assert.Equal("audio", await File.ReadAllTextAsync(path));
    }

    [Theory]
    [InlineData(1)]
    [InlineData(2)]
    public async Task ScanAsync_InitialClaimTransactionFails_RetryCommitsOwnershipAndPlacementTogether(int count)
    {
        await InitWithSqliteDatabaseAsync();
        var root = FileService.GetTempDirectory("atomic-scan-claim");
        var directory = Path.Join(root, "Author", "New Book");
        Directory.CreateDirectory(directory);
        var path = await FileService.GetFileAsync(directory, "New Book.m4b", "audio");
        var paths = new List<string> { path };
        if (count == 2)
            paths.Add(await FileService.GetFileAsync(directory, "New Book 02.m4b", "second audio"));
        var audiobook = await _audiobookRepository.AddAsync(new AudiobookBuilder()
            .WithTitle("New Book").WithAuthor("Author").Build());
        var factory = _provider.GetRequiredService<IDbContextFactory<ListenArrDbContext>>();
        await using (var db = await factory.CreateDbContextAsync())
            await db.Database.ExecuteSqlRawAsync(
                "CREATE TRIGGER reject_initial_claim BEFORE INSERT ON AudiobookFiles BEGIN SELECT RAISE(ABORT, 'injected claim failure'); END;");

        var failed = await ScanAsync(audiobook, root);
        Assert.Null(failed.BasePath);
        Assert.Contains(failed.Diagnostics, diagnostic => diagnostic.Code == "InitialPlacementNotCommitted");
        await using (var db = await factory.CreateDbContextAsync())
        {
            Assert.Null((await db.Audiobooks.AsNoTracking().SingleAsync(b => b.Id == audiobook.Id)).BasePath);
            Assert.Empty(await db.AudiobookFiles.AsNoTracking().Where(f => f.AudiobookId == audiobook.Id).ToListAsync());
            await db.Database.ExecuteSqlRawAsync("DROP TRIGGER reject_initial_claim;");
        }
        // The scan worker creates a new DI scope for each job. Retry with
        // fresh services rather than reusing the failed request's EF context.
        using var retryScope = _provider.CreateScope();
        var authorization = await retryScope.ServiceProvider.GetRequiredService<IScanPathAuthorizationService>()
            .AuthorizeAsync(root);
        Assert.True(authorization.IsAuthorized, authorization.Error);
        var retried = await retryScope.ServiceProvider.GetRequiredService<IAudiobookScanService>()
            .ScanAsync(new AudiobookScanCommand(audiobook.Id, root, authorization.Identity!.Value));
        Assert.Equal(directory, retried.BasePath);
        await using var verification = await factory.CreateDbContextAsync();
        Assert.Equal(directory, (await verification.Audiobooks.AsNoTracking().SingleAsync(b => b.Id == audiobook.Id)).BasePath);
        Assert.Equal(paths.OrderBy(p => p), (await verification.AudiobookFiles.AsNoTracking()
            .Where(f => f.AudiobookId == audiobook.Id).Select(f => f.Path).ToListAsync()).OrderBy(p => p));
        Assert.Equal("audio", await File.ReadAllTextAsync(path));
    }

    [Fact]
    public async Task ScanAsync_FirstCandidateClaimRejected_CanCommitLaterCandidateInSameScan()
    {
        await InitWithSqliteDatabaseAsync();
        var root = FileService.GetTempDirectory("atomic-scan-next-candidate");
        var directory = Path.Join(root, "Author", "New Book");
        Directory.CreateDirectory(directory);
        var rejected = await FileService.GetFileAsync(directory, "01.m4b", "first");
        var accepted = await FileService.GetFileAsync(directory, "02.m4b", "second");
        var audiobook = await _audiobookRepository.AddAsync(new AudiobookBuilder()
            .WithTitle("New Book").WithAuthor("Author").Build());
        var factory = _provider.GetRequiredService<IDbContextFactory<ListenArrDbContext>>();
        await using (var db = await factory.CreateDbContextAsync())
            await db.Database.ExecuteSqlRawAsync(
                "CREATE TRIGGER reject_first_claim BEFORE INSERT ON AudiobookFiles WHEN NEW.Path LIKE '%01.m4b' BEGIN SELECT RAISE(ABORT, 'injected candidate failure'); END;");
        var result = await ScanAsync(audiobook, root);
        Assert.Contains(rejected, result.AttributedFiles);
        Assert.Contains(accepted, result.AttributedFiles);
        Assert.Equal(directory, result.BasePath);
        await using var verification = await factory.CreateDbContextAsync();
        Assert.Equal(directory, (await verification.Audiobooks.AsNoTracking().SingleAsync(b => b.Id == audiobook.Id)).BasePath);
        Assert.Equal(accepted, Assert.Single(await verification.AudiobookFiles.AsNoTracking()
            .Where(f => f.AudiobookId == audiobook.Id).ToListAsync()).Path);
        Assert.Equal("first", await File.ReadAllTextAsync(rejected));
        Assert.Equal("second", await File.ReadAllTextAsync(accepted));
    }

    [Fact]
    public async Task ScanAsync_NewClaimFails_WithOnlyMissingLegacyRow_DoesNotCommitBasePath()
    {
        var root = FileService.GetTempDirectory(
            "scan-service-failed-claim-basepath");
        var bookDirectory = Path.Join(root, "Author", "New Book");
        Directory.CreateDirectory(bookDirectory);
        _ = await FileService.GetFileAsync(
            bookDirectory,
            "New Book.m4b",
            "audio");
        var fileService = new Mock<IAudiobookFileService>(
            MockBehavior.Strict);
        fileService.Setup(service => service.ClaimScannedFileWithInitialPlacementAsync(
                It.IsAny<Audiobook>(),
                It.IsAny<IAudiobookFileRegistrationLease>(),
                It.IsAny<string>(),
                It.IsAny<string>(),
                It.IsAny<CancellationToken>()))
            .ReturnsAsync(false);
        _services.AddSingleton(fileService.Object);
        Init();
        var audiobook = await _audiobookRepository.AddAsync(
            new AudiobookBuilder()
                .WithTitle("New Book")
                .WithAuthor("Author")
                .Build());
        await _audiobookFileRepository.AddAsync(
            new AudiobookFileBuilder()
                .WithAudiobook(audiobook)
                .WithPath(Path.Join(bookDirectory, "missing.m4b"))
                .Build());

        var result = await ScanAsync(audiobook, root);

        Assert.Null(result.Audiobook.BasePath);
        Assert.Null(result.BasePath);
        Assert.Null((await _audiobookRepository.GetByIdSnapshotAsync(audiobook.Id))!.BasePath);
        Assert.Contains(result.Diagnostics, diagnostic =>
            diagnostic.Code == "InitialPlacementNotCommitted");
        fileService.Verify(service => service.ClaimScannedFileWithInitialPlacementAsync(
            It.Is<Audiobook>(candidate => candidate.Id == audiobook.Id),
            It.IsAny<IAudiobookFileRegistrationLease>(),
            It.IsAny<string>(),
            It.IsAny<string>(),
            It.IsAny<CancellationToken>()), Times.Once);
    }

    [Fact]
    public async Task ScanAsync_HistoryFailureAfterVerifiedRemoval_DoesNotReverseSuccess()
    {
        var root = FileService.GetTempDirectory(
            "scan-service-history-failure");
        var missingPath = Path.Join(root, "Book", "missing.m4b");
        var history = new Mock<IHistoryRepository>(MockBehavior.Strict);
        history.Setup(repository => repository.AddAsync(
                It.IsAny<History>(),
                CancellationToken.None))
            .ThrowsAsync(new IOException("simulated history failure"));
        _services.AddSingleton(history.Object);
        Init();
        var audiobook = await _audiobookRepository.AddAsync(
            new AudiobookBuilder()
                .WithTitle("Book")
                .WithBasePath(root)
                .Build());
        var tracked = await _audiobookFileRepository.AddAsync(
            new AudiobookFileBuilder()
                .WithAudiobook(audiobook)
                .WithPath(missingPath)
                .Build());

        var result = await ScanAsync(audiobook, root);

        Assert.Contains(result.RemovedFiles, removed =>
            removed.Id == tracked.Id);
        Assert.Empty(await _audiobookFileRepository
            .GetByAudiobookIdAsync(audiobook.Id));
        history.Verify(repository => repository.AddAsync(
            It.Is<History>(entry =>
                entry.AudiobookId == audiobook.Id
                && entry.EventType == "File Removed"),
            CancellationToken.None), Times.Once);
    }

    [Fact]
    public async Task ScanAsync_IncompleteEnumeration_PreservesMissingTrackedRows()
    {
        var root = FileService.GetTempDirectory("scan-service-incomplete");
        var failingDirectory = Path.Join(root, "Book");
        Directory.CreateDirectory(failingDirectory);
        var missingPath = Path.Join(failingDirectory, "Missing Book.m4b");
        var fileSystem = new Mock<IFileSystem>(MockBehavior.Strict);
        fileSystem.Setup(system => system.DirectoryExists(root)).Returns(true);
        fileSystem.Setup(system => system.IsReparsePoint(It.IsAny<string>())).Returns(false);
        fileSystem.Setup(system => system.EnumerateFiles(root)).Returns([]);
        fileSystem.Setup(system => system.EnumerateDirectories(root))
            .Returns([failingDirectory]);
        fileSystem.Setup(system => system.EnumerateFiles(failingDirectory))
            .Throws(new UnauthorizedAccessException("denied"));
        _services.AddSingleton(fileSystem.Object);
        Init();
        var audiobook = await _audiobookRepository.AddAsync(new AudiobookBuilder()
            .WithTitle("Missing Book")
            .WithBasePath(root)
            .Build());
        var tracked = new AudiobookFileBuilder()
            .WithAudiobook(audiobook)
            .WithPath(missingPath)
            .Build();
        await _audiobookFileRepository.AddAsync(tracked);

        var result = await ScanAsync(audiobook, root);

        Assert.False(result.IsComplete);
        Assert.False(result.ReconciliationPerformed);
        Assert.Empty(result.RemovedFiles);
        Assert.Single(
            await _audiobookFileRepository.GetByAudiobookIdAsync(audiobook.Id));
        Assert.Contains(result.Diagnostics, diagnostic =>
            diagnostic.Code == "ReconciliationSkippedIncompleteScan");
    }

    [LinuxFact]
    public async Task ScanAsync_AudioNamedPipe_IsSkippedAndBlocksAbsenceReconciliation()
    {
        var root = FileService.GetTempDirectory("scan-service-named-pipe");
        var pipePath = Path.Join(root, "Book.m4b");
        var missingPath = Path.Join(root, "missing.m4b");
        var startInfo = new ProcessStartInfo("mkfifo")
        {
            UseShellExecute = false,
            RedirectStandardError = true
        };
        startInfo.ArgumentList.Add(pipePath);
        using (var process = Process.Start(startInfo)
            ?? throw new InvalidOperationException("Could not start mkfifo."))
        {
            await process.WaitForExitAsync();
            Assert.Equal(0, process.ExitCode);
        }

        var audiobook = await _audiobookRepository.AddAsync(
            new AudiobookBuilder()
                .WithTitle("Book")
                .WithBasePath(root)
                .Build());
        var missing = await _audiobookFileRepository.AddAsync(
            new AudiobookFileBuilder()
                .WithAudiobook(audiobook)
                .WithPath(missingPath)
                .Build());

        var result = await ScanAsync(audiobook, root);

        Assert.Equal(0, result.CreatedCount);
        Assert.False(result.ReconciliationPerformed);
        Assert.DoesNotContain(pipePath, result.AttributedFiles);
        Assert.Contains(
            await _audiobookFileRepository.GetByAudiobookIdAsync(audiobook.Id),
            file => file.Id == missing.Id);
        Assert.Contains(result.Diagnostics, diagnostic =>
            diagnostic.Code == "LinkSkipped"
            && diagnostic.Path == pipePath
            && diagnostic.Message.Contains(
                "Non-regular files",
                StringComparison.Ordinal));
    }

    [LinuxFact]
    public async Task ScanAsync_PinnedPathOnly_ClaimsVisiblePathAndReconcilesMissingPath()
    {
        var root = FileService.GetTempDirectory("scan-service-limited-storage");
        var bookDirectory = Path.Join(root, "Author", "Book");
        Directory.CreateDirectory(bookDirectory);
        var visiblePath = await FileService.GetFileAsync(
            bookDirectory,
            "Book.m4b",
            "audio");
        var missingPath = Path.Join(bookDirectory, "missing.m4b");
        var semantics = FileSystemPathSemantics.CurrentHostDefault;
        var pathIdentity = new PathIdentitySnapshot(
            semantics.Syntax,
            semantics.CaseSensitivity,
            semantics.CaseSensitivity == FileSystemCaseSensitivity.Sensitive
                ? FileSystemCaseSensitivityMode.Sensitive
                : FileSystemCaseSensitivityMode.Insensitive,
            root);
        var physicalIdentity = ScanPathPhysicalIdentity.PinnedPathOnly();
        var authorization = new Mock<IScanPathAuthorizationService>(MockBehavior.Strict);
        authorization
            .Setup(service => service.AuthorizeAsync(
                root,
                It.IsAny<CancellationToken>()))
            .ReturnsAsync(ScanPathAuthorizationResult.Authorized(
                root,
                pathIdentity,
                physicalIdentity));
        _services.AddSingleton(authorization.Object);
        Init();
        var settings = await _applicationSettingsRepository.GetAsync()
            ?? await _applicationSettingsRepository.InitializeIfMissingAsync(
                new ApplicationSettingsBuilder().Build());
        settings.OutputPath = root;
        await _applicationSettingsRepository.SaveAsync(settings);
        var audiobook = await _audiobookRepository.AddAsync(
            new AudiobookBuilder()
                .WithTitle("Book")
                .WithAuthor("Author")
                .WithBasePath(root)
                .Build());
        var missing = await _audiobookFileRepository.AddAsync(
            new AudiobookFileBuilder()
                .WithAudiobook(audiobook)
                .WithPath(missingPath)
                .Build());

        var result = await _provider.GetRequiredService<IAudiobookScanService>()
            .ScanAsync(new AudiobookScanCommand(
                audiobook.Id,
                root,
                pathIdentity));

        var tracked = await _audiobookFileRepository.GetByAudiobookIdAsync(audiobook.Id);
        Assert.DoesNotContain(tracked, file => file.Id == missing.Id);
        var visible = Assert.Single(tracked, file => file.Path == visiblePath);
        Assert.Null(visible.PhysicalObjectIdentity);
        Assert.True(result.ReconciliationPerformed);
        Assert.Contains(result.RemovedFiles, file => file.Id == missing.Id);
        Assert.DoesNotContain(result.Diagnostics, diagnostic =>
            diagnostic.Code == "WeakStorageMissingFilesRequireConfirmation"
            || diagnostic.Code == "MetadataEnrichmentSkippedLimitedStorage");
        Assert.Empty(await _provider
            .GetRequiredService<IWeakStorageScanCandidateStore>()
            .GetPendingAsync(audiobook.Id));
        authorization.VerifyAll();
    }

    [Fact]
    public async Task RegisterExistingFileAsync_DurableStorage_ClaimsPathWithoutPhysicalAuthority()
    {
        var root = FileService.GetTempDirectory("register-existing-durable-root");
        var bookDirectory = Path.Join(root, "Author", "Book");
        Directory.CreateDirectory(bookDirectory);
        var filePath = await FileService.GetFileAsync(
            bookDirectory,
            "Book.m4b",
            "audio");
        var hostSemantics = FileSystemPathSemantics.CurrentHostDefault;
        await AddAuthorizedRootAsync(
            root,
            caseSensitivityMode: hostSemantics.CaseSensitivity
                == FileSystemCaseSensitivity.Sensitive
                    ? FileSystemCaseSensitivityMode.Sensitive
                    : FileSystemCaseSensitivityMode.Insensitive);
        var audiobook = await _audiobookRepository.AddAsync(
            new AudiobookBuilder()
                .WithTitle("Book")
                .WithAuthor("Author")
                .WithBasePath(bookDirectory)
                .Build());

        var registered = await _provider
            .GetRequiredService<IAudiobookScanService>()
            .RegisterExistingFileAsync(
                audiobook.Id,
                bookDirectory,
                filePath,
                cancellationToken: CancellationToken.None);

        Assert.True(registered);
        var tracked = Assert.Single(
            await _audiobookFileRepository.GetByAudiobookIdAsync(audiobook.Id));
        Assert.Equal(filePath, tracked.Path);
        Assert.Null(tracked.PhysicalObjectIdentity);
        Assert.Equal("manual-import", tracked.Source);
    }

    [LinuxFact]
    public async Task RegisterExistingFileAsync_PinnedPathOnly_ClaimsVisibleFileWithoutPhysicalIdentity()
    {
        var root = FileService.GetTempDirectory("register-existing-limited-root");
        var bookDirectory = Path.Join(root, "Author", "Book");
        Directory.CreateDirectory(bookDirectory);
        var filePath = await FileService.GetFileAsync(
            bookDirectory,
            "Book.m4b",
            "audio");
        var semantics = FileSystemPathSemantics.CurrentHostDefault;
        var pathIdentity = new PathIdentitySnapshot(
            semantics.Syntax,
            semantics.CaseSensitivity,
            semantics.CaseSensitivity == FileSystemCaseSensitivity.Sensitive
                ? FileSystemCaseSensitivityMode.Sensitive
                : FileSystemCaseSensitivityMode.Insensitive,
            root);
        var authorization = new Mock<IScanPathAuthorizationService>(MockBehavior.Strict);
        authorization
            .Setup(service => service.AuthorizeAsync(
                bookDirectory,
                It.IsAny<CancellationToken>()))
            .ReturnsAsync(ScanPathAuthorizationResult.Authorized(
                bookDirectory,
                pathIdentity,
                ScanPathPhysicalIdentity.PinnedPathOnly()));
        _services.AddSingleton(authorization.Object);
        Init();
        var audiobook = await _audiobookRepository.AddAsync(
            new AudiobookBuilder()
                .WithTitle("Book")
                .WithAuthor("Author")
                .WithBasePath(bookDirectory)
                .Build());

        var registered = await _provider
            .GetRequiredService<IAudiobookScanService>()
            .RegisterExistingFileAsync(
                audiobook.Id,
                bookDirectory,
                filePath,
                cancellationToken: CancellationToken.None);

        Assert.True(registered);
        var tracked = Assert.Single(
            await _audiobookFileRepository.GetByAudiobookIdAsync(audiobook.Id));
        Assert.Equal(filePath, tracked.Path);
        Assert.Null(tracked.PhysicalObjectIdentity);
        authorization.Verify(
            service => service.AuthorizeAsync(
                bookDirectory,
                It.IsAny<CancellationToken>()),
            Times.AtLeast(2));
    }

    [LinuxFact]
    public async Task RegisterExistingFileAsync_PinnedPathOnly_UnresolvedExistingPathOwnership_FailsClosed()
    {
        var root = FileService.GetTempDirectory("register-existing-limited-unresolved-owner");
        var bookDirectory = Path.Join(root, "Author", "Book");
        Directory.CreateDirectory(bookDirectory);
        var filePath = await FileService.GetFileAsync(
            bookDirectory,
            "Book.m4b",
            "audio");
        var semantics = FileSystemPathSemantics.CurrentHostDefault;
        var pathIdentity = new PathIdentitySnapshot(
            semantics.Syntax,
            semantics.CaseSensitivity,
            semantics.CaseSensitivity == FileSystemCaseSensitivity.Sensitive
                ? FileSystemCaseSensitivityMode.Sensitive
                : FileSystemCaseSensitivityMode.Insensitive,
            root);
        var authorization = new Mock<IScanPathAuthorizationService>(MockBehavior.Strict);
        authorization
            .Setup(service => service.AuthorizeAsync(
                bookDirectory,
                It.IsAny<CancellationToken>()))
            .ReturnsAsync(ScanPathAuthorizationResult.Authorized(
                bookDirectory,
                pathIdentity,
                ScanPathPhysicalIdentity.PinnedPathOnly()));
        _services.AddSingleton(authorization.Object);
        Init();
        var audiobook = await _audiobookRepository.AddAsync(
            new AudiobookBuilder()
                .WithTitle("Book")
                .WithAuthor("Author")
                .WithBasePath(bookDirectory)
                .Build());
        var unresolved = await _audiobookFileRepository.AddAsync(
            new AudiobookFileBuilder()
                .WithAudiobook(audiobook)
                .WithPath(filePath)
                .Build());

        var registered = await _provider
            .GetRequiredService<IAudiobookScanService>()
            .RegisterExistingFileAsync(
                audiobook.Id,
                bookDirectory,
                filePath,
                cancellationToken: CancellationToken.None);

        Assert.False(registered);
        var persisted = Assert.Single(
            await _audiobookFileRepository.GetByAudiobookIdAsync(audiobook.Id));
        Assert.Equal(unresolved.Id, persisted.Id);
        Assert.Equal(PathIdentityState.Unavailable, persisted.PathIdentityState);
        Assert.Null(persisted.PathOwnershipKey);
        authorization.VerifyAll();
    }

    [LinuxFact]
    public async Task RegisterExistingFileAsync_PinnedPathOnly_DoesNotDowngradeExistingDurableOwnership()
    {
        var root = FileService.GetTempDirectory("register-existing-limited-durable-owner");
        var bookDirectory = Path.Join(root, "Author", "Book");
        Directory.CreateDirectory(bookDirectory);
        var filePath = await FileService.GetFileAsync(
            bookDirectory,
            "Book.m4b",
            "audio");
        var semantics = FileSystemPathSemantics.CurrentHostDefault;
        var pathIdentity = new PathIdentitySnapshot(
            semantics.Syntax,
            semantics.CaseSensitivity,
            semantics.CaseSensitivity == FileSystemCaseSensitivity.Sensitive
                ? FileSystemCaseSensitivityMode.Sensitive
                : FileSystemCaseSensitivityMode.Insensitive,
            root);
        var authorization = new Mock<IScanPathAuthorizationService>(MockBehavior.Strict);
        authorization
            .Setup(service => service.AuthorizeAsync(
                bookDirectory,
                It.IsAny<CancellationToken>()))
            .ReturnsAsync(ScanPathAuthorizationResult.Authorized(
                bookDirectory,
                pathIdentity,
                ScanPathPhysicalIdentity.PinnedPathOnly()));
        _services.AddSingleton(authorization.Object);
        Init();
        var audiobook = await _audiobookRepository.AddAsync(
            new AudiobookBuilder()
                .WithTitle("Book")
                .WithAuthor("Author")
                .WithBasePath(bookDirectory)
                .Build());
        var existing = new AudiobookFileBuilder()
            .WithAudiobook(audiobook)
            .WithPath(filePath)
            .Build();
        existing.ApplyPhysicalObjectIdentity(
            "persisted-durable-generation",
            DateTime.UtcNow);
        existing = await _audiobookFileRepository.AddAsync(existing);

        var registered = await _provider
            .GetRequiredService<IAudiobookScanService>()
            .RegisterExistingFileAsync(
                audiobook.Id,
                bookDirectory,
                filePath,
                cancellationToken: CancellationToken.None);

        Assert.False(registered);
        var persisted = Assert.Single(
            await _audiobookFileRepository.GetByAudiobookIdAsync(audiobook.Id));
        Assert.Equal(existing.Id, persisted.Id);
        Assert.Equal(
            "persisted-durable-generation",
            persisted.PhysicalObjectIdentity);
        authorization.VerifyAll();
    }

    [LinuxFact]
    public async Task RegisterExistingFileAsync_PinnedPathOnly_PublicationReplacedDuringMetadataRead_DoesNotClaimReplacement()
    {
        var root = FileService.GetTempDirectory("register-existing-limited-replacement");
        var bookDirectory = Path.Join(root, "Author", "Book");
        Directory.CreateDirectory(bookDirectory);
        var candidate = await FileService.GetFileAsync(
            bookDirectory,
            "Book.m4b",
            "original-generation");
        var displaced = Path.Join(bookDirectory, "original-generation.displaced");
        var semantics = FileSystemPathSemantics.CurrentHostDefault;
        var pathIdentity = new PathIdentitySnapshot(
            semantics.Syntax,
            semantics.CaseSensitivity,
            semantics.CaseSensitivity == FileSystemCaseSensitivity.Sensitive
                ? FileSystemCaseSensitivityMode.Sensitive
                : FileSystemCaseSensitivityMode.Insensitive,
            root);
        var authorization = new Mock<IScanPathAuthorizationService>(MockBehavior.Strict);
        authorization
            .Setup(service => service.AuthorizeAsync(
                bookDirectory,
                It.IsAny<CancellationToken>()))
            .ReturnsAsync(ScanPathAuthorizationResult.Authorized(
                bookDirectory,
                pathIdentity,
                ScanPathPhysicalIdentity.PinnedPathOnly()));
        var metadata = new Mock<IMetadataService>(MockBehavior.Strict);
        metadata.Setup(service => service.ExtractFileMetadataAsync(
                It.IsAny<MetadataFileSource>()))
            .Returns<MetadataFileSource>(async source =>
            {
                File.Move(candidate, displaced);
                await File.WriteAllTextAsync(candidate, "replacement-generation");
                var observed = await File.ReadAllTextAsync(source.ReadPath);
                return new AudioMetadata
                {
                    Duration = TimeSpan.FromSeconds(1),
                    Format = observed
                };
            });
        _services.AddSingleton(authorization.Object);
        _services.AddSingleton<IMetadataService>(metadata.Object);
        Init();
        var audiobook = await _audiobookRepository.AddAsync(
            new AudiobookBuilder()
                .WithTitle("Book")
                .WithAuthor("Author")
                .WithBasePath(bookDirectory)
                .Build());

        var registered = await _provider
            .GetRequiredService<IAudiobookScanService>()
            .RegisterExistingFileAsync(
                audiobook.Id,
                bookDirectory,
                candidate,
                cancellationToken: CancellationToken.None);

        Assert.False(registered);
        Assert.Empty(
            await _audiobookFileRepository.GetByAudiobookIdAsync(audiobook.Id));
        Assert.Equal("original-generation", await File.ReadAllTextAsync(displaced));
        Assert.Equal("replacement-generation", await File.ReadAllTextAsync(candidate));
        metadata.Verify(service => service.ExtractFileMetadataAsync(
            It.Is<MetadataFileSource>(source =>
                source.PublicPath == candidate
                && source.ReadPath != candidate)), Times.Once);
        authorization.VerifyAll();
    }

    [LinuxFact]
    public async Task ScanAsync_PinnedPathOnly_RegularCandidateReplacedByNamedPipe_DoesNotReadOrClaimReplacement()
    {
        var root = FileService.GetTempDirectory("scan-service-limited-fifo-replacement");
        var candidate = await FileService.GetFileAsync(
            root,
            "Requested Book.m4b",
            "original-generation");
        var displaced = Path.Join(root, "original-generation.displaced");
        var semantics = FileSystemPathSemantics.CurrentHostDefault;
        var pathIdentity = new PathIdentitySnapshot(
            semantics.Syntax,
            semantics.CaseSensitivity,
            semantics.CaseSensitivity == FileSystemCaseSensitivity.Sensitive
                ? FileSystemCaseSensitivityMode.Sensitive
                : FileSystemCaseSensitivityMode.Insensitive,
            root);
        var physicalIdentity = ScanPathPhysicalIdentity.PinnedPathOnly();
        var authorization = new Mock<IScanPathAuthorizationService>(MockBehavior.Strict);
        authorization
            .Setup(service => service.AuthorizeAsync(
                root,
                It.IsAny<CancellationToken>()))
            .ReturnsAsync(ScanPathAuthorizationResult.Authorized(
                root,
                pathIdentity,
                physicalIdentity));
        var metadata = new Mock<IMetadataService>(MockBehavior.Strict);
        _services.AddSingleton(authorization.Object);
        _services.AddSingleton(metadata.Object);
        Init();
        var settings = await _applicationSettingsRepository.GetAsync()
            ?? await _applicationSettingsRepository.InitializeIfMissingAsync(
                new ApplicationSettingsBuilder().Build());
        settings.OutputPath = root;
        await _applicationSettingsRepository.SaveAsync(settings);
        var audiobook = await _audiobookRepository.AddAsync(
            new AudiobookBuilder()
                .WithTitle("Requested Book")
                .WithBasePath(root)
                .Build());
        var candidateOpenCount = 0;
        using var hook = ExclusiveDirectoryCreator.PushBeforeOpenParentHook(path =>
        {
            if (!StringComparer.Ordinal.Equals(
                    Path.GetFullPath(path),
                    Path.GetFullPath(candidate)))
            {
                return;
            }

            candidateOpenCount++;
            if (candidateOpenCount != 2)
            {
                return;
            }

            File.Move(candidate, displaced);
            var startInfo = new ProcessStartInfo("mkfifo")
            {
                UseShellExecute = false,
                RedirectStandardError = true
            };
            startInfo.ArgumentList.Add(candidate);
            using var process = Process.Start(startInfo)
                ?? throw new InvalidOperationException("Could not start mkfifo.");
            process.WaitForExit();
            Assert.Equal(0, process.ExitCode);
        });

        var result = await _provider.GetRequiredService<IAudiobookScanService>()
            .ScanAsync(new AudiobookScanCommand(
                audiobook.Id,
                root,
                pathIdentity));

        Assert.Contains(candidate, result.AttributedFiles);
        Assert.Equal(0, result.CreatedCount);
        Assert.Empty(await _audiobookFileRepository.GetByAudiobookIdAsync(audiobook.Id));
        Assert.Equal("original-generation", await File.ReadAllTextAsync(displaced));
        metadata.VerifyNoOtherCalls();
        authorization.VerifyAll();
    }

    [LinuxFact]
    public async Task ScanAsync_PinnedPathOnly_PublicationReplacedDuringMetadataRead_DoesNotClaimReplacement()
    {
        var root = FileService.GetTempDirectory("scan-service-limited-claim-aba");
        var candidate = await FileService.GetFileAsync(
            root,
            "Requested Book.m4b",
            "original-generation");
        var displaced = Path.Join(root, "original-generation.displaced");
        var semantics = FileSystemPathSemantics.CurrentHostDefault;
        var pathIdentity = new PathIdentitySnapshot(
            semantics.Syntax,
            semantics.CaseSensitivity,
            semantics.CaseSensitivity == FileSystemCaseSensitivity.Sensitive
                ? FileSystemCaseSensitivityMode.Sensitive
                : FileSystemCaseSensitivityMode.Insensitive,
            root);
        var physicalIdentity = ScanPathPhysicalIdentity.PinnedPathOnly();
        var authorization = new Mock<IScanPathAuthorizationService>(MockBehavior.Strict);
        authorization
            .Setup(service => service.AuthorizeAsync(
                root,
                It.IsAny<CancellationToken>()))
            .ReturnsAsync(ScanPathAuthorizationResult.Authorized(
                root,
                pathIdentity,
                physicalIdentity));
        var metadata = new Mock<IMetadataService>(MockBehavior.Strict);
        metadata.Setup(service => service.ExtractFileMetadataAsync(
                It.IsAny<MetadataFileSource>()))
            .Returns<MetadataFileSource>(async fileSource =>
            {
                File.Move(candidate, displaced);
                await File.WriteAllTextAsync(candidate, "replacement-generation");
                var observed = await File.ReadAllTextAsync(fileSource.ReadPath);
                return new AudioMetadata
                {
                    Title = "Requested Book",
                    Duration = TimeSpan.FromSeconds(1),
                    Format = observed
                };
            });
        _services.AddSingleton(authorization.Object);
        _services.AddSingleton(metadata.Object);
        Init();
        var settings = await _applicationSettingsRepository.GetAsync()
            ?? await _applicationSettingsRepository.InitializeIfMissingAsync(
                new ApplicationSettingsBuilder().Build());
        settings.OutputPath = root;
        await _applicationSettingsRepository.SaveAsync(settings);
        var audiobook = await _audiobookRepository.AddAsync(
            new AudiobookBuilder()
                .WithTitle("Requested Book")
                .WithBasePath(root)
                .Build());

        var result = await _provider.GetRequiredService<IAudiobookScanService>()
            .ScanAsync(new AudiobookScanCommand(
                audiobook.Id,
                root,
                pathIdentity));

        Assert.Contains(candidate, result.AttributedFiles);
        Assert.Equal(0, result.CreatedCount);
        Assert.Empty(await _audiobookFileRepository.GetByAudiobookIdAsync(audiobook.Id));
        Assert.Equal("replacement-generation", await File.ReadAllTextAsync(candidate));
        Assert.Equal("original-generation", await File.ReadAllTextAsync(displaced));
        metadata.Verify(service => service.ExtractFileMetadataAsync(
            It.Is<MetadataFileSource>(source =>
                source.PublicPath == candidate
                && source.ReadPath != candidate)), Times.Once);
        authorization.VerifyAll();
    }

    private async Task<AudiobookScanResult> ScanAsync(
        Audiobook audiobook,
        string scanRoot,
        bool isAuthoritativeScope = true,
        CancellationToken cancellationToken = default)
    {
        var hostSemantics = FileSystemPathSemantics.CurrentHostDefault;
        await AddAuthorizedRootAsync(
            scanRoot,
            caseSensitivityMode: hostSemantics.CaseSensitivity
                == FileSystemCaseSensitivity.Sensitive
                    ? FileSystemCaseSensitivityMode.Sensitive
                    : FileSystemCaseSensitivityMode.Insensitive);
        var settings = await _applicationSettingsRepository.GetAsync()
            ?? await _applicationSettingsRepository.InitializeIfMissingAsync(
                new ApplicationSettingsBuilder().Build());
        settings.OutputPath = scanRoot;
        await _applicationSettingsRepository.SaveAsync(settings);
        var authorization = await _provider
            .GetRequiredService<IScanPathAuthorizationService>()
            .AuthorizeAsync(scanRoot);
        Assert.True(authorization.IsAuthorized, authorization.Error);
        var pathIdentity = Assert.IsType<PathIdentitySnapshot>(
            authorization.Identity);
        var physicalIdentity = Assert.IsType<ScanPathPhysicalIdentity>(
            authorization.PhysicalIdentity);
        return await _provider.GetRequiredService<IAudiobookScanService>()
            .ScanAsync(new AudiobookScanCommand(
                audiobook.Id,
                scanRoot,
                pathIdentity,
                IsAuthoritativeScope: isAuthoritativeScope), cancellationToken);
    }
}
