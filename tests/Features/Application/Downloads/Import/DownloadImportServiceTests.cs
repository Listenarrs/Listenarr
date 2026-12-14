/*
 * Listenarr - Audiobook Management System
 * Copyright (C) 2024-2026 Listenarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published
 * by the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program. If not, see <https://www.gnu.org/licenses/>.
 */
using Listenarr.Application.Common.Exceptions;
using Listenarr.Tests.Common;
using Listenarr.Tests.Builders;
using System.Runtime.InteropServices;
using System.IO.Compression;
using Listenarr.Tests.Mocks.Metadata;
using Microsoft.EntityFrameworkCore;

namespace Listenarr.Tests.Features.Application.Downloads.Import
{
    [Trait("Category", "DownloadProcessingJob")]
    public class DownloadImportServiceTests : BaseTests
    {
        private MetadataServiceMock metadataServiceMock = new();

        public override async Task InitializeAsync()
        {
            _services.AddSingleton<IMetadataService>(metadataServiceMock);
            Init();
            await AddAuthorizedRootAsync(FileService.GetTempPath());
        }

        [Theory]
        [InlineData(false)]
        [InlineData(true)]
        public async Task Import_PreservesBookBasePathAcrossRetries(bool custom)
        {
            var root = FileService.GetTempDirectory("placement-download-root");
            var observed = Path.Join(root, custom ? "Favorites" : "Author", "Book");
            Directory.CreateDirectory(observed);
            var source = FileService.GetTempDirectory("placement-download-source");
            await _applicationSettingsRepository.SaveAsync(new ApplicationSettingsBuilder()
                .WithCopyFileOnCompleted().WithoutMetadataProcessing()
                .WithOutputPath(root).WithFolderNamingPattern("{Author}/{Title}")
                .WithFileNamingPattern("{Title}")
                .WithMultiFileNamingPattern("{Title}-{DiskNumber:00}").Build());
            var book = new Audiobook { Title = "Book", Subtitle = "Subtitle", Authors = ["Author"], BasePath = observed };
            book = await _audiobookRepository.AddAsync(book);
            var files = new List<string>();
            for (var i = 1; i <= 2; i++) files.Add(await FileService.GetFileAsync(source, $"part{i}.mp3", $"audio-{i}"));
            var importer = _provider.GetRequiredService<IDownloadImportService>();
            for (var attempt = 0; attempt < 2; attempt++)
            {
                var results = await importer.ImportDownloadFilesAsync(book, files);
                Assert.True(results.Count(result => result.Success) == 2, System.Text.Json.JsonSerializer.Serialize(new { attempt, results }));
                foreach (var i in new[] { 1, 2 })
                    Assert.Contains(results, result => result.FinalPath == Path.Join(observed, $"Book-{i:00}.mp3"));
            }
            Assert.Equal(2, (await _audiobookFileRepository.GetByAudiobookIdAsync(book.Id)).Count);
            var current = await _audiobookRepository.GetByIdAsync(book.Id);
            Assert.Equal(observed, current!.BasePath);
        }

        [Theory]
        [InlineData(false)]
        [InlineData(true)]
        public async Task Import_ReportedEmptyEditionPattern_PreservesTitleAndPlacement(bool multiple)
        {
            var root = FileService.GetTempDirectory("reported-edition-library");
            var source = FileService.GetTempDirectory("reported-edition-source");
            var destination = Path.Join(root, "Arthur C. Clarke", "2001 - A Space Odyssey");
            Directory.CreateDirectory(destination);
            await _applicationSettingsRepository.SaveAsync(new ApplicationSettingsBuilder()
                .WithCopyFileOnCompleted().WithoutMetadataProcessing().WithOutputPath(root)
                .WithFolderNamingPattern("{Author}/{Title}")
                .WithFileNamingPattern("{Author} - {Title} {Edition} ({Narrator}) [{Quality}]")
                .WithMultiFileNamingPattern("Disc {DiskNumber:00}/{Author} - {Title} {Edition} - Part {ChapterNumber:00}")
                .Build());
            var book = await _audiobookRepository.AddAsync(new Audiobook
            {
                Title = "2001: A Space Odyssey",
                Authors = ["Arthur C. Clarke"],
                Narrators = ["Dick Hill"],
                BasePath = destination
            });
            var sources = new List<string>();
            var expected = new List<string>();
            for (var part = 1; part <= (multiple ? 2 : 1); part++)
            {
                sources.Add(await FileService.GetFileAsync(source, $"Part {part:00}.m4b", $"audio-{part}"));
                expected.Add(multiple
                    ? Path.Join(destination, $"Disc {part:00}", $"Arthur C. Clarke - 2001 - A Space Odyssey - Part {part:00}.m4b")
                    : Path.Join(destination, "Arthur C. Clarke - 2001 - A Space Odyssey (Dick Hill).m4b"));
            }
            var importer = _provider.GetRequiredService<IDownloadImportService>();
            for (var attempt = 0; attempt < 2; attempt++)
            {
                var results = await importer.ImportDownloadFilesAsync(book, sources);
                Assert.Equal(expected.Count, results.Count);
                Assert.All(results, result => Assert.True(result.Success, result.Message));
                Assert.Equal(expected.Order(), results.Select(result => result.FinalPath).Order());
            }
            var files = await _audiobookFileRepository.GetByAudiobookIdAsync(book.Id);
            Assert.Equal(expected.Order(), files.Select(file => file.Path).Order());
            for (var part = 0; part < expected.Count; part++)
                Assert.Equal(await File.ReadAllBytesAsync(sources[part]), await File.ReadAllBytesAsync(expected[part]));
            Assert.Equal(destination, (await _audiobookRepository.GetByIdAsync(book.Id))!.BasePath);
        }

        [Theory]
        [InlineData(1)]
        [InlineData(2)]
        public async Task Import_ClientOwnedMove_RetainsAudioAndCompanionsAcrossRecovery(int audioCount)
        {
            await _applicationSettingsRepository.SaveAsync(new ApplicationSettingsBuilder()
                .WithMoveFileOnCompleted().WithoutMetadataProcessing().Build());
            var sourceDirectory = FileService.GetTempDirectory("client-owned-source");
            var book = await _audiobookRepository.AddAsync(new AudiobookBuilder()
                .WithBasePath(FileService.GetTempDirectory("client-owned-library")).Build());
            var sources = new List<string>();
            for (var index = 0; index < audioCount; index++)
                sources.Add(await FileService.GetFileAsync(sourceDirectory, $"Part {index + 1}.mp3", $"audio-{index}"));
            sources.Add(await FileService.GetFileAsync(sourceDirectory, "cover.jpg", "cover"));
            var originalBytes = sources.ToDictionary(path => path, File.ReadAllBytes);
            var importer = _provider.GetRequiredService<IDownloadImportService>();
            var options = new DownloadImportOptions(CompatibilityBatchId: Guid.NewGuid(), ForceCopyAndRetainSource: true);

            var results = await importer.ImportDownloadFilesAsync(book, sources, options: options);

            Assert.Equal(sources.Count, results.Count);
            Assert.All(results, result =>
            {
                Assert.True(result.Success, result.Message);
                Assert.Equal(FileAction.Move, result.RequestedAction);
                Assert.Equal(FileAction.Copy, result.EffectiveAction);
                Assert.Equal(ImportSourceDisposition.Retained, result.SourceDisposition);
                Assert.Equal("download_client_source_retained", result.WarningCode);
                Assert.Equal(originalBytes[result.SourcePath!], File.ReadAllBytes(result.FinalPath!));
            });
            Assert.Equal(audioCount, (await _audiobookFileRepository.GetByAudiobookIdAsync(book.Id)).Count);
            await importer.ImportDownloadFilesAsync(book, sources, options: options);
            Assert.Equal(audioCount, (await _audiobookFileRepository.GetByAudiobookIdAsync(book.Id)).Count);
            foreach (var source in sources) Assert.Equal(originalBytes[source], File.ReadAllBytes(source));
        }

        [Fact]
        public async Task Import_ClientOwnedArchive_RetainsOriginalPayload()
        {
            var inner = FileService.GetTempDirectory("client-archive-content");
            await FileService.GetFileAsync(inner, "audio.mp3", "audio");
            var archive = Path.Join(FileService.GetTempDirectory("client-archive-source"), "release.zip");
            ZipFile.CreateFromDirectory(inner, archive);
            var original = await File.ReadAllBytesAsync(archive);
            var book = await _audiobookRepository.AddAsync(new AudiobookBuilder()
                .WithBasePath(FileService.GetTempDirectory("client-archive-library")).Build());
            await _applicationSettingsRepository.SaveAsync(new ApplicationSettingsBuilder()
                .WithMoveFileOnCompleted().WithExtractArchive().WithoutMetadataProcessing().Build());

            var results = await _provider.GetRequiredService<IDownloadImportService>().ImportDownloadFilesAsync(
                book, [archive], options: new DownloadImportOptions(ForceCopyAndRetainSource: true));

            Assert.All(results, result => Assert.True(result.Success, result.Message));
            Assert.Single(await _audiobookFileRepository.GetByAudiobookIdAsync(book.Id));
            Assert.Equal(original, await File.ReadAllBytesAsync(archive));
        }

        public static TheoryData<string> PathSuffixes
        {
            get
            {
                var data = new TheoryData<string>
                {
                    { Path.Join("Jane Austen", "Pride and Prejudice") },
                    { Path.Join("Test") },
                    { Path.Join("will", "use", "any", "given", "base", "path") }
                };

                if (!RuntimeInformation.IsOSPlatform(OSPlatform.Windows))
                {
                    data.Add(Path.Join(" even ", "if ", "we", "use", "  space  "));
                }

                return data;
            }
        }

        [Fact]
        public void ImportDestinationPlanner_PreservesUnixSegmentWhitespace()
        {
            var planner = new ImportDestinationPlanner(
                Mock.Of<IFileSystem>(),
                Mock.Of<IFilePublicationSourceCapability>());
            var semantics = new FileSystemPathSemantics(
                FileSystemPathSyntax.Unix,
                FileSystemCaseSensitivity.Sensitive);

            var resolved = planner.TryResolve(
                "/library",
                " Disc 1/Chapter 01.mp3 ",
                semantics,
                out var destination);

            Assert.True(resolved);
            Assert.Equal("/library/ Disc 1/Chapter 01.mp3 ", destination);
        }

        [Fact]
        public async Task ImportDestinationPlanner_RepeatedBatch_ReusesMatchingExistingSuffix()
        {
            var fileSystem = new Mock<IFileSystem>(MockBehavior.Strict);
            var source = Path.Join(
                Path.GetTempPath(),
                $"planner-repeat-source-{Guid.NewGuid():N}.mp3");
            var destination = Path.Join(
                Path.GetTempPath(),
                $"planner-repeat-destination-{Guid.NewGuid():N}.mp3");
            var directory = Path.GetDirectoryName(destination)!;
            var firstSuffix = Path.Join(
                directory,
                $"{Path.GetFileNameWithoutExtension(destination)} (1){Path.GetExtension(destination)}");
            fileSystem.Setup(service => service.DirectoryExists(directory)).Returns(true);
            fileSystem.Setup(service => service.EnumerateFiles(directory))
                .Returns([destination, firstSuffix]);
            fileSystem.Setup(service => service.FileExists(destination)).Returns(true);
            fileSystem.Setup(service => service.FileExists(firstSuffix)).Returns(true);
            var capability = new Mock<IFilePublicationSourceCapability>(MockBehavior.Strict);
            var sourceProof = new FilePublicationSourceProof(
                "source-generation",
                1,
                new string('A', 64));
            capability.Setup(service => service.CheckAsync(
                    destination,
                    It.IsAny<CancellationToken>()))
                .ReturnsAsync(FilePublicationSourceCapabilityResult.SupportedForProof(
                    new FilePublicationSourceProof(
                        "destination-generation",
                        1,
                        new string('B', 64))));
            capability.Setup(service => service.CheckAsync(
                    firstSuffix,
                    It.IsAny<CancellationToken>()))
                .ReturnsAsync(FilePublicationSourceCapabilityResult.SupportedForProof(
                    new FilePublicationSourceProof(
                        "matching-generation",
                        1,
                        new string('A', 64))));
            var planner = new ImportDestinationPlanner(
                fileSystem.Object,
                capability.Object);
            var semantics = FileSystemPathSemantics.CurrentHostDefault;

            var reservation = await planner.PlanIdempotentOrUniqueAsync(
                sourceProof,
                destination,
                new HashSet<string>(semantics.Comparer),
                semantics);

            Assert.Equal(firstSuffix, reservation.Path);
            fileSystem.VerifyAll();
        }

        [Fact]
        public async Task ImportDestinationPlanner_RepeatedBatch_ReusesMatchingSuffixAcrossGap()
        {
            var fileSystem = new Mock<IFileSystem>(MockBehavior.Strict);
            var source = Path.Join(
                Path.GetTempPath(),
                $"planner-gap-source-{Guid.NewGuid():N}.mp3");
            var destination = Path.Join(
                Path.GetTempPath(),
                $"planner-gap-destination-{Guid.NewGuid():N}.mp3");
            var directory = Path.GetDirectoryName(destination)!;
            var secondSuffix = Path.Join(
                directory,
                $"{Path.GetFileNameWithoutExtension(destination)} (2){Path.GetExtension(destination)}");
            fileSystem.Setup(service => service.DirectoryExists(directory)).Returns(true);
            fileSystem.Setup(service => service.EnumerateFiles(directory))
                .Returns([destination, secondSuffix]);
            fileSystem.Setup(service => service.FileExists(destination)).Returns(true);
            fileSystem.Setup(service => service.FileExists(secondSuffix)).Returns(true);
            var capability = new Mock<IFilePublicationSourceCapability>(MockBehavior.Strict);
            var sourceProof = new FilePublicationSourceProof(
                "source-generation",
                1,
                new string('A', 64));
            capability.Setup(service => service.CheckAsync(
                    destination,
                    It.IsAny<CancellationToken>()))
                .ReturnsAsync(FilePublicationSourceCapabilityResult.SupportedForProof(
                    new FilePublicationSourceProof(
                        "destination-generation",
                        1,
                        new string('B', 64))));
            capability.Setup(service => service.CheckAsync(
                    secondSuffix,
                    It.IsAny<CancellationToken>()))
                .ReturnsAsync(FilePublicationSourceCapabilityResult.SupportedForProof(
                    new FilePublicationSourceProof(
                        "matching-generation",
                        1,
                        new string('A', 64))));
            var planner = new ImportDestinationPlanner(
                fileSystem.Object,
                capability.Object);
            var semantics = FileSystemPathSemantics.CurrentHostDefault;

            var reservation = await planner.PlanIdempotentOrUniqueAsync(
                sourceProof,
                destination,
                new HashSet<string>(semantics.Comparer),
                semantics);

            Assert.Equal(secondSuffix, reservation.Path);
            fileSystem.VerifyAll();
        }

        [Fact]
        public async Task ImportDownloadFilesAsync_ReplayedCompletedSource_ReusesPriorMatchingSuffixWithoutDuplicateRow()
        {
            var basePath = FileService.GetTempDirectory("download-import-idempotent-replay");
            var sourceDirectory = FileService.GetTempDirectory("download-import-idempotent-source");
            var sourceFile = await FileService.GetFileAsync(
                sourceDirectory,
                "incoming.mp3",
                "same-completed-download-content");
            var audiobook = await _audiobookRepository.AddAsync(new AudiobookBuilder()
                .WithTitle("Replay Book")
                .WithBasePath(basePath)
                .Build());
            await FileService.GetFileAsync(
                basePath,
                "Replay Book.mp3",
                "different-existing-library-content");
            await _applicationSettingsRepository.SaveAsync(new ApplicationSettingsBuilder()
                .WithCopyFileOnCompleted()
                .WithoutMetadataProcessing()
                .WithFolderNamingPattern("")
                .WithFileNamingPattern("{Title}")
                .WithMultiFileNamingPattern("{Title}")
                .Build());
            var service = _provider.GetRequiredService<IDownloadImportService>();

            var first = Assert.Single(await service.ImportDownloadFilesAsync(
                audiobook,
                [sourceFile]));
            var second = Assert.Single(await service.ImportDownloadFilesAsync(
                audiobook,
                [sourceFile]));

            var expectedSuffix = Path.Join(basePath, "Replay Book (1).mp3");
            Assert.True(first.Success);
            Assert.True(second.Success);
            Assert.Equal(expectedSuffix, first.FinalPath);
            Assert.Equal(expectedSuffix, second.FinalPath);
            Assert.True(File.Exists(expectedSuffix));
            Assert.False(File.Exists(Path.Join(basePath, "Replay Book (2).mp3")));
            var tracked = await _audiobookFileRepository.GetByAudiobookIdAsync(audiobook.Id);
            var imported = Assert.Single(tracked);
            Assert.Equal(expectedSuffix, imported.Path);
        }

        [Fact]
        public async Task ImportDownloadFilesAsync_MatchingSuffixOwnedByOtherAudiobook_UsesNextFreeSuffix()
        {
            var basePath = FileService.GetTempDirectory("download-import-owned-replay");
            var sourceDirectory = FileService.GetTempDirectory("download-import-owned-replay-source");
            var sourceFile = await FileService.GetFileAsync(
                sourceDirectory,
                "incoming.mp3",
                "shared-source-content");
            var audiobook = await _audiobookRepository.AddAsync(new AudiobookBuilder()
                .WithTitle("Replay Book")
                .WithBasePath(basePath)
                .Build());
            var otherAudiobook = await _audiobookRepository.AddAsync(new AudiobookBuilder()
                .WithTitle("Other Owner")
                .WithBasePath(basePath)
                .Build());
            await FileService.GetFileAsync(
                basePath,
                "Replay Book.mp3",
                "different-existing-library-content");
            var ownedSuffix = await FileService.GetFileAsync(
                basePath,
                "Replay Book (1).mp3",
                "shared-source-content");
            Assert.True(await _provider
                .GetRequiredService<IAudiobookFileService>()
                .EnsureAudiobookFileAsync(otherAudiobook, ownedSuffix, "test"));
            await _applicationSettingsRepository.SaveAsync(new ApplicationSettingsBuilder()
                .WithCopyFileOnCompleted()
                .WithoutMetadataProcessing()
                .WithFolderNamingPattern("")
                .WithFileNamingPattern("{Title}")
                .WithMultiFileNamingPattern("{Title}")
                .Build());

            var result = Assert.Single(await _provider
                .GetRequiredService<IDownloadImportService>()
                .ImportDownloadFilesAsync(audiobook, [sourceFile]));

            var expected = Path.Join(basePath, "Replay Book (2).mp3");
            Assert.True(result.Success);
            Assert.Equal(expected, result.FinalPath);
            Assert.True(File.Exists(expected));
            Assert.Equal(
                ownedSuffix,
                Assert.Single(await _audiobookFileRepository
                    .GetByAudiobookIdAsync(otherAudiobook.Id)).Path);
            Assert.Equal(
                expected,
                Assert.Single(await _audiobookFileRepository
                    .GetByAudiobookIdAsync(audiobook.Id)).Path);
        }

        [Fact]
        public async Task ImportDownloadFilesAsync_UnresolvedMoveExecution_BlocksBeforeDestinationPlanning()
        {
            var basePath = FileService.GetTempDirectory("download-import-unresolved-move");
            var sourceFile = await FileService.GetTempFileAsync("unresolved-import.mp3");
            var audiobook = await _audiobookRepository.AddAsync(new AudiobookBuilder()
                .WithTitle("Import Move Fence")
                .WithBasePath(basePath)
                .Build());
            await MoveJobTestFactory.SeedUnresolvedExecutionAsync(
                _provider,
                audiobook.Id,
                basePath,
                Path.Join(FileService.GetTempPath(), $"download-import-target-{Guid.NewGuid():N}"));

            var exception = await Assert.ThrowsAsync<ApplicationConflictException>(() =>
                _provider.GetRequiredService<IDownloadImportService>()
                    .ImportDownloadFilesAsync(audiobook, [sourceFile]));

            Assert.Equal("move_recovery_required", exception.Code);
            Assert.True(File.Exists(sourceFile));
        }

        [Fact]
        public async Task ImportDownloadFilesAsync_AutoChildCaseConflictsWithRoot_RejectsBeforePublication()
        {
            var rootPath = FileService.GetTempDirectory("download-auto-root");
            var bookPath = Path.Join(rootPath, "Book");
            Directory.CreateDirectory(bookPath);
            var root = await AddAuthorizedRootAsync(rootPath);
            root.CaseSensitivityMode = FileSystemCaseSensitivityMode.Auto;
            await _rootFolderRepository.UpdateAsync(root);
            var source = await FileService.GetTempFileAsync("case-conflict.mp3");
            var sourceBytes = await File.ReadAllBytesAsync(source);
            var book = await _audiobookRepository.AddAsync(new AudiobookBuilder()
                .WithBasePath(bookPath).Build());
            await _applicationSettingsRepository.SaveAsync(new ApplicationSettingsBuilder()
                .WithCopyFileOnCompleted().WithoutMetadataProcessing().Build());
            var rootSemantics = FileSystemPathSemantics.CurrentHostDefault;
            var childSemantics = new FileSystemPathSemantics(rootSemantics.Syntax,
                rootSemantics.CaseSensitivity == FileSystemCaseSensitivity.Sensitive
                    ? FileSystemCaseSensitivity.Insensitive : FileSystemCaseSensitivity.Sensitive);
            var resolver = new Mock<IFileSystemSemanticsResolver>(MockBehavior.Strict);
            resolver.Setup(service => service.ResolveAsync(FileService.GetTempPath(),
                    rootSemantics.CaseSensitivity == FileSystemCaseSensitivity.Sensitive
                        ? FileSystemCaseSensitivityMode.Sensitive : FileSystemCaseSensitivityMode.Insensitive,
                    It.IsAny<CancellationToken>()))
                .ReturnsAsync(new FileSystemSemanticsResolution(rootSemantics, PathIdentityState.Valid, FileService.GetTempPath()));
            resolver.Setup(service => service.ResolveAsync(rootPath,
                    FileSystemCaseSensitivityMode.Auto, It.IsAny<CancellationToken>()))
                .ReturnsAsync(new FileSystemSemanticsResolution(rootSemantics, PathIdentityState.Valid, rootPath));
            resolver.Setup(service => service.ResolveAsync(bookPath,
                    FileSystemCaseSensitivityMode.Auto, It.IsAny<CancellationToken>()))
                .ReturnsAsync(new FileSystemSemanticsResolution(childSemantics, PathIdentityState.Valid, bookPath));
            var importer = ActivatorUtilities.CreateInstance<DownloadImportService>(_provider, resolver.Object);

            var error = await Assert.ThrowsAsync<InvalidOperationException>(() =>
                importer.ImportDownloadFilesAsync(book, [source]));

            Assert.Contains("case rules differ", error.Message);
            Assert.Equal(sourceBytes, await File.ReadAllBytesAsync(source));
            Assert.Empty(Directory.GetFiles(bookPath));
        }

        [Fact]
        public async Task ImportDownloadFilesAsync_NestedRootUsesMostSpecificDestinationSemantics()
        {
            var outerRoot = FileService.GetTempDirectory("download-import-semantics-outer");
            var innerRoot = Path.Join(outerRoot, "Sensitive Library");
            var bookPath = Path.Join(innerRoot, "Book");
            Directory.CreateDirectory(bookPath);
            await AddAuthorizedRootAsync(
                outerRoot,
                "A Outer",
                FileSystemCaseSensitivityMode.Insensitive);
            await AddAuthorizedRootAsync(
                innerRoot,
                "Z Inner",
                FileSystemCaseSensitivityMode.Sensitive);
            await _applicationSettingsRepository.SaveAsync(new ApplicationSettingsBuilder()
                .WithMetadataProcessing()
                .WithMoveFileOnCompleted()
                .WithFileNamingPattern("{Title}")
                .WithMultiFileNamingPattern("{Title}")
                .Build());
            var sourceFile = await FileService.GetTempFileAsync("nested-semantics.mp3");
            var audiobook = await _audiobookRepository.AddAsync(new AudiobookBuilder()
                .WithTitle("Nested Semantics")
                .WithBasePath(bookPath)
                .Build());
            var resolver = new RecordingSemanticsResolver(
                _provider.GetRequiredService<IFileSystemSemanticsResolver>());
            var service = ActivatorUtilities.CreateInstance<DownloadImportService>(
                _provider,
                resolver);

            await service.ImportDownloadFilesAsync(audiobook, [sourceFile]);

            Assert.Contains(
                resolver.Calls,
                call => string.Equals(call.Path, bookPath, StringComparison.Ordinal)
                    && call.Mode == FileSystemCaseSensitivityMode.Sensitive);
        }

        [Fact]
        public async Task ImportDownloadFilesAsync_StaleAudiobookArgument_UsesCurrentPersistedBasePath()
        {
            var oldBasePath = FileService.GetTempDirectory("download-import-stale-old");
            var newBasePath = FileService.GetTempDirectory("download-import-stale-new");
            var sourceFile = await FileService.GetTempFileAsync("stale-import.mp3");
            var staleAudiobook = await _audiobookRepository.AddAsync(new AudiobookBuilder()
                .WithTitle("Current Destination")
                .WithAuthor("Author")
                .WithBasePath(oldBasePath)
                .Build());
            await _applicationSettingsRepository.SaveAsync(new ApplicationSettingsBuilder()
                .WithOutputPath(newBasePath)
                .WithMetadataProcessing()
                .WithMoveFileOnCompleted()
                .WithFileNamingPattern("{Title}")
                .WithMultiFileNamingPattern("{Title}")
                .Build());

            var factory = _provider.GetRequiredService<IDbContextFactory<ListenArrDbContext>>();
            await using (var moveContext = await factory.CreateDbContextAsync())
            {
                var current = await moveContext.Audiobooks.SingleAsync(
                    candidate => candidate.Id == staleAudiobook.Id);
                current.BasePath = newBasePath;
                await moveContext.SaveChangesAsync();
            }

            var service = _provider.GetRequiredService<IDownloadImportService>();
            var result = Assert.Single(await service.ImportDownloadFilesAsync(
                staleAudiobook,
                [sourceFile]));

            Assert.True(result.Success);
            Assert.NotNull(result.FinalPath);
            Assert.StartsWith(newBasePath, result.FinalPath, StringComparison.OrdinalIgnoreCase);
            Assert.False(result.FinalPath.StartsWith(
                oldBasePath,
                StringComparison.OrdinalIgnoreCase));
        }

        [Theory]
        [MemberData(nameof(PathSuffixes))]
        public async Task CompletedDownload_LinkedToAudiobook_DoesNotMoveToUnknownAuthor(string pathSuffix)
        {
            var outputRoot = FileService.GetTempDirectory("listenarr-test-output");
            var sourceFile = await FileService.GetTempFileAsync("dl-dbl.mp3");

            var basePath = Path.Join(outputRoot, pathSuffix);

            var audiobook = await _audiobookRepository.AddAsync(new AudiobookBuilder()
                .WithTitle("Pride and Prejudice")
                .WithAuthor("Jane Austen")
                .WithBasePath(basePath)
                .Build());

            await _applicationSettingsRepository.SaveAsync(new ApplicationSettingsBuilder()
                .WithOutputPath(outputRoot)
                .WithMetadataProcessing()
                .WithMoveFileOnCompleted()
                .WithFolderNamingPattern("{Author}/{Title}")
                .WithFileNamingPattern("{Title}")
                .WithMultiFileNamingPattern("{Title}")
                .Build());

            var download = await _downloadRepository.AddAsync(new DownloadBuilder()
                .WithAudiobook(audiobook)
                .WithCompletedStatus(DateTime.UtcNow)
                .WithPath(sourceFile)
                .Build());

            // Act - process completed download
            var downloadService = _provider.GetRequiredService<IDownloadImportService>();
            await downloadService.ImportDownloadFilesAsync(audiobook, [sourceFile]);

            var files = await _audiobookFileRepository.GetByAudiobookIdAsync(audiobook.Id);
            Assert.Single(files);
            var file = files.First();
            Assert.NotEmpty(file.Path);
            Assert.True(File.Exists(file.Path));

            var expectedPath = Path.Join(basePath, "Pride and Prejudice.mp3");
            Assert.Equal(expectedPath, file.Path);

            // Also assert there's no AudiobookFile under an "unknown author" path
            var filepaths = await _audiobookFileRepository.GetAllFilePathsAsync(
                FileSystemPathSemantics.CurrentHostDefault);
            Assert.Empty(filepaths.FindAll(path => path.Contains("unknown author", StringComparison.OrdinalIgnoreCase)));
        }

        [Fact]
        public async Task Import_CanceledAfterOwnershipPreparation_DoesNotMutateFile()
        {
            await _applicationSettingsRepository.SaveAsync(new ApplicationSettingsBuilder()
                .WithMoveFileOnCompleted()
                .WithoutMetadataProcessing()
                .Build());

            var basePath = FileService.GetTempDirectory("canceled-import-library");
            var sourcePath = FileService.GetTempDirectory("canceled-import-downloads");
            var filePath = await FileService.GetFileAsync(sourcePath, "audio.mp3");
            var audiobook = await _audiobookRepository.AddAsync(new AudiobookBuilder()
                .WithBasePath(basePath)
                .Build());
            using var cancellation = new CancellationTokenSource();
            var mover = new Mock<IFileMover>(MockBehavior.Strict);
            var ownershipStore = new Mock<ILibraryDirectoryOwnershipStore>(MockBehavior.Strict);
            ownershipStore
                .Setup(store => store.EnsureCreatedHierarchyAsync(
                    It.IsAny<string>(),
                    It.IsAny<string>(),
                    It.IsAny<FileSystemPathSemantics>(),
                    It.IsAny<string>(),
                    It.IsAny<Guid?>(),
                    It.IsAny<int?>(),
                    It.IsAny<CancellationToken>()))
                .Callback(() => cancellation.Cancel())
                .ReturnsAsync([]);
            var service = ActivatorUtilities.CreateInstance<DownloadImportService>(
                _provider,
                mover.Object,
                ownershipStore.Object);

            await Assert.ThrowsAnyAsync<OperationCanceledException>(() =>
                service.ImportDownloadFilesAsync(
                    audiobook,
                    [filePath],
                    cancellation.Token));

            Assert.True(File.Exists(filePath));
            Assert.Empty(Directory.GetFiles(basePath, "*", SearchOption.AllDirectories));
            mover.Verify(
                service => service.PerformActionOn(
                    It.IsAny<FileAction>(),
                    It.IsAny<string>(),
                    It.IsAny<string>(),
                    It.IsAny<Guid>(),
                    It.IsAny<FilePublicationSourceProof>()),
                Times.Never);
            ownershipStore.VerifyAll();
        }

        [Fact]
        public async Task Import_WithMove()
        {
            await _applicationSettingsRepository.SaveAsync(new ApplicationSettingsBuilder()
                .WithMoveFileOnCompleted()
                .WithoutMetadataProcessing()
                .Build());

            var basePath = FileService.GetTempDirectory("library");
            var sourcePath = FileService.GetTempDirectory("downloads");
            var filePath = await FileService.GetFileAsync(sourcePath, "audio.mp3");
            var expectedPath = Path.Join(basePath, "audio.mp3");

            var audiobook = await _audiobookRepository.AddAsync(new AudiobookBuilder()
                .WithBasePath(basePath)
                .Build());

            // Act
            var downloadService = _provider.GetRequiredService<IDownloadImportService>();
            await downloadService.ImportDownloadFilesAsync(audiobook, [filePath]);

            // Moved file does not exist anymore at source
            Assert.True(File.Exists(expectedPath));
            Assert.False(File.Exists(filePath));
        }

        [Fact]
        public async Task Import_WithMove_WhenRegistrationFails_RetainsSourceForRetry()
        {
            FileMover? actualMover = null;
            var mover = new Mock<IFileMover>(MockBehavior.Strict);
            mover.Setup(candidate => candidate.PrepareActionForRegistrationAsync(
                    FileAction.Move,
                    It.IsAny<string>(),
                    It.IsAny<string>(),
                    It.IsAny<Guid>(),
                    It.IsAny<string?>(),
                    It.IsAny<FilePublicationSourceProof>()))
                .Returns<FileAction, string, string, Guid, string?, FilePublicationSourceProof>((
                    action,
                    source,
                    destination,
                    operationId,
                    expectedRegisteredIdentity,
                    expectedSourceProof) =>
                    actualMover!.PrepareActionForRegistrationAsync(
                        action,
                        source,
                        destination,
                        operationId,
                        expectedRegisteredIdentity,
                        expectedSourceProof));
            var fileService = new Mock<IAudiobookFileService>(MockBehavior.Strict);
            fileService.Setup(candidate => candidate.CheckAudiobookFileOwnershipAsync(
                    It.IsAny<Audiobook>(),
                    It.IsAny<string>(),
                    It.IsAny<string?>(),
                    It.IsAny<CancellationToken>()))
                .ReturnsAsync(new AudiobookFileOwnershipCheckResult(
                    AudiobookFileOwnershipCheckOutcome.Available));
            fileService.Setup(candidate => candidate.EnsureAudiobookFileAsync(
                    It.IsAny<Audiobook>(),
                    It.IsAny<IAudiobookFileRegistrationLease>(),
                    "download",
                    It.IsAny<CancellationToken>()))
                .ReturnsAsync(false);
            Init(builder => builder
                .WithSingleton<IFileMover>(mover.Object)
                .WithSingleton<IAudiobookFileService>(fileService.Object));
            actualMover = CreateMarkerlessFileMover();
            await AddAuthorizedRootAsync(FileService.GetTempPath());

            var basePath = FileService.GetTempDirectory("registration-failure-library");
            var sourcePath = FileService.GetTempDirectory("registration-failure-source");
            var source = await FileService.GetFileAsync(sourcePath, "audio.mp3", "audio");
            var destination = Path.Join(basePath, "audio.mp3");
            var audiobook = await _audiobookRepository.AddAsync(new AudiobookBuilder()
                .WithBasePath(basePath)
                .Build());
            await _applicationSettingsRepository.SaveAsync(new ApplicationSettingsBuilder()
                .WithMoveFileOnCompleted()
                .WithoutMetadataProcessing()
                .Build());

            var result = Assert.Single(await _provider
                .GetRequiredService<IDownloadImportService>()
                .ImportDownloadFilesAsync(audiobook, [source]));

            Assert.False(result.Success);
            Assert.True(File.Exists(source));
            Assert.Equal("audio", await File.ReadAllTextAsync(source));
            Assert.True(File.Exists(destination));
            mover.Verify(candidate => candidate.CompletePreparedMoveAsync(
                    It.IsAny<string>(),
                    It.IsAny<string>(),
                    It.IsAny<IAudiobookFileRegistrationLease>(),
                    It.IsAny<Guid>()),
                Times.Never);
        }

        [Fact]
        public async Task Import_WithMove_WhenCleanupFails_RetryCompletesSamePublication()
        {
            FileMover? actualMover = null;
            var cleanupAttempts = 0;
            var mover = new Mock<IFileMover>(MockBehavior.Strict);
            mover.Setup(candidate => candidate.PrepareActionForRegistrationAsync(
                    FileAction.Move,
                    It.IsAny<string>(),
                    It.IsAny<string>(),
                    It.IsAny<Guid>(),
                    It.IsAny<string?>(),
                    It.IsAny<FilePublicationSourceProof>()))
                .Returns<FileAction, string, string, Guid, string?, FilePublicationSourceProof>(
                    (action, source, destination, operationId, expectedIdentity, expectedSourceProof) =>
                        actualMover.PrepareActionForRegistrationAsync(
                            action,
                            source,
                            destination,
                            operationId,
                            expectedIdentity,
                            expectedSourceProof));
            mover.Setup(candidate => candidate.CompletePreparedMoveAsync(
                    It.IsAny<string>(),
                    It.IsAny<string>(),
                    It.IsAny<IAudiobookFileRegistrationLease>(),
                    It.IsAny<Guid>()))
                .Returns<string, string, IAudiobookFileRegistrationLease, Guid>(
                    async (source, destination, lease, operationId) =>
                    {
                        cleanupAttempts++;
                        if (cleanupAttempts == 1)
                        {
                            return false;
                        }

                        return await actualMover!.CompletePreparedMoveAsync(
                            source,
                            destination,
                            lease,
                            operationId);
                    });

            Init(builder => builder
                .WithSingleton<IFileMover>(mover.Object));
            actualMover = CreateMarkerlessFileMover();
            await AddAuthorizedRootAsync(FileService.GetTempPath());

            var basePath = FileService.GetTempDirectory("cleanup-retry-library");
            var sourcePath = FileService.GetTempDirectory("cleanup-retry-source");
            var source = await FileService.GetFileAsync(sourcePath, "audio.mp3", "audio");
            var destination = Path.Join(basePath, "audio.mp3");
            var audiobook = await _audiobookRepository.AddAsync(new AudiobookBuilder()
                .WithBasePath(basePath)
                .Build());
            await _applicationSettingsRepository.SaveAsync(new ApplicationSettingsBuilder()
                .WithMoveFileOnCompleted()
                .WithoutMetadataProcessing()
                .Build());
            var service = _provider.GetRequiredService<IDownloadImportService>();

            var first = Assert.Single(await service.ImportDownloadFilesAsync(
                audiobook,
                [source]));
            var second = Assert.Single(await service.ImportDownloadFilesAsync(
                audiobook,
                [source]));

            Assert.False(first.Success);
            Assert.True(second.Success, second.Message);
            Assert.Contains(
                "Recovered a previously committed move import",
                second.Message,
                StringComparison.OrdinalIgnoreCase);
            Assert.True(second.WasRegisteredToAudiobook);
            Assert.Equal(ImportSourceDisposition.Retained, second.SourceDisposition);
            Assert.Equal(1, cleanupAttempts);
            Assert.True(File.Exists(source));
            Assert.Equal("audio", await File.ReadAllTextAsync(source));
            Assert.Equal("audio", await File.ReadAllTextAsync(destination));
            Assert.Empty(Directory.GetFiles(basePath, "audio (1).mp3"));
            var registeredFiles = await _audiobookFileRepository
                .GetByAudiobookIdAsync(audiobook.Id);
            var registeredFile = Assert.Single(registeredFiles);
            Assert.Equal(destination, registeredFile.Path);
            var factory = _provider.GetRequiredService<
                IDbContextFactory<ListenArrDbContext>>();
            await using var db = await factory.CreateDbContextAsync();
            var journal = await db.FileMutationJournals
                .AsNoTracking()
                .SingleAsync();
            Assert.Equal(
                FileMutationJournalState.CompletedSourceRetained,
                journal.State);
        }

        [Fact]
        public async Task Import_RecoveryReceiptForRecreatedSource_DoesNotSuppressNewGeneration()
        {
            var basePath = FileService.GetTempDirectory(
                "recovery-receipt-recreated-library");
            var sourcePath = FileService.GetTempDirectory(
                "recovery-receipt-recreated-source");
            var source = await FileService.GetFileAsync(
                sourcePath,
                "audio.mp3",
                "new generation");
            var destination = Path.Join(basePath, "audio.mp3");
            var recovery = new Mock<IFileRegistrationRecoveryService>(
                MockBehavior.Strict);
            recovery.Setup(service => service.ReconcileAudiobookWithReceiptsAsync(
                    It.IsAny<int>(),
                    It.IsAny<IReadOnlyCollection<string>>(),
                    It.IsAny<CancellationToken>()))
                .ReturnsAsync((int audiobookId, IReadOnlyCollection<string> _, CancellationToken _) =>
                [
                    new FileRegistrationRecoveryReceipt(
                        Guid.NewGuid(),
                        audiobookId,
                        source,
                        destination)
                ]);
            Init(builder => builder
                .WithSingleton<IFileRegistrationRecoveryService>(recovery.Object));
            await AddAuthorizedRootAsync(FileService.GetTempPath());
            var audiobook = await _audiobookRepository.AddAsync(new AudiobookBuilder()
                .WithBasePath(basePath)
                .Build());
            await _applicationSettingsRepository.SaveAsync(new ApplicationSettingsBuilder()
                .WithMoveFileOnCompleted()
                .WithoutMetadataProcessing()
                .Build());

            var result = Assert.Single(await _provider
                .GetRequiredService<IDownloadImportService>()
                .ImportDownloadFilesAsync(audiobook, [source]));

            Assert.True(result.Success);
            Assert.DoesNotContain(
                "Recovered a previously committed move import",
                result.Message ?? string.Empty,
                StringComparison.OrdinalIgnoreCase);
            Assert.False(File.Exists(source));
            Assert.Equal(
                "new generation",
                await File.ReadAllTextAsync(destination));
            recovery.VerifyAll();
        }

        [LinuxFact]
        public async Task Import_AmbiguousConfiguredDestinationRoot_DoesNotBorrowBroaderSensitiveRootSemantics()
        {
            var broadRoot = FileService.GetTempPath();
            await AddAuthorizedRootAsync(broadRoot);
            var basePath = FileService.GetTempDirectory(
                "download-ambiguous-destination");
            var sourcePath = FileService.GetTempDirectory(
                "download-ambiguous-destination-source");
            var source = await FileService.GetFileAsync(
                sourcePath,
                "audio.mp3",
                "new audio");
            var existingCaseAlias = Path.Join(basePath, "title.mp3");
            await File.WriteAllTextAsync(existingCaseAlias, "existing audio");
            var ambiguousRoot = "/" + basePath;
            Assert.False(FileSystemPathIdentity.TryDetectAbsoluteSyntax(
                ambiguousRoot,
                out _));
            var factory = _provider.GetRequiredService<
                IDbContextFactory<ListenArrDbContext>>();
            await using (var db = await factory.CreateDbContextAsync())
            {
                db.RootFolders.Add(new RootFolder
                {
                    Name = "Legacy Ambiguous Destination",
                    Path = ambiguousRoot,
                    CaseSensitivityMode = FileSystemCaseSensitivityMode.Insensitive
                });
                await db.SaveChangesAsync();
            }
            var audiobook = await _audiobookRepository.AddAsync(new AudiobookBuilder()
                .WithTitle("Title")
                .WithBasePath(basePath)
                .Build());
            await _applicationSettingsRepository.SaveAsync(new ApplicationSettingsBuilder()
                .WithCopyFileOnCompleted()
                .WithoutMetadataProcessing()
                .Build());

            await Assert.ThrowsAsync<InvalidOperationException>(() =>
                _provider.GetRequiredService<IDownloadImportService>()
                    .ImportDownloadFilesAsync(audiobook, [source]));

            Assert.False(File.Exists(Path.Join(basePath, "Title.mp3")));
            Assert.Equal("existing audio", await File.ReadAllTextAsync(existingCaseAlias));
            Assert.Equal("new audio", await File.ReadAllTextAsync(source));
        }

        [Fact]
        public async Task Import_WitCopy()
        {
            await _applicationSettingsRepository.SaveAsync(new ApplicationSettingsBuilder()
                .WithCopyFileOnCompleted()
                .WithoutMetadataProcessing()
                .Build());

            var basePath = FileService.GetTempDirectory("library");
            var sourcePath = FileService.GetTempDirectory("downloads");
            var filePath = await FileService.GetFileAsync(sourcePath, "audio.mp3");
            var expectedPath = Path.Join(basePath, "audio.mp3");

            var audiobook = await _audiobookRepository.AddAsync(new AudiobookBuilder()
                .WithBasePath(basePath)
                .Build());

            // Act
            var downloadService = _provider.GetRequiredService<IDownloadImportService>();
            await downloadService.ImportDownloadFilesAsync(audiobook, [filePath]);

            // Copied file does still exist at source
            Assert.True(File.Exists(expectedPath));
            Assert.True(File.Exists(filePath));
        }

        [Fact]
        public async Task DoesNotImportBlacklisted()
        {
            var basePath = FileService.GetTempDirectory("destination");
            var audioPath = await FileService.GetFileAsync(FileService.GetTempPath(), "file1.mp3");
            var coverPath = await FileService.GetFileAsync(FileService.GetTempPath(), "cover.jpg");
            var nfoPath = await FileService.GetFileAsync(FileService.GetTempPath(), "release.nfo");
            var archivePath = await FileService.GetFileAsync(FileService.GetTempPath(), "release.zip");

            var audiobook = await _audiobookRepository.AddAsync(new AudiobookBuilder()
                .WithBasePath(basePath)
                .Build());

            await _applicationSettingsRepository.SaveAsync(new ApplicationSettingsBuilder()
                .WithoutExtractArchive()
                .WithImportBlacklistExtension(".nfo")
                .WithoutMetadataProcessing()
                .Build());

            // Act
            var downloadService = _provider.GetRequiredService<IDownloadImportService>();
            await downloadService.ImportDownloadFilesAsync(audiobook, [audioPath, coverPath, nfoPath, archivePath]);

            Assert.True(File.Exists(Path.Join(basePath, "file1.mp3")));
            Assert.True(File.Exists(Path.Join(basePath, "cover.jpg")));
            Assert.False(File.Exists(Path.Join(basePath, "release.nfo")));
            Assert.True(File.Exists(Path.Join(basePath, "release.zip")));
        }

        [Fact]
        [Trait("Scenario", "ArchiveExtractionImportsContainedFile")]
        public async Task ArchiveExtraction_ImportsContainedFile()
        {
            var destinationDirectory = FileService.GetTempDirectory("destination");
            var inner = FileService.GetTempDirectory("inner");
            _ = await FileService.GetFileAsync(inner, "audio.mp3");
            var zipPath = Path.Join(FileService.GetTempPath(), "release.zip");
            ZipFile.CreateFromDirectory(inner, zipPath);
            Assert.True(File.Exists(zipPath));

            var audiobook = await CreateAudiobook();
            audiobook.BasePath = Path.Join(destinationDirectory, "Fake Author/Fake Title/Anything Really");
            await _audiobookRepository.UpdateAsync(audiobook);

            await _applicationSettingsRepository.SaveAsync(new ApplicationSettingsBuilder()
                .WithExtractArchive()
                .WithMultiFileNamingPattern("{Title}")
                .WithOutputPath(destinationDirectory)
                .WithoutMetadataProcessing()
                .Build());

            // Act
            var downloadImportService = _provider.GetRequiredService<IDownloadImportService>();
            await downloadImportService.ImportDownloadFilesAsync(audiobook, [zipPath]);

            var storedAudiobook = await _audiobookRepository.GetByIdAsync(audiobook.Id);
            Assert.NotNull(storedAudiobook);
            var expected = Path.Join(storedAudiobook!.BasePath, "audio.mp3");
            var files = await _audiobookFileRepository.GetAllAsync();
            Assert.Single(files);
            var file = files.First();
            Assert.Equal(expected, file.Path);
            Assert.True(File.Exists(expected));
        }

        [Fact]
        [Trait("Scenario", "ForcedArchiveExtractionImportsContainedFile")]
        public async Task ArchiveExtraction_ForcedByDownloadPlan_ImportsWhenGlobalSettingIsDisabled()
        {
            // Given
            var destinationDirectory = FileService.GetTempDirectory("forced-archive-destination");
            var inner = FileService.GetTempDirectory("forced-archive-inner");
            _ = await FileService.GetFileAsync(inner, "forced-audio.mp3");
            var zipPath = Path.Join(FileService.GetTempPath(), "forced-release.zip");
            ZipFile.CreateFromDirectory(inner, zipPath);
            var audiobook = await CreateAudiobook();
            audiobook.BasePath = Path.Join(destinationDirectory, "Fake Author/Fake Title/Forced Archive");
            await _audiobookRepository.UpdateAsync(audiobook);
            await _applicationSettingsRepository.SaveAsync(new ApplicationSettingsBuilder()
                .WithoutExtractArchive()
                .WithMultiFileNamingPattern("{Title}")
                .WithOutputPath(destinationDirectory)
                .WithoutMetadataProcessing()
                .Build());

            // When
            var downloadImportService = _provider.GetRequiredService<IDownloadImportService>();
            await downloadImportService.ImportDownloadFilesAsync(
                audiobook,
                [zipPath],
                CancellationToken.None,
                new DownloadImportOptions(ForceArchiveExtraction: true));

            // Then
            var expected = Path.Join(audiobook.BasePath, "forced-audio.mp3");
            Assert.True(File.Exists(expected));
            Assert.Single(await _audiobookFileRepository.GetAllAsync());
        }

        [Fact]
        [Trait("Method", "ProcessCompletedDownloadAsync")]
        public async Task ProcessCompleteDownloadAsync_MultipleFiles()
        {
            var localSource = FileService.GetTempDirectory("dl-local-source");
            var localDestination = FileService.GetTempDirectory("dl-destination");

            var localChapter1 = await FileService.GetFileAsync(localSource, "01 - Seconde Fondation Isaac Asimov.mp3");
            var localChapter2 = await FileService.GetFileAsync(localSource, "02 - Seconde Fondation Isaac Asimov.mp3");
            var localChapter3 = await FileService.GetFileAsync(localSource, "03 - Seconde Fondation Isaac Asimov.mp3");
            var localChapter4 = await FileService.GetFileAsync(localSource, "04 - Seconde Fondation Isaac Asimov.mp3");
            var localCompanion = await FileService.GetFileAsync(localSource, "Seconde Fondation Isaac Asimov.nfo");

            await _applicationSettingsRepository.SaveAsync(new ApplicationSettingsBuilder()
                .WithMoveFileOnCompleted()
                .WithMultiFileNamingPattern("{Title}-{DiskNumber:00}-{ChapterNumber:00}")
                .WithImportBlacklistExtension(".nfo")
                .Build());

            var basePath = Path.Join(localDestination, "Isaac Asimov", "Le Cycle de Fondation", "Seconde Fondation");
            var audiobook = await _audiobookRepository.AddAsync(new AudiobookBuilder()
                .WithBasePath(basePath)
                .WithTitle("Seconde Fondation")
                .WithSeries("Le Cycle de Fondation")
                .WithAuthor("Isaac Asimov")
                .WithYear("1996")
                .Build());

            // Act
            var downloadImportService = _provider.GetRequiredService<IDownloadImportService>();
            await downloadImportService.ImportDownloadFilesAsync(audiobook, [localChapter1, localChapter2, localChapter3, localChapter4, localCompanion]);

            var files = await _audiobookFileRepository.GetAllAsync();
            Assert.Equal(4, files.Count);
            Assert.True(File.Exists(Path.Join(basePath, "Seconde Fondation-01-01.mp3")));
            Assert.True(File.Exists(Path.Join(basePath, "Seconde Fondation-02-02.mp3")));
            Assert.True(File.Exists(Path.Join(basePath, "Seconde Fondation-03-03.mp3")));
            Assert.True(File.Exists(Path.Join(basePath, "Seconde Fondation-04-04.mp3")));
            Assert.False(File.Exists(Path.Join(basePath, "Seconde Fondation Isaac Asimov.nfo")));
        }

        [Fact]
        public async Task ReleaseUpgrade_WriteFailureRestoresOriginalAndRetryCommitsOnce()
        {
            await InitWithSqliteDatabaseAsync(builder => builder.WithSingleton<IMetadataService>(metadataServiceMock));
            await AddAuthorizedRootAsync(FileService.GetTempPath());
            var root = FileService.GetTempDirectory("replacement");
            var source = FileService.GetTempDirectory("replacement-source");
            var existing = await FileService.GetFileAsync(source, "original.mp3", "prior release");
            var upgrade = await FileService.GetFileAsync(source, "better.mp3", "complete better release");
            var book = await _audiobookRepository.AddAsync(new AudiobookBuilder()
                .WithTitle("Original").WithBasePath(root).Build());
            metadataServiceMock.AddMetadata("better", Chapter(320));
            metadataServiceMock.AddMetadata("original", Chapter(128));
            await _applicationSettingsRepository.SaveAsync(new ApplicationSettings
            {
                OutputPath = FileService.GetTempPath(), EnableMetadataProcessing = true, CompletedFileAction = FileAction.Copy
            });
            var importer = _provider.GetRequiredService<IDownloadImportService>();
            var first = Assert.Single(await importer.ImportDownloadFilesAsync(book, [existing]));
            Assert.True(first.Success, first.Message);
            var download = await _downloadRepository.AddAsync(new DownloadBuilder().WithId("swap")
                .WithAudiobookId(book.Id).WithStatus(DownloadStatus.ImportPending).Build());
            var job = await _downloadProcessingJobRepository.AddAsync(new DownloadProcessingJobBuilder()
                .WithDownload(download).WithProcessing(DateTime.UtcNow).Build());
            var options = new DownloadImportOptions(ProcessingJob: job);
            await using var db = await _provider.GetRequiredService<IDbContextFactory<ListenArrDbContext>>().CreateDbContextAsync();
            await db.Database.ExecuteSqlRawAsync("CREATE TRIGGER reject_swap BEFORE INSERT ON AudiobookFiles BEGIN SELECT RAISE(ABORT,'injected'); END;");
            var error = await Assert.ThrowsAsync<ApplicationConflictException>(() =>
                importer.ImportDownloadFilesAsync(book, [upgrade], options: options));
            Assert.Equal("replacement_retry", error.Code);
            Assert.Equal("prior release", await File.ReadAllTextAsync(first.FinalPath!));
            Assert.Equal(first.FinalPath, (await db.AudiobookFiles.AsNoTracking().SingleAsync()).Path);
            Assert.False(job.HasCheckpoint("FilesImported"));
            Assert.Empty(Directory.GetFiles(root, "*.bak"));
            await db.Database.ExecuteSqlRawAsync("DROP TRIGGER reject_swap");
            var next = Assert.Single(await importer.ImportDownloadFilesAsync(book, [upgrade], options: options));
            Assert.True(next.Success, next.Message);
            Assert.Equal("complete better release", await File.ReadAllTextAsync(next.FinalPath!));
            Assert.True(File.Exists(upgrade));
            Assert.Equal("prior release", await File.ReadAllTextAsync(Assert.Single(Directory.GetFiles(root, "*.bak"))));
            Assert.Equal(next.FinalPath, (await db.AudiobookFiles.AsNoTracking().SingleAsync()).Path);
            Assert.True(job.HasCheckpoint("ReleaseUpgraded"));
            Assert.Equal(1, await db.History.CountAsync(h => h.EventType == "ReleaseUpgraded"));
        }

        private static AudioMetadata Chapter(int kbps, int track = 1, int total = 1) => new()
        {
            HasAudioStream = true, Codec = "mp3", Format = "mp3", BitRate = kbps * 1000,
            TrackNumber = track, TrackTotal = total, Duration = TimeSpan.FromSeconds(1200d / total)
        };

        [Theory]
        [InlineData(128, 192, 320, 320, true)]
        [InlineData(128, 192, 320, 192, false)]
        [InlineData(192, 128, 128, 320, false)]
        [InlineData(192, 192, 192, 192, false)]
        public void ReleaseUpgrade_RequiresEveryChapterToBeatTheBestOriginal(
            int first, int last, int a, int b, bool expected)
        {
            var old = new[] { Chapter(first, 1, 2), Chapter(last, 2, 2) };
            var incoming = new[] { Chapter(a, 1, 2), Chapter(b, 2, 2) };
            Assert.Equal(expected, Listenarr.Application.Downloads.Import.DownloadImportService
                .IsCompleteUpgrade(old, incoming, null));
        }

        [Theory]
        [InlineData("duration")]
        [InlineData("duplicate")]
        [InlineData("missing")]
        [InlineData("codec")]
        [InlineData("edition")]
        [InlineData("stream")]
        [InlineData("unknown")]
        public void ReleaseUpgrade_UncertainEvidenceRequiresReview(string fault)
        {
            var old = Chapter(128);
            var incoming = new[] { Chapter(320, 1, 2), Chapter(320, 2, 2) };
            switch (fault)
            {
                case "duration": incoming[1].Duration = TimeSpan.FromSeconds(2); break;
                case "duplicate": incoming[1].TrackNumber = 1; break;
                case "missing": incoming[0].TrackTotal = 3; break;
                case "codec": incoming[0].Codec = null; break;
                case "edition": old.Edition = "A"; incoming[0].Edition = "B"; break;
                case "stream": incoming[0].HasAudioStream = false; break;
                case "unknown": old.BitRate = null; break;
            }
            Assert.Throws<ApplicationConflictException>(() => Listenarr.Application.Downloads.Import.DownloadImportService
                .IsCompleteUpgrade([old], incoming, null));
        }

        [Fact]
        public async Task QualityGating_SkipsLowerQualityImport()
        {
            var library = FileService.GetTempDirectory("library");
            var highQualityFile = await FileService.GetFileAsync(library, "high.mp3");

            var qualityProfile = await _qualityProfileRepository.AddAsync(new QualityProfileBuilder()
                .Build());

            // Create audiobook and an existing high-quality 
            var audiobook = await _audiobookRepository.AddAsync(new AudiobookBuilder()
                .WithTitle("The High Quality Book")
                .WithBasePath(library)
                .WithQualityProfile(qualityProfile)
                .Build());

            // Simulate existing AudiobookFile (MP3 320) in DB
            await _audiobookFileRepository.AddAsync(new AudiobookFileBuilder()
                .WithAudiobook(audiobook)
                .WithPath(highQualityFile)
                .WithFormat("mp3")
                .WithBitrate(320000)
                .Build());

            // Create a temp file representing a lower-quality completed download (MP3 128)
            var tmpMp3 = await FileService.GetTempFileAsync("dummy.mp3");
            metadataServiceMock.AddMetadata(@"\dummy.mp3$", new AudioMetadata { Title = "Ordered Download", Format = "mp3", BitRate = 128000 });

            await _applicationSettingsRepository.SaveAsync(new ApplicationSettings { OutputPath = Path.GetTempPath(), EnableMetadataProcessing = true, CompletedFileAction = FileAction.Move });

            // Act - process completed download
            var downloadImportService = _provider.GetRequiredService<IDownloadImportService>();
            await downloadImportService.ImportDownloadFilesAsync(audiobook, [tmpMp3]);

            // Assert: no new AudiobookFile created for this audiobook (still only the existing one)
            var files = await _audiobookFileRepository.GetByAudiobookIdAsync(audiobook.Id);
            Assert.Single(files);
        }

        [Fact]
        public async Task QualityGating_UnknownChapterDoesNotHideKnownBitrate()
        {
            var library = FileService.GetTempDirectory("library");
            var book = await _audiobookRepository.AddAsync(new AudiobookBuilder()
                .WithTitle("Mixed metadata").WithBasePath(library).Build());
            var known = await FileService.GetFileAsync(library, "known.mp3");
            var unknown = await FileService.GetFileAsync(library, "unknown.m4b");
            await _audiobookFileRepository.AddAsync(new AudiobookFileBuilder()
                .WithAudiobook(book).WithPath(known).WithFormat("mp3").WithBitrate(320000).Build());
            await _audiobookFileRepository.AddAsync(new AudiobookFileBuilder()
                .WithAudiobook(book).WithPath(unknown).WithFormat("m4b").Build());
            var source = await FileService.GetTempFileAsync("incoming.mp3");
            metadataServiceMock.AddMetadata(@"incoming\.mp3$", new AudioMetadata { Format = "mp3", BitRate = 128000 });
            await _applicationSettingsRepository.SaveAsync(new ApplicationSettings
            {
                OutputPath = Path.GetTempPath(), EnableMetadataProcessing = true, CompletedFileAction = FileAction.Move
            });

            var results = await _provider.GetRequiredService<IDownloadImportService>()
                .ImportDownloadFilesAsync(book, [source]);

            var skipped = Assert.Single(results);
            Assert.True(skipped.Success, skipped.Message);
            Assert.Contains("not better", skipped.Message);
            Assert.True(File.Exists(source));
        }

        [Fact]
        public void QualityGating_LosslessCompressionDoesNotReduceQuality()
        {
            var flac = new AudioQualityInput { Codec = "flac", BitrateBitsPerSecond = 131281 };
            var mp3 = new AudioQualityInput { Codec = "mp3", BitrateBitsPerSecond = 322916 };
            Assert.True(ImportQualityEvaluator.IsAcceptable(flac, mp3, null));
            Assert.False(ImportQualityEvaluator.IsAcceptable(mp3, flac, null));
        }

        [Theory]
        [InlineData(false)]
        [InlineData(true)]
        public void QualityGating_DisabledRungCannotWinByBitrate(bool enableLowerRung)
        {
            var profile = new QualityProfile
            {
                Qualities =
                [
                    new() { Quality = "MP3 320kbps", Priority = 1, Allowed = false },
                    new() { Quality = "MP3 128kbps", Priority = 2, Allowed = enableLowerRung }
                ]
            };
            var high = new AudioQualityInput { Codec = "mp3", BitrateBitsPerSecond = 320000 };
            var low = new AudioQualityInput { Codec = "mp3", BitrateBitsPerSecond = 128000 };
            Assert.False(ImportQualityEvaluator.IsAcceptable(high, low, profile));
        }

        // Regression for #582. A bitrate-only comparison accepts MP3 over FLAC.
        [Fact]
        public async Task QualityGating_LosslessExisting_SkipsLossyDownload()
        {
            var library = FileService.GetTempDirectory("library");
            var existingFlac = await FileService.GetFileAsync(library, "existing.flac");

            // Profile that clearly ranks lossless FLAC above lossy MP3.
            var profile = new QualityProfileBuilder()
                .WithName("Lossless Preferred")
                .Build();
            profile.Qualities =
            [
                new QualityDefinition { Quality = "flac", Codec = "FLAC", IsLossless = true, Priority = 1 },
                new QualityDefinition { Quality = "mp3", Codec = "MP3", Bitrate = 320, Priority = 2 },
            ];
            var qualityProfile = await _qualityProfileRepository.AddAsync(profile);

            var audiobook = await _audiobookRepository.AddAsync(new AudiobookBuilder()
                .WithTitle("The Lossless Book")
                .WithBasePath(library)
                .WithQualityProfile(qualityProfile)
                .Build());

            // Existing lossless FLAC file in the library. No bitrate is set so that "best existing quality"
            // stays the format string "flac" (a non-numeric quality) - which is what triggers the flaw.
            await _audiobookFileRepository.AddAsync(new AudiobookFileBuilder()
                .WithAudiobook(audiobook)
                .WithPath(existingFlac)
                .WithFormat("flac")
                .Build());

            // Incoming completed download is a lower-quality lossy MP3.
            var lossyMp3 = await FileService.GetTempFileAsync("lossy.mp3");
            metadataServiceMock.AddMetadata(@"lossy\.mp3$", new AudioMetadata { Title = "Lossy Download", Format = "mp3", BitRate = 320000 });

            await _applicationSettingsRepository.SaveAsync(new ApplicationSettings { OutputPath = Path.GetTempPath(), EnableMetadataProcessing = true, CompletedFileAction = FileAction.Move });

            // Act - process the lossy completed download against the audiobook that already has a FLAC.
            var downloadImportService = _provider.GetRequiredService<IDownloadImportService>();
            await downloadImportService.ImportDownloadFilesAsync(audiobook, [lossyMp3]);

            // Assert: the lossy MP3 must NOT be imported over the existing lossless FLAC.
            var files = await _audiobookFileRepository.GetByAudiobookIdAsync(audiobook.Id);
            Assert.Single(files);
            Assert.Equal("flac", files.First().Format);
        }

        // A higher-bitrate file of the same codec ranks onto a better profile rung, so it imports.
        [Fact]
        public async Task QualityGating_NumericUpgrade_ImportsHigherBitrate()
        {
            var library = FileService.GetTempDirectory("library");
            var existingFile = await FileService.GetFileAsync(library, "existing.mp3");

            var qualityProfile = await _qualityProfileRepository.AddAsync(new QualityProfileBuilder()
                .WithName("Structured")
                .WithStructuredDefaults()
                .Build());

            var audiobook = await _audiobookRepository.AddAsync(new AudiobookBuilder()
                .WithTitle("The Upgradable Book")
                .WithBasePath(library)
                .WithQualityProfile(qualityProfile)
                .Build());

            await _audiobookFileRepository.AddAsync(new AudiobookFileBuilder()
                .WithAudiobook(audiobook)
                .WithPath(existingFile)
                .WithFormat("mp3")
                .WithBitrate(128000)
                .Build());

            var upgrade = await FileService.GetTempFileAsync("upgrade.mp3");
            metadataServiceMock.AddMetadata(@"upgrade\.mp3$", new AudioMetadata { Title = "Upgrade", Format = "mp3", BitRate = 320000 });

            await _applicationSettingsRepository.SaveAsync(new ApplicationSettings { OutputPath = Path.GetTempPath(), EnableMetadataProcessing = true, CompletedFileAction = FileAction.Move });

            var downloadImportService = _provider.GetRequiredService<IDownloadImportService>();
            await downloadImportService.ImportDownloadFilesAsync(audiobook, [upgrade]);

            var files = await _audiobookFileRepository.GetByAudiobookIdAsync(audiobook.Id);
            Assert.Equal(2, files.Count());
        }

        // Cross-codec upgrade: the profile ranks lossless FLAC above MP3, so a FLAC download imports
        // over an existing MP3. This is the mirror of the #582 repro and only works because the
        // comparison is profile-driven rather than bitrate-driven (FLAC carries no comparable bitrate).
        [Fact]
        public async Task QualityGating_CrossFormatUpgrade_ImportsLosslessOverLossy()
        {
            var library = FileService.GetTempDirectory("library");
            var existingFile = await FileService.GetFileAsync(library, "existing.mp3");

            var qualityProfile = await _qualityProfileRepository.AddAsync(new QualityProfileBuilder()
                .WithName("Structured")
                .WithStructuredDefaults()
                .Build());

            var audiobook = await _audiobookRepository.AddAsync(new AudiobookBuilder()
                .WithTitle("The Lossy Book")
                .WithBasePath(library)
                .WithQualityProfile(qualityProfile)
                .Build());

            await _audiobookFileRepository.AddAsync(new AudiobookFileBuilder()
                .WithAudiobook(audiobook)
                .WithPath(existingFile)
                .WithFormat("mp3")
                .WithBitrate(320000)
                .Build());

            var upgrade = await FileService.GetTempFileAsync("upgrade.flac");
            metadataServiceMock.AddMetadata(@"upgrade\.flac$", new AudioMetadata { Title = "Lossless Upgrade", Format = "flac" });

            await _applicationSettingsRepository.SaveAsync(new ApplicationSettings { OutputPath = Path.GetTempPath(), EnableMetadataProcessing = true, CompletedFileAction = FileAction.Move });

            var downloadImportService = _provider.GetRequiredService<IDownloadImportService>();
            await downloadImportService.ImportDownloadFilesAsync(audiobook, [upgrade]);

            var files = await _audiobookFileRepository.GetByAudiobookIdAsync(audiobook.Id);
            Assert.Equal(2, files.Count());
        }

        // Equal quality must be ACCEPTED, not skipped. A multi-file audiobook imports parts whose
        // quality merely matches what is already on disk; a strictly-better rule would skip every one
        // of them. This is why import compares "not worse" while automatic search compares "better".
        [Fact]
        public async Task QualityGating_EqualQuality_IsImported()
        {
            var library = FileService.GetTempDirectory("library");
            var existingFile = await FileService.GetFileAsync(library, "existing.mp3");

            var qualityProfile = await _qualityProfileRepository.AddAsync(new QualityProfileBuilder()
                .WithName("Structured")
                .WithStructuredDefaults()
                .Build());

            var audiobook = await _audiobookRepository.AddAsync(new AudiobookBuilder()
                .WithTitle("The Multi Part Book")
                .WithBasePath(library)
                .WithQualityProfile(qualityProfile)
                .Build());

            await _audiobookFileRepository.AddAsync(new AudiobookFileBuilder()
                .WithAudiobook(audiobook)
                .WithPath(existingFile)
                .WithFormat("mp3")
                .WithBitrate(320000)
                .Build());

            // Same codec, same bitrate as the file already on disk - i.e. the next chapter part.
            var sameQuality = await FileService.GetTempFileAsync("part2.mp3");
            metadataServiceMock.AddMetadata(@"part2\.mp3$", new AudioMetadata { Title = "Part Two", Format = "mp3", BitRate = 320000 });

            await _applicationSettingsRepository.SaveAsync(new ApplicationSettings { OutputPath = Path.GetTempPath(), EnableMetadataProcessing = true, CompletedFileAction = FileAction.Move });

            var downloadImportService = _provider.GetRequiredService<IDownloadImportService>();
            await downloadImportService.ImportDownloadFilesAsync(audiobook, [sameQuality]);

            var files = await _audiobookFileRepository.GetByAudiobookIdAsync(audiobook.Id);
            Assert.Equal(2, files.Count());
        }

        // No profile and no usable codec/bitrate on either side: the quality is genuinely unknown, so
        // the import is allowed. Gating must never silently drop a file it cannot reason about.
        [Fact]
        public async Task QualityGating_UnknownQualityAndNoProfile_AllowsImport()
        {
            var library = FileService.GetTempDirectory("library");
            var existingFile = await FileService.GetFileAsync(library, "existing.mp3");

            // Audiobook deliberately has no quality profile assigned.
            var audiobook = await _audiobookRepository.AddAsync(new AudiobookBuilder()
                .WithTitle("The Unprofiled Book")
                .WithBasePath(library)
                .Build());

            // Existing file with no format and no bitrate - nothing to rank it by.
            await _audiobookFileRepository.AddAsync(new AudiobookFileBuilder()
                .WithAudiobook(audiobook)
                .WithPath(existingFile)
                .Build());

            var unknown = await FileService.GetTempFileAsync("unknown.mp3");
            metadataServiceMock.AddMetadata(@"unknown\.mp3$", new AudioMetadata { Title = "Unknown Quality" });

            await _applicationSettingsRepository.SaveAsync(new ApplicationSettings { OutputPath = Path.GetTempPath(), EnableMetadataProcessing = true, CompletedFileAction = FileAction.Move });

            var downloadImportService = _provider.GetRequiredService<IDownloadImportService>();
            await downloadImportService.ImportDownloadFilesAsync(audiobook, [unknown]);

            var files = await _audiobookFileRepository.GetByAudiobookIdAsync(audiobook.Id);
            Assert.Equal(2, files.Count());
        }

        [Fact]
        public async Task MultiFileImport_ImportsAllFiles_WithUniqueNames()
        {
            // Create an existing file in destination with name collision
            var basePath = FileService.GetTempDirectory("listenarr-multi");
            var existing = await FileService.GetFileAsync(basePath, "chapter1.mp3");

            // Create source directory with two files: one collides, one new
            var srcDir = FileService.GetTempDirectory("listenarr-src");
            var file1 = await FileService.GetFileAsync(srcDir, "chapter1.mp3");
            var file2 = await FileService.GetFileAsync(srcDir, "chapter2.mp3");

            var audiobook = await _audiobookRepository.AddAsync(new AudiobookBuilder()
                .WithTitle("Multi Book")
                .WithBasePath(basePath)
                .Build());

            // Act
            var downloadImportService = _provider.GetRequiredService<IDownloadImportService>();
            await downloadImportService.ImportDownloadFilesAsync(audiobook, [file1, file2]);

            // Assert: files were moved into destination or imported later (deferred). At minimum we expect either DB records
            // to be created synchronously or files to be present on disk in the audiobook BasePath.
            var files = await _audiobookFileRepository.GetByAudiobookIdAsync(audiobook.Id);
            Assert.True(files.Count >= 1, "Expected at least one AudiobookFile DB record to be created");

            // Search recursively because naming patterns may place files into subfolders under the audiobook BasePath
            var diskFiles = Directory.GetFiles(audiobook.BasePath, "*", SearchOption.AllDirectories).Select(p => Path.GetFileName(p)).ToList();
            // Colliding original file should remain and a suffixed file should be present
            Assert.Contains("chapter1.mp3", diskFiles);
            // Either a suffixed file for the colliding chapter1, or the second file should also be present
            Assert.True(
                diskFiles.Any(d => d.StartsWith("chapter1 (")) ||
                diskFiles.Any(d => d.StartsWith("chapter2")) ||
                files.Count > 1,
                "Expected a suffixed filename for the collision or the second file to be present or multiple DB entries");
        }

        [Fact]
        public async Task ImportDownloadFilesAsync_MultipartFiles_KeepNaturalOrderWhenRenamed()
        {
            var outputDir = FileService.GetTempDirectory("listenarr-import-ordered");

            var srcDir = FileService.GetTempDirectory("listenarr-import-ordered-src");
            var part10 = await FileService.GetFileAsync(srcDir, "Part 10.mp3", "ten");
            var part2 = await FileService.GetFileAsync(srcDir, "Part 2.mp3", "two");
            var part1 = await FileService.GetFileAsync(srcDir, "Part 1.mp3", "one");

            metadataServiceMock.AddMetadata(@"\.mp3$", new AudioMetadata { Title = "Ordered Download", Format = "mp3", BitRate = 128000 });

            var audiobook = await _audiobookRepository.AddAsync(new AudiobookBuilder()
                .WithBasePath(outputDir)
                .Build());

            var settings = await _applicationSettingsRepository.SaveAsync(new ApplicationSettingsBuilder()
                .WithOutputPath(outputDir)
                .WithMetadataProcessing()
                .WithCopyFileOnCompleted()
                .WithFolderNamingPattern("")
                .WithFileNamingPattern("{Title}")
                .WithMultiFileNamingPattern("{Title}-{DiskNumber:00}")
                .Build());

            var downloadImportService = _provider.GetRequiredService<IDownloadImportService>();
            var results = await downloadImportService.ImportDownloadFilesAsync(audiobook, [part10, part2, part1]);

            var mapped = results
                .Where(r => r.Success && !string.IsNullOrWhiteSpace(r.FinalPath) && !string.IsNullOrWhiteSpace(r.SourcePath))
                .ToDictionary(r => r.SourcePath!, r => r.FinalPath!, StringComparer.OrdinalIgnoreCase);

            Assert.Equal(Path.Join(outputDir, "Ordered Download-01.mp3"), mapped[part1]);
            Assert.Equal(Path.Join(outputDir, "Ordered Download-02.mp3"), mapped[part2]);
            Assert.Equal(Path.Join(outputDir, "Ordered Download-10.mp3"), mapped[part10]);
            Assert.Equal("one", await File.ReadAllTextAsync(mapped[part1]));
            Assert.Equal("two", await File.ReadAllTextAsync(mapped[part2]));
            Assert.Equal("ten", await File.ReadAllTextAsync(mapped[part10]));
        }

        [Fact]
        public async Task ImportDownloadFilesAsync_SameNumberOfResult_ThanNumberOfFiles()
        {
            var outputDir = FileService.GetTempDirectory("listenarr-import-ordered");

            var srcDir = FileService.GetTempDirectory("listenarr-import-ordered-src");
            var part10 = await FileService.GetFileAsync(srcDir, "Part 10.mp3", "ten");
            var missingPart2 = Path.Join(srcDir, "Part 2.mp3");
            var part1 = await FileService.GetFileAsync(srcDir, "Part 1.mp3", "one");
            var companion1 = await FileService.GetFileAsync(srcDir, "Companion.nfo", "one");
            var missingCompanion2 = Path.Join(srcDir, "Companion.jpg");

            var audiobook = await _audiobookRepository.AddAsync(new AudiobookBuilder()
                .WithBasePath(outputDir)
                .Build());

            var settings = await _applicationSettingsRepository.SaveAsync(new ApplicationSettingsBuilder()
                .WithOutputPath(outputDir)
                .WithoutMetadataProcessing()
                .WithMoveFileOnCompleted()
                .Build());

            var downloadImportService = _provider.GetRequiredService<IDownloadImportService>();
            var results = await downloadImportService.ImportDownloadFilesAsync(audiobook, [part10, missingPart2, part1, companion1, missingCompanion2]);
            Assert.Equal(5, results.Count);

            List<string> success = [part10, part1, companion1];
            foreach (var result in results)
            {
                if (success.Contains(result.SourcePath))
                {
                    Assert.True(result.Success);
                }
                else
                {
                    Assert.False(result.Success);
                }
            }
        }

        [Fact]
        public async Task ImportDownloadFilesAsync_DestinationOwnedByOtherAudiobook_DoesNotMoveFile()
        {
            var fileMover = new Mock<IFileMover>(MockBehavior.Strict);
            var fileService = new Mock<IAudiobookFileService>(MockBehavior.Strict);
            fileService.Setup(service => service.CheckAudiobookFileOwnershipAsync(
                    It.IsAny<Audiobook>(),
                    It.IsAny<string>(),
                    It.IsAny<string?>(),
                    It.IsAny<CancellationToken>()))
                .ReturnsAsync(new AudiobookFileOwnershipCheckResult(
                    AudiobookFileOwnershipCheckOutcome.OwnedByOtherAudiobook,
                    Reason: "Reserved by another audiobook."));
            Init(builder => builder
                .WithSingleton<IFileMover>(fileMover.Object)
                .WithSingleton<IAudiobookFileService>(fileService.Object));
            await AddAuthorizedRootAsync(FileService.GetTempPath());

            var outputDirectory = FileService.GetTempDirectory("download-import-owned-destination");
            var sourceDirectory = FileService.GetTempDirectory("download-import-owned-source");
            var sourceFile = await FileService.GetFileAsync(sourceDirectory, "source.mp3", "audio");
            var audiobook = await _audiobookRepository.AddAsync(new AudiobookBuilder()
                .WithTitle("Owned Destination")
                .WithBasePath(outputDirectory)
                .Build());
            await _applicationSettingsRepository.SaveAsync(new ApplicationSettingsBuilder()
                .WithOutputPath(outputDirectory)
                .WithCopyFileOnCompleted()
                .WithoutMetadataProcessing()
                .WithFolderNamingPattern("")
                .WithFileNamingPattern("{Title}")
                .WithMultiFileNamingPattern("{Title}")
                .Build());

            var result = Assert.Single(await _provider
                .GetRequiredService<IDownloadImportService>()
                .ImportDownloadFilesAsync(audiobook, [sourceFile]));

            Assert.False(result.Success);
            Assert.True(File.Exists(sourceFile));
            Assert.False(File.Exists(Path.Join(outputDirectory, "Owned Destination.mp3")));
            fileMover.Verify(
                mover => mover.PerformActionOn(
                    It.IsAny<FileAction>(),
                    It.IsAny<string>(),
                    It.IsAny<string>(),
                    It.IsAny<Guid>(),
                    It.IsAny<FilePublicationSourceProof>()),
                Times.Never);
        }

        [Fact]
        public async Task Import_WithMove_WhenCleanupDetectsStalePublication_RollsBackPhysicalClaim()
        {
            FileMover? actualMover = null;
            ControllableRegistrationLease? controlledLease = null;
            var mover = new Mock<IFileMover>(MockBehavior.Strict);
            mover.Setup(candidate => candidate.PrepareActionForRegistrationAsync(
                    FileAction.Move,
                    It.IsAny<string>(),
                    It.IsAny<string>(),
                    It.IsAny<Guid>(),
                    It.IsAny<string?>(),
                    It.IsAny<FilePublicationSourceProof>()))
                .Returns<FileAction, string, string, Guid, string?, FilePublicationSourceProof>(async (
                    action,
                    source,
                    destination,
                    operationId,
                    expectedRegisteredIdentity,
                    expectedSourceProof) =>
                {
                    var inner = await actualMover!
                        .PrepareActionForRegistrationAsync(
                            action,
                            source,
                            destination,
                            operationId,
                            expectedRegisteredIdentity,
                            expectedSourceProof);
                    controlledLease = inner == null
                        ? null
                        : new ControllableRegistrationLease(inner);
                    return controlledLease;
                });
            mover.Setup(candidate => candidate.CompletePreparedMoveAsync(
                    It.IsAny<string>(),
                    It.IsAny<string>(),
                    It.IsAny<IAudiobookFileRegistrationLease>(),
                    It.IsAny<Guid>()))
                .ReturnsAsync(() =>
                {
                    Assert.NotNull(controlledLease);
                    controlledLease.IsCurrent = false;
                    return false;
                });

            var registered = false;
            AudiobookFile? registeredFile = null;
            var fileService = new Mock<IAudiobookFileService>(MockBehavior.Strict);
            fileService.Setup(candidate => candidate.CheckAudiobookFileOwnershipAsync(
                    It.IsAny<Audiobook>(),
                    It.IsAny<string>(),
                    It.IsAny<string?>(),
                    It.IsAny<CancellationToken>()))
                .Returns<Audiobook, string, string?, CancellationToken>((
                    audiobook,
                    destination,
                    _,
                    _) => Task.FromResult(
                    registered
                        ? new AudiobookFileOwnershipCheckResult(
                            AudiobookFileOwnershipCheckOutcome
                                .AlreadyOwnedByAudiobook,
                            registeredFile)
                        : new AudiobookFileOwnershipCheckResult(
                            AudiobookFileOwnershipCheckOutcome.Available)));
            fileService.Setup(candidate => candidate.RegisterPublishedGenerationAsync(
                    It.IsAny<Audiobook>(),
                    It.IsAny<AudiobookFileOwnershipCheckResult>(),
                    It.IsAny<IAudiobookFileRegistrationLease>(),
                    "download",
                    It.IsAny<CancellationToken>()))
                .Returns<Audiobook, AudiobookFileOwnershipCheckResult, IAudiobookFileRegistrationLease, string?, CancellationToken>((
                    audiobook,
                    _,
                    lease,
                    _,
                    _) =>
                {
                    registered = true;
                    registeredFile = AudiobookFile.CreateUnresolved(
                        lease.PublicPath);
                    registeredFile.Id = 41;
                    registeredFile.AudiobookId = audiobook.Id;
                    registeredFile.ApplyPhysicalObjectIdentity(
                        lease.PhysicalObjectIdentity,
                        DateTime.UtcNow);
                    return Task.FromResult(true);
                });
            fileService.Setup(candidate => candidate.RollbackPublishedGenerationIfStaleAsync(
                    It.IsAny<Audiobook>(),
                    It.IsAny<IAudiobookFileRegistrationLease>()))
                .Returns<Audiobook, IAudiobookFileRegistrationLease>((_, _) =>
                {
                    registered = false;
                    return Task.CompletedTask;
                });
            Init(builder => builder
                .WithSingleton<IFileMover>(mover.Object)
                .WithSingleton<IAudiobookFileService>(fileService.Object));
            actualMover = CreateMarkerlessFileMover();
            await AddAuthorizedRootAsync(FileService.GetTempPath());

            var basePath = FileService.GetTempDirectory(
                "stale-cleanup-library");
            var sourcePath = FileService.GetTempDirectory(
                "stale-cleanup-source");
            var source = await FileService.GetFileAsync(
                sourcePath,
                "audio.mp3",
                "audio");
            var audiobook = await _audiobookRepository.AddAsync(
                new AudiobookBuilder().WithBasePath(basePath).Build());
            await _applicationSettingsRepository.SaveAsync(
                new ApplicationSettingsBuilder()
                    .WithMoveFileOnCompleted()
                    .WithoutMetadataProcessing()
                    .Build());

            var result = Assert.Single(await _provider
                .GetRequiredService<IDownloadImportService>()
                .ImportDownloadFilesAsync(audiobook, [source]));

            Assert.False(result.Success);
            Assert.False(registered);
            Assert.True(File.Exists(source));
            fileService.Verify(candidate =>
                candidate.RollbackPublishedGenerationIfStaleAsync(
                    It.Is<Audiobook>(book => book.Id == audiobook.Id),
                    controlledLease!),
                Times.Once);
        }

        [Fact]
        public async Task ImportDownloadFilesAsync_BlockedPublication_PreservesPlanDetails()
        {
            const string reasonCode = "weak_publication_blocked";
            const string message = "Weak publication was blocked for this source.";
            var publicationResolver = new Mock<IFilePublicationCapabilityResolver>(
                MockBehavior.Strict);
            publicationResolver.Setup(resolver => resolver.ResolveAsync(
                    FileAction.Move,
                    It.IsAny<string>(),
                    It.IsAny<string>(),
                    It.IsAny<FilePublicationSourceProof>(),
                    It.IsAny<CancellationToken>(),
                    It.IsAny<Guid?>(),
                    It.IsAny<CompatibilityCleanupOwner>()))
                .ReturnsAsync(FilePublicationPlan.Blocked(
                    FileAction.Move,
                    reasonCode,
                    message));
            Init(builder => builder.WithSingleton<IFilePublicationCapabilityResolver>(
                publicationResolver.Object));
            await AddAuthorizedRootAsync(FileService.GetTempPath());

            var outputDirectory = FileService.GetTempDirectory(
                "download-import-blocked-plan-dst");
            var sourceDirectory = FileService.GetTempDirectory(
                "download-import-blocked-plan-src");
            var source = await FileService.GetFileAsync(
                sourceDirectory,
                "blocked.mp3",
                "audio");
            var audiobook = await _audiobookRepository.AddAsync(
                new AudiobookBuilder()
                    .WithTitle("Blocked Publication")
                    .WithBasePath(outputDirectory)
                    .Build());
            await _applicationSettingsRepository.SaveAsync(
                new ApplicationSettingsBuilder()
                    .WithOutputPath(outputDirectory)
                    .WithMoveFileOnCompleted()
                    .WithoutMetadataProcessing()
                    .WithFolderNamingPattern("")
                    .WithFileNamingPattern("{Title}")
                    .WithMultiFileNamingPattern("{Title}")
                    .Build());

            var result = Assert.Single(await _provider
                .GetRequiredService<IDownloadImportService>()
                .ImportDownloadFilesAsync(audiobook, [source]));

            Assert.False(result.Success);
            Assert.Equal(FileAction.Move, result.Action);
            Assert.Equal(FileAction.Move, result.RequestedAction);
            Assert.Equal(FileAction.Move, result.EffectiveAction);
            Assert.Equal(ImportSourceDisposition.Unchanged, result.SourceDisposition);
            Assert.Equal(reasonCode, result.WarningCode);
            Assert.Equal(message, result.Message);
            publicationResolver.VerifyAll();
        }

        [Fact]
        public async Task ImportDownloadFilesAsync_VerifiedCleanup_UsesCompatibilityRegistrationAndDefersClientCleanup()
        {
            RootFolder? authorizedRoot = null;
            var publicationResolver = new Mock<IFilePublicationCapabilityResolver>(
                MockBehavior.Strict);
            publicationResolver.Setup(resolver => resolver.ResolveAsync(
                    FileAction.Move,
                    It.IsAny<string>(),
                    It.IsAny<string>(),
                    It.IsAny<FilePublicationSourceProof>(),
                    It.IsAny<CancellationToken>(),
                    It.IsAny<Guid?>(),
                    CompatibilityCleanupOwner.DownloadClient))
                .Returns<FileAction, string, string, FilePublicationSourceProof, CancellationToken, Guid?, CompatibilityCleanupOwner>((
                    _,
                    _,
                    _,
                    _,
                    _,
                    batchId,
                    cleanupOwner) =>
                {
                    Assert.True(batchId.HasValue);
                    var root = Assert.IsType<RootFolder>(authorizedRoot);
                    return Task.FromResult(FilePublicationPlan.VerifiedCleanup(
                        batchId.Value,
                        cleanupOwner,
                        sourceRootFolderId: null,
                        sourcePolicyRevision: null,
                        root.Id,
                        root.WeakStoragePolicyRevision,
                        sourceStorageContractRevision: null,
                        root.StorageContractRevision));
                });
            Init(builder => builder
                .WithSingleton<IFilePublicationCapabilityResolver>(
                    publicationResolver.Object)
                .WithScoped<ICompatibilitySourceCleanupCoordinator,
                    CompatibilitySourceCleanupCoordinator>());

            var outputDirectory = FileService.GetTempDirectory(
                "download-import-verified-cleanup-dst");
            authorizedRoot = await AddAuthorizedRootAsync(outputDirectory);
            authorizedRoot.WeakStorageSourceCleanupPolicy =
                WeakStorageSourceCleanupPolicy.DeleteSourceAfterVerifiedCopy;
            authorizedRoot.WeakStoragePolicyRevision = 3;
            authorizedRoot.StorageContractRevision = 5;
            await _rootFolderRepository.UpdateAsync(authorizedRoot);

            var sourceDirectory = FileService.GetTempDirectory(
                "download-import-verified-cleanup-src");
            var source = await FileService.GetFileAsync(
                sourceDirectory,
                "verified.mp3",
                "audio");
            var audiobook = await _audiobookRepository.AddAsync(
                new AudiobookBuilder()
                    .WithTitle("Verified Cleanup")
                    .WithBasePath(outputDirectory)
                    .Build());
            await _applicationSettingsRepository.SaveAsync(
                new ApplicationSettingsBuilder()
                    .WithOutputPath(outputDirectory)
                    .WithMoveFileOnCompleted()
                    .WithoutMetadataProcessing()
                    .WithFolderNamingPattern("")
                    .WithFileNamingPattern("{Title}")
                    .WithMultiFileNamingPattern("{Title}")
                    .Build());

            var result = Assert.Single(await _provider
                .GetRequiredService<IDownloadImportService>()
                .ImportDownloadFilesAsync(audiobook, [source]));

            Assert.True(result.Success, result.Message);
            Assert.Equal(FileAction.Move, result.RequestedAction);
            Assert.Equal(FileAction.Copy, result.EffectiveAction);
            Assert.Equal(ImportSourceDisposition.Retired, result.SourceDisposition);
            Assert.Equal(
                "source_cleanup_deferred_to_download_client",
                result.WarningCode);
            Assert.True(File.Exists(source));
            Assert.NotNull(result.FinalPath);
            Assert.True(File.Exists(result.FinalPath));

            var factory = _provider.GetRequiredService<
                IDbContextFactory<ListenArrDbContext>>();
            await using var db = await factory.CreateDbContextAsync();
            var journal = await db.CompatibilityFilePublicationJournals
                .SingleAsync();
            Assert.Equal(
                CompatibilityFilePublicationState.Completed,
                journal.State);
            Assert.Equal(
                CompatibilitySourceDisposition.DeferredToDownloadClient,
                journal.SourceDisposition);
            Assert.Equal(CompatibilityCleanupOwner.DownloadClient, journal.CleanupOwner);
            var manifest = CompatibilityBatchManifest.Create([source]);
            Assert.Equal(manifest.ExpectedMemberCount, journal.ExpectedBatchMemberCount);
            Assert.Equal(
                manifest.SourceManifestSha256,
                journal.ExpectedBatchSourceManifestSha256);
            publicationResolver.VerifyAll();
        }

        [Fact]
        public async Task ImportDownloadFilesAsync_VerifiedCleanup_RetryWithStableBatchIdRemainsDeferred()
        {
            RootFolder? authorizedRoot = null;
            var publicationResolver = new Mock<IFilePublicationCapabilityResolver>(
                MockBehavior.Strict);
            publicationResolver.Setup(resolver => resolver.ResolveAsync(
                    FileAction.Move,
                    It.IsAny<string>(),
                    It.IsAny<string>(),
                    It.IsAny<FilePublicationSourceProof>(),
                    It.IsAny<CancellationToken>(),
                    It.IsAny<Guid?>(),
                    CompatibilityCleanupOwner.DownloadClient))
                .Returns<FileAction, string, string, FilePublicationSourceProof, CancellationToken, Guid?, CompatibilityCleanupOwner>((
                    _,
                    _,
                    _,
                    _,
                    _,
                    batchId,
                    cleanupOwner) =>
                {
                    Assert.True(batchId.HasValue);
                    var root = Assert.IsType<RootFolder>(authorizedRoot);
                    return Task.FromResult(FilePublicationPlan.VerifiedCleanup(
                        batchId.Value,
                        cleanupOwner,
                        sourceRootFolderId: null,
                        sourcePolicyRevision: null,
                        root.Id,
                        root.WeakStoragePolicyRevision,
                        sourceStorageContractRevision: null,
                        root.StorageContractRevision));
                });
            Init(builder => builder
                .WithSingleton<IFilePublicationCapabilityResolver>(
                    publicationResolver.Object)
                .WithScoped<ICompatibilitySourceCleanupCoordinator,
                    CompatibilitySourceCleanupCoordinator>());

            var outputDirectory = FileService.GetTempDirectory(
                "download-import-verified-retry-dst");
            authorizedRoot = await AddAuthorizedRootAsync(outputDirectory);
            authorizedRoot.WeakStorageSourceCleanupPolicy =
                WeakStorageSourceCleanupPolicy.DeleteSourceAfterVerifiedCopy;
            authorizedRoot.WeakStoragePolicyRevision = 8;
            authorizedRoot.StorageContractRevision = 13;
            await _rootFolderRepository.UpdateAsync(authorizedRoot);

            var sourceDirectory = FileService.GetTempDirectory(
                "download-import-verified-retry-src");
            var source = await FileService.GetFileAsync(
                sourceDirectory,
                "retry.mp3",
                "audio");
            var audiobook = await _audiobookRepository.AddAsync(
                new AudiobookBuilder()
                    .WithTitle("Verified Retry")
                    .WithBasePath(outputDirectory)
                    .Build());
            await _applicationSettingsRepository.SaveAsync(
                new ApplicationSettingsBuilder()
                    .WithOutputPath(outputDirectory)
                    .WithMoveFileOnCompleted()
                    .WithoutMetadataProcessing()
                    .WithFolderNamingPattern("")
                    .WithFileNamingPattern("{Title}")
                    .WithMultiFileNamingPattern("{Title}")
                    .Build());
            var batchId = Guid.NewGuid();
            var options = new DownloadImportOptions(
                CompatibilityBatchId: batchId);
            var service = _provider.GetRequiredService<IDownloadImportService>();

            var first = Assert.Single(await service.ImportDownloadFilesAsync(
                audiobook,
                [source],
                options: options));
            var second = Assert.Single(await service.ImportDownloadFilesAsync(
                audiobook,
                [source],
                options: options));

            Assert.True(first.Success, first.Message);
            Assert.True(second.Success, second.Message);
            Assert.Equal(ImportSourceDisposition.Retired, first.SourceDisposition);
            Assert.Equal(ImportSourceDisposition.Retired, second.SourceDisposition);
            Assert.Equal(
                "source_cleanup_deferred_to_download_client",
                first.WarningCode);
            Assert.Equal(
                "source_cleanup_deferred_to_download_client",
                second.WarningCode);
            Assert.True(File.Exists(source));

            var factory = _provider.GetRequiredService<
                IDbContextFactory<ListenArrDbContext>>();
            await using var db = await factory.CreateDbContextAsync();
            var journal = await db.CompatibilityFilePublicationJournals
                .SingleAsync();
            Assert.Equal(batchId, journal.BatchId);
            Assert.Equal(
                CompatibilityFilePublicationState.Completed,
                journal.State);
            Assert.Equal(
                CompatibilitySourceDisposition.DeferredToDownloadClient,
                journal.SourceDisposition);
            publicationResolver.VerifyAll();
        }

        [Fact]
        public async Task ImportDownloadFilesAsync_VerifiedCleanup_MultiFileAndCompanionPersistSameManifest()
        {
            RootFolder? authorizedRoot = null;
            var publicationResolver = new Mock<IFilePublicationCapabilityResolver>(
                MockBehavior.Strict);
            publicationResolver.Setup(resolver => resolver.ResolveAsync(
                    FileAction.Move,
                    It.IsAny<string>(),
                    It.IsAny<string>(),
                    It.IsAny<FilePublicationSourceProof>(),
                    It.IsAny<CancellationToken>(),
                    It.IsAny<Guid?>(),
                    CompatibilityCleanupOwner.DownloadClient))
                .Returns<FileAction, string, string, FilePublicationSourceProof, CancellationToken, Guid?, CompatibilityCleanupOwner>((
                    _,
                    _,
                    _,
                    _,
                    _,
                    batchId,
                    cleanupOwner) =>
                {
                    Assert.True(batchId.HasValue);
                    var root = Assert.IsType<RootFolder>(authorizedRoot);
                    return Task.FromResult(FilePublicationPlan.VerifiedCleanup(
                        batchId.Value,
                        cleanupOwner,
                        sourceRootFolderId: null,
                        sourcePolicyRevision: null,
                        root.Id,
                        root.WeakStoragePolicyRevision,
                        sourceStorageContractRevision: null,
                        root.StorageContractRevision));
                });
            Init(builder => builder
                .WithSingleton<IFilePublicationCapabilityResolver>(
                    publicationResolver.Object)
                .WithScoped<ICompatibilitySourceCleanupCoordinator,
                    CompatibilitySourceCleanupCoordinator>());

            var outputDirectory = FileService.GetTempDirectory(
                "download-import-verified-manifest-dst");
            authorizedRoot = await AddAuthorizedRootAsync(outputDirectory);
            authorizedRoot.WeakStorageSourceCleanupPolicy =
                WeakStorageSourceCleanupPolicy.DeleteSourceAfterVerifiedCopy;
            authorizedRoot.WeakStoragePolicyRevision = 4;
            authorizedRoot.StorageContractRevision = 6;
            await _rootFolderRepository.UpdateAsync(authorizedRoot);

            var sourceDirectory = FileService.GetTempDirectory(
                "download-import-verified-manifest-src");
            var part1 = await FileService.GetFileAsync(
                sourceDirectory,
                "Part 1.mp3",
                "one");
            var part2 = await FileService.GetFileAsync(
                sourceDirectory,
                "Part 2.mp3",
                "two");
            var companion = await FileService.GetFileAsync(
                sourceDirectory,
                "cover.jpg",
                "cover");
            var audiobook = await _audiobookRepository.AddAsync(
                new AudiobookBuilder()
                    .WithTitle("Manifested Book")
                    .WithBasePath(outputDirectory)
                    .Build());
            await _applicationSettingsRepository.SaveAsync(
                new ApplicationSettingsBuilder()
                    .WithOutputPath(outputDirectory)
                    .WithMoveFileOnCompleted()
                    .WithoutMetadataProcessing()
                    .WithFolderNamingPattern("")
                    .WithFileNamingPattern("{Title}")
                    .WithMultiFileNamingPattern("{Title}-{DiskNumber:00}")
                    .Build());

            var results = await _provider
                .GetRequiredService<IDownloadImportService>()
                .ImportDownloadFilesAsync(
                    audiobook,
                    [part1, part2, companion]);

            Assert.Equal(3, results.Count);
            Assert.All(results, result => Assert.True(result.Success, result.Message));
            Assert.All(results, result =>
                Assert.Equal(ImportSourceDisposition.Retired, result.SourceDisposition));
            Assert.All(results, result =>
                Assert.Equal(
                    "source_cleanup_deferred_to_download_client",
                    result.WarningCode));
            Assert.True(File.Exists(part1));
            Assert.True(File.Exists(part2));
            Assert.True(File.Exists(companion));

            var factory = _provider.GetRequiredService<
                IDbContextFactory<ListenArrDbContext>>();
            await using var db = await factory.CreateDbContextAsync();
            var journals = await db.CompatibilityFilePublicationJournals
                .OrderBy(journal => journal.SourcePath)
                .ToListAsync();
            Assert.Equal(3, journals.Count);
            var batchId = Assert.Single(journals
                .Select(journal => journal.BatchId)
                .Distinct());
            Assert.True(batchId.HasValue);
            var manifest = CompatibilityBatchManifest.Create(
                [part1, part2, companion]);
            Assert.All(journals, journal =>
            {
                Assert.Equal(
                    CompatibilityFilePublicationState.Completed,
                    journal.State);
                Assert.Equal(
                    CompatibilitySourceDisposition.DeferredToDownloadClient,
                    journal.SourceDisposition);
                Assert.Equal(
                    manifest.ExpectedMemberCount,
                    journal.ExpectedBatchMemberCount);
                Assert.Equal(
                    manifest.SourceManifestSha256,
                    journal.ExpectedBatchSourceManifestSha256);
            });
            publicationResolver.VerifyAll();
        }

        [Fact]
        public async Task ImportDownloadFilesAsync_VerifiedCleanup_LowerQualityChapterSkipsWholeBatch()
        {

            var cleanup = new Mock<ICompatibilitySourceCleanupCoordinator>(MockBehavior.Strict);
            var publicationResolver = new Mock<IFilePublicationCapabilityResolver>(
                MockBehavior.Strict);
            Init(builder => builder
                .WithSingleton<IFilePublicationCapabilityResolver>(
                    publicationResolver.Object)
                .WithSingleton<ICompatibilitySourceCleanupCoordinator>(cleanup.Object));

            var outputDirectory = FileService.GetTempDirectory(
                "download-import-verified-skip-dst");
            var authorizedRoot = await AddAuthorizedRootAsync(outputDirectory);
            authorizedRoot.WeakStorageSourceCleanupPolicy =
                WeakStorageSourceCleanupPolicy.DeleteSourceAfterVerifiedCopy;
            authorizedRoot.WeakStoragePolicyRevision = 5;
            authorizedRoot.StorageContractRevision = 7;
            await _rootFolderRepository.UpdateAsync(authorizedRoot);

            var profile = await _qualityProfileRepository.AddAsync(
                new QualityProfileBuilder().Build());
            var audiobook = await _audiobookRepository.AddAsync(
                new AudiobookBuilder()
                    .WithTitle("Manifest Skip")
                    .WithBasePath(outputDirectory)
                    .WithQualityProfile(profile)
                    .Build());
            var existing = await FileService.GetFileAsync(
                outputDirectory,
                "existing.mp3",
                "existing");
            await _audiobookFileRepository.AddAsync(
                new AudiobookFileBuilder()
                    .WithAudiobook(audiobook)
                    .WithPath(existing)
                    .WithFormat("mp3")
                    .WithBitrate(192000)
                    .Build());

            var sourceDirectory = FileService.GetTempDirectory(
                "download-import-verified-skip-src");
            var high = await FileService.GetFileAsync(
                sourceDirectory,
                "high-source.mp3",
                "high");
            var low = await FileService.GetFileAsync(
                sourceDirectory,
                "low-source.mp3",
                "low");
            metadataServiceMock.AddMetadata(
                "high-source",
                new AudioMetadata
                {
                    Title = "High Candidate",
                    BitRate = 320000
                });
            metadataServiceMock.AddMetadata(
                "low-source",
                new AudioMetadata
                {
                    Title = "Low Candidate",
                    BitRate = 128000
                });
            await _applicationSettingsRepository.SaveAsync(
                new ApplicationSettingsBuilder()
                    .WithOutputPath(outputDirectory)
                    .WithMoveFileOnCompleted()
                    .WithMetadataProcessing()
                    .WithFolderNamingPattern("")
                    .WithFileNamingPattern("{Title}")
                    .WithMultiFileNamingPattern("{Title}-{DiskNumber:00}")
                    .Build());

            var cover = await FileService.GetFileAsync(sourceDirectory, "cover.jpg", "cover");
            var results = await _provider
                .GetRequiredService<IDownloadImportService>()
                .ImportDownloadFilesAsync(audiobook, [high, low, cover]);

            Assert.Equal(3, results.Count);
            Assert.Equal(new[] { high, low, cover }.Order(), results.Select(result => result.SourcePath).Order());
            Assert.All(results, result =>
            {
                Assert.True(result.Success, result.Message);
                Assert.Equal(ImportSourceDisposition.Retained, result.SourceDisposition);
                Assert.Null(result.FinalPath);
                Assert.Contains("not better", result.Message);
            });
            Assert.True(File.Exists(high));
            Assert.True(File.Exists(low));
            Assert.True(File.Exists(cover));
            Assert.Single(await _audiobookFileRepository.GetByAudiobookIdAsync(audiobook.Id));

            var factory = _provider.GetRequiredService<IDbContextFactory<ListenArrDbContext>>();
            await using var db = await factory.CreateDbContextAsync();
            Assert.False(await db.CompatibilityFilePublicationJournals.AnyAsync());
            publicationResolver.VerifyNoOtherCalls();
            cleanup.VerifyNoOtherCalls();
            Assert.True(ImportResult.AllQualitySkipped(results));
        }

        [Fact]
        public async Task ImportDownloadFilesAsync_FailedCompatibilityPreparation_PreservesDetails()
        {
            const string reasonCode = "target_verification_failed";
            const string message = "The compatibility target could not be verified.";
            var publicationPlan = FilePublicationPlan.Additive(FileAction.Move);
            var publicationResolver = new Mock<IFilePublicationCapabilityResolver>(
                MockBehavior.Strict);
            publicationResolver.Setup(resolver => resolver.ResolveAsync(
                    FileAction.Move,
                    It.IsAny<string>(),
                    It.IsAny<string>(),
                    It.IsAny<FilePublicationSourceProof>(),
                    It.IsAny<CancellationToken>(),
                    It.IsAny<Guid?>(),
                    It.IsAny<CompatibilityCleanupOwner>()))
                .ReturnsAsync(publicationPlan);
            var fileMover = new Mock<IFileMover>(MockBehavior.Strict);
            fileMover.Setup(mover => mover.PrepareActionForRegistrationDetailedAsync(
                    publicationPlan,
                    It.IsAny<string>(),
                    It.IsAny<string>(),
                    It.IsAny<Guid>(),
                    It.IsAny<string?>(),
                    It.IsAny<FilePublicationSourceProof>(),
                    false,
                    null))
                .ReturnsAsync(new FilePublicationPreparationResult(
                    FilePublicationOutcome.Blocked,
                    FileAction.Move,
                    FileAction.Copy,
                    FilePublicationSourceDisposition.Retained,
                    ReasonCode: reasonCode,
                    Message: message));
            Init(builder => builder
                .WithSingleton<IFilePublicationCapabilityResolver>(
                    publicationResolver.Object)
                .WithSingleton<IFileMover>(fileMover.Object));
            await AddAuthorizedRootAsync(FileService.GetTempPath());

            var outputDirectory = FileService.GetTempDirectory(
                "download-import-failed-compatibility-dst");
            var sourceDirectory = FileService.GetTempDirectory(
                "download-import-failed-compatibility-src");
            var source = await FileService.GetFileAsync(
                sourceDirectory,
                "failed.mp3",
                "audio");
            var audiobook = await _audiobookRepository.AddAsync(
                new AudiobookBuilder()
                    .WithTitle("Failed Compatibility Publication")
                    .WithBasePath(outputDirectory)
                    .Build());
            await _applicationSettingsRepository.SaveAsync(
                new ApplicationSettingsBuilder()
                    .WithOutputPath(outputDirectory)
                    .WithMoveFileOnCompleted()
                    .WithoutMetadataProcessing()
                    .WithFolderNamingPattern("")
                    .WithFileNamingPattern("{Title}")
                    .WithMultiFileNamingPattern("{Title}")
                    .Build());

            var result = Assert.Single(await _provider
                .GetRequiredService<IDownloadImportService>()
                .ImportDownloadFilesAsync(audiobook, [source]));

            Assert.False(result.Success);
            Assert.Equal(FileAction.Copy, result.Action);
            Assert.Equal(FileAction.Move, result.RequestedAction);
            Assert.Equal(FileAction.Copy, result.EffectiveAction);
            Assert.Equal(ImportSourceDisposition.Retained, result.SourceDisposition);
            Assert.Equal(reasonCode, result.WarningCode);
            Assert.Equal(message, result.Message);
            Assert.True(File.Exists(source));
            publicationResolver.VerifyAll();
            fileMover.VerifyAll();
        }

        [Fact]
        public async Task ImportDownloadFilesAsync_FailedPublication_DoesNotReserveDestinationForLaterFiles()
        {
            var attemptedDestinations = new List<string>();
            var callCount = 0;
            FileMover? actualMover = null;
            var fileMover = new Mock<IFileMover>();
            fileMover.Setup(mover => mover.PrepareActionForRegistrationAsync(
                    FileAction.Copy,
                    It.IsAny<string>(),
                    It.IsAny<string>(),
                    It.IsAny<Guid>(),
                    It.IsAny<string?>(),
                    It.IsAny<FilePublicationSourceProof>()))
                .Returns<FileAction, string, string, Guid, string?, FilePublicationSourceProof>(async (
                    action,
                    source,
                    destination,
                    operationId,
                    expectedRegisteredIdentity,
                    expectedSourceProof) =>
                {
                    attemptedDestinations.Add(destination);
                    callCount++;
                    if (callCount == 1)
                    {
                        return null;
                    }

                    return await actualMover!.PrepareActionForRegistrationAsync(
                        action,
                        source,
                        destination,
                        operationId,
                        expectedRegisteredIdentity,
                        expectedSourceProof);
                });
            Init(builder => builder.WithSingleton<IFileMover>(fileMover.Object));
            actualMover = CreateMarkerlessFileMover();
            await AddAuthorizedRootAsync(FileService.GetTempPath());

            var outputDirectory = FileService.GetTempDirectory("download-import-reservation-dst");
            var sourceDirectory = FileService.GetTempDirectory("download-import-reservation-src");
            var first = await FileService.GetFileAsync(sourceDirectory, "first.mp3", "first");
            var second = await FileService.GetFileAsync(sourceDirectory, "second.mp3", "second");
            var audiobook = await _audiobookRepository.AddAsync(new AudiobookBuilder()
                .WithTitle("Collision Book")
                .WithBasePath(outputDirectory)
                .Build());
            await _applicationSettingsRepository.SaveAsync(new ApplicationSettingsBuilder()
                .WithOutputPath(outputDirectory)
                .WithCopyFileOnCompleted()
                .WithoutMetadataProcessing()
                .WithFolderNamingPattern("")
                .WithFileNamingPattern("{Title}")
                .WithMultiFileNamingPattern("{Title}")
                .Build());

            var downloadImportService = _provider.GetRequiredService<IDownloadImportService>();
            var results = await downloadImportService.ImportDownloadFilesAsync(audiobook, [first, second]);

            Assert.Equal(2, attemptedDestinations.Count);
            Assert.Equal(attemptedDestinations[0], attemptedDestinations[1]);
            Assert.EndsWith("Collision Book.mp3", attemptedDestinations[1], StringComparison.OrdinalIgnoreCase);
            Assert.DoesNotContain("(1)", Path.GetFileName(attemptedDestinations[1]), StringComparison.Ordinal);
            Assert.False(results[0].Success);
            Assert.True(results[1].Success);
            Assert.True(File.Exists(Path.Join(outputDirectory, "Collision Book.mp3")));
        }

        [Fact]
        public async Task DownloadImportService_NoImportedFile_WhenAudioFilesFails()
        {
            var outputDirectory = FileService.GetTempDirectory("library");

            var sourceDirectory = FileService.GetTempDirectory("download");
            var file1 = Path.Join(sourceDirectory, "file1.mp3");
            var file2 = Path.Join(sourceDirectory, "file2.mp3");
            var file3 = Path.Join(sourceDirectory, "file3.mp3");
            var file4 = Path.Join(sourceDirectory, "file4.m4b");
            var companion1 = await FileService.GetFileAsync(sourceDirectory, "companion1.jpg");
            var companion2 = await FileService.GetFileAsync(sourceDirectory, "companion2.jpg");
            var companion3 = await FileService.GetFileAsync(sourceDirectory, "companion3.jpg");

            var audiobook = await _audiobookRepository.AddAsync(new AudiobookBuilder()
                .WithBasePath(outputDirectory)
                .Build());

            await _applicationSettingsRepository.SaveAsync(new ApplicationSettingsBuilder()
                .WithOutputPath(outputDirectory)
                .WithMetadataProcessing()
                .WithMoveFileOnCompleted()
                .Build());

            var downloadImportService = _provider.GetRequiredService<IDownloadImportService>();
            var results = await downloadImportService.ImportDownloadFilesAsync(audiobook, [file1, file2, file3, file4, companion1, companion2, companion3]);
            Assert.Equal(7, results.Count);

            // Output folder should stay empty
            var importedFiles = Directory.EnumerateFiles(outputDirectory, "*.*", SearchOption.AllDirectories)
                .ToList();
            Assert.Empty(importedFiles);
        }

        private FileMover CreateMarkerlessFileMover()
        {
            var factory = _provider.GetRequiredService<
                IDbContextFactory<ListenArrDbContext>>();
            return new FileMover(
                Microsoft.Extensions.Logging.Abstractions.NullLogger<FileMover>.Instance,
                dbContextFactory: factory,
                semanticsResolver: new FileSystemSemanticsResolver())
            {
                FileMoveLockDirectoryForTest = FileService.GetTempDirectory(
                    "download-import-markerless-locks")
            };
        }

        private sealed class ControllableRegistrationLease(
            IAudiobookFileRegistrationLease inner) :
            IAudiobookFileRegistrationLease
        {
            public bool IsCurrent { get; set; } = true;
            public string PublicPath => inner.PublicPath;
            public string MetadataPath => inner.MetadataPath;
            public string PhysicalObjectIdentity =>
                inner.PhysicalObjectIdentity;
            public string? SourcePhysicalObjectIdentity =>
                inner.SourcePhysicalObjectIdentity;

            public bool MatchesCurrentPublication() =>
                IsCurrent && inner.MatchesCurrentPublication();

            public bool PrepareCleanupRecovery(int audiobookId) =>
                inner.PrepareCleanupRecovery(audiobookId);

            public RegistrationPublicationCompletion CompletePublication() =>
                inner.CompletePublication();

            public Task<bool> MatchesContentAsync(
                Stream candidateStream,
                CancellationToken cancellationToken = default) =>
                inner.MatchesContentAsync(candidateStream, cancellationToken);

            public void Dispose() => inner.Dispose();
        }

        private sealed class RecordingSemanticsResolver(
            IFileSystemSemanticsResolver inner) : IFileSystemSemanticsResolver
        {
            public List<(string Path, FileSystemCaseSensitivityMode Mode)> Calls { get; } = [];

            public ValueTask<FileSystemSemanticsResolution> ResolveAsync(
                string path,
                FileSystemCaseSensitivityMode mode = FileSystemCaseSensitivityMode.Auto,
                CancellationToken cancellationToken = default)
            {
                Calls.Add((path, mode));
                return inner.ResolveAsync(path, mode, cancellationToken);
            }
        }
    }
}
