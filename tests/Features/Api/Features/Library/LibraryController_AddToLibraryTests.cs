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
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Logging.Abstractions;
using Listenarr.Tests.Common;
using Listenarr.Tests.Builders;

namespace Listenarr.Tests.Features.Api.Features.Library
{
    [Trait("Name", "LibraryController_AddToLibraryTests")]
    [Trait("Category", "LibraryController")]
    public sealed class LibraryController_AddToLibraryTests : BaseTests
    {
        private readonly Mock<IImageCacheService> imageCacheServiceMock = new Mock<IImageCacheService>();
        private readonly Mock<ILibraryDestinationMutationGuard> destinationGuardMock = new();
        private readonly string imageUrl1 = "http://example.com/a1.jpg";
        private readonly string imageUrl2 = "http://example.com/a2.jpg";
        private string tempRoot = null!;
        private QualityProfile defaultProfile = null!;

        public override async Task InitializeAsync()
        {
            imageCacheServiceMock
                .Setup(m => m.MoveToLibraryStorageAsync("B000TEST01", null, It.IsAny<bool>()))
                .ReturnsAsync("config/cache/images/library/B000TEST01.jpg");
            imageCacheServiceMock
                .Setup(m => m.MoveToLibraryStorageAsync(
                    It.Is<string>(value => value.StartsWith("img-", StringComparison.Ordinal)),
                    null,
                    It.IsAny<bool>()))
                .ReturnsAsync("config/cache/images/library/derived.jpg");
            destinationGuardMock
                .Setup(guard => guard.GetBlockingReasonAsync(
                    It.IsAny<string>(),
                    It.IsAny<CancellationToken>()))
                .ReturnsAsync((string?)null);

            Init(services => services
                .WithSingleton(imageCacheServiceMock.Object)
                .WithSingleton(destinationGuardMock.Object)
                .WithScoped<ILibraryAddCommitStore>(provider =>
                    new InMemoryLibraryAddCommitStore(
                        provider.GetRequiredService<ListenArrDbContext>())));
            await InitDataAsync();
        }

        private async Task InitDataAsync()
        {
            tempRoot = FileService.GetTempDirectory("listenarr-test");
            // Read-only case-sensitivity probing needs an existing entry on filesystems without authoritative flags.
            await File.WriteAllTextAsync(Path.Join(tempRoot, ".keep"), string.Empty);

            await _applicationSettingsRepository.SaveAsync(new ApplicationSettingsBuilder()
                .WithFolderNamingPattern("{Author}")
                .WithFileNamingPattern("{Title}")
                .Build());

            await _rootFolderRepository.AddAsync(new RootFolderBuilder()
                .WithIsDefault()
                .WithPath(tempRoot)
                .Build());

            // Adds require a resolvable quality profile.
            var profile = new QualityProfileBuilder().WithName("Standard").Build();
            profile.IsDefault = true;
            defaultProfile = await _qualityProfileRepository.AddAsync(profile);
        }

        private async Task ReinitializeAsync(Action<ServiceCollectionBuilder> configure)
        {
            Init(builder =>
            {
                builder
                    .WithSingleton(imageCacheServiceMock.Object)
                    .WithSingleton(destinationGuardMock.Object)
                    .WithScoped<ILibraryAddCommitStore>(provider =>
                        new InMemoryLibraryAddCommitStore(
                            provider.GetRequiredService<ListenArrDbContext>()));
                configure(builder);
            });
            await InitDataAsync();
        }

        [Fact]
        public async Task AddToLibrary_NewDestination_UsesFreshProjectionsWithoutCatalogMaterialization()
        {
            var repository = new Mock<IAudiobookRepository>(MockBehavior.Strict);
            var roots = new Mock<IRootFolderService>(MockBehavior.Strict);
            roots.Setup(service => service.GetAllAsync()).Returns(() => _rootFolderRepository.GetAllAsync());
            repository.Setup(repo => repo.GetDestinationPathReferencesAsync(It.IsAny<CancellationToken>()))
                .ReturnsAsync([]);
            await ReinitializeAsync(builder => builder.WithScoped<IAudiobookRepository>(_ => repository.Object).WithSingleton(roots.Object));

            var result = await _provider.GetRequiredService<LibraryController>().AddToLibrary(
                new LibraryController.AddToLibraryRequest
                {
                    Metadata = new AudibleBookMetadataBuilder()
                        .WithTitle("Projected addition")
                        .Build(),
                    DestinationPath = Path.Join(tempRoot, "Projected addition")
                });

            Assert.IsType<OkObjectResult>(result);
            repository.Verify(repo => repo.GetDestinationPathReferencesAsync(It.IsAny<CancellationToken>()), Times.Exactly(2));
            repository.VerifyNoOtherCalls();
            roots.Verify(service => service.GetAllAsync(), Times.Exactly(2));
            roots.VerifyNoOtherCalls();
        }

        [Theory]
        [InlineData(false)]
        [InlineData(true)]
        public async Task AddToLibrary_ProjectedOwnerRemovedOrChanged_StillRunsMutationGuard(bool changed)
        {
            var repository = new Mock<IAudiobookRepository>(MockBehavior.Strict);
            await ReinitializeAsync(builder => builder.WithScoped<IAudiobookRepository>(_ => repository.Object));
            var path = Path.Join(tempRoot, "Projected owner");
            repository.Setup(repo => repo.GetDestinationPathReferencesAsync(It.IsAny<CancellationToken>()))
                .ReturnsAsync([new AudiobookPathReferenceSnapshot(42, path, null)]);
            repository.Setup(repo => repo.GetForScanSnapshotAsync(42, It.IsAny<CancellationToken>()))
                .ReturnsAsync(changed ? new AudiobookBuilder().WithId(42).WithTitle("Projected owner")
                    .WithBasePath(Path.Join(tempRoot, "Changed")).Build() : null);
            destinationGuardMock.Setup(guard => guard.GetBlockingReasonAsync(path, It.IsAny<CancellationToken>()))
                .ReturnsAsync("Destination overlaps an active root folder relocation.");

            var result = await _provider.GetRequiredService<LibraryController>().AddToLibrary(
                new LibraryController.AddToLibraryRequest
                {
                    Metadata = new AudibleBookMetadataBuilder()
                        .WithTitle("Projected owner")
                        .Build(),
                    DestinationPath = path
                });

            Assert.IsType<BadRequestObjectResult>(result);
            destinationGuardMock.Verify(guard => guard.GetBlockingReasonAsync(path, It.IsAny<CancellationToken>()), Times.Once);
        }

        [Fact]
        public async Task AddToLibrary_OwnerAppearsAfterPreflight_FinalProjectionPreventsDuplicate()
        {
            var repository = new Mock<IAudiobookRepository>(MockBehavior.Strict);
            await ReinitializeAsync(builder => builder.WithScoped<IAudiobookRepository>(_ => repository.Object));
            var path = Path.Join(tempRoot, "Concurrent owner");
            var owner = new AudiobookBuilder().WithId(42).WithTitle("Concurrent owner").WithBasePath(path).Build();
            repository.SetupSequence(repo => repo.GetDestinationPathReferencesAsync(It.IsAny<CancellationToken>()))
                .ReturnsAsync([])
                .ReturnsAsync([new AudiobookPathReferenceSnapshot(42, path, null)]);
            repository.Setup(repo => repo.GetForScanSnapshotAsync(42, It.IsAny<CancellationToken>()))
                .ReturnsAsync(owner);

            var result = await _provider.GetRequiredService<LibraryController>().AddToLibrary(
                new LibraryController.AddToLibraryRequest
                {
                    Metadata = new AudibleBookMetadataBuilder()
                        .WithTitle("Concurrent owner")
                        .Build(),
                    DestinationPath = path
                });

            Assert.IsType<ConflictObjectResult>(result);
            repository.Verify(repo => repo.GetForScanSnapshotAsync(42, It.IsAny<CancellationToken>()), Times.Once);
        }

        [Fact]
        public async Task AddToLibrary_FinalCommitWaitsForGlobalFilesystemMutation()
        {
            var coordinator = _provider.GetRequiredService<IFilesystemMutationCoordinator>();
            var lockEntered = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            var releaseLock = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            var blocker = coordinator.ExecuteExclusiveAsync(async _ =>
            {
                lockEntered.SetResult();
                await releaseLock.Task;
            });
            await lockEntered.Task;

            var addTask = _provider.GetRequiredService<LibraryController>().AddToLibrary(
                new LibraryController.AddToLibraryRequest
                {
                    Metadata = new AudibleBookMetadataBuilder()
                        .WithTitle("Globally Coordinated")
                        .WithAuthor("Author")
                        .Build(),
                    Monitored = true
                });
            await Task.Delay(50);
            Assert.False(addTask.IsCompleted);

            releaseLock.SetResult();
            await blocker;
            Assert.IsType<OkObjectResult>(await addTask);
            Assert.Single(await _audiobookRepository.GetAllAsync());
        }

        [Fact]
        public async Task AddToLibrary_DestinationIsConfiguredRoot_PlansFolderUnderRootInsteadOfClaimingIt()
        {
            // A destination equal to a configured root folder is a root
            // selection. Persisting the root itself as BasePath makes the
            // destination guard reject every later add aimed at that root and
            // sends the book's eventual import loose into the library root.
            var controller = _provider.GetRequiredService<LibraryController>();

            var result = await controller.AddToLibrary(new LibraryController.AddToLibraryRequest
            {
                Metadata = new AudibleBookMetadata
                {
                    Title = "Root Selection Probe",
                    Authors = ["Rooted Author"]
                },
                DestinationPath = tempRoot,
                Monitored = true
            });

            Assert.IsType<OkObjectResult>(result);
            var audiobook = Assert.Single(await _audiobookRepository.GetAllAsync());
            Assert.NotEqual(
                Path.GetFullPath(tempRoot),
                Path.GetFullPath(audiobook.BasePath!));
            Assert.Equal(
                Path.GetFullPath(Path.Join(tempRoot, "Rooted Author")),
                Path.GetFullPath(audiobook.BasePath!));
        }

        [Fact]
        public async Task AddToLibrary_DestinationAndDestinationRootAreTheSameRoot_PlansFolderUnderRoot()
        {
            var controller = _provider.GetRequiredService<LibraryController>();

            var result = await controller.AddToLibrary(new LibraryController.AddToLibraryRequest
            {
                Metadata = new AudibleBookMetadata
                {
                    Title = "Root Selection Probe",
                    Authors = ["Rooted Author"]
                },
                DestinationPath = tempRoot,
                DestinationRoot = tempRoot,
                Monitored = true
            });

            Assert.IsType<OkObjectResult>(result);
            var audiobook = Assert.Single(await _audiobookRepository.GetAllAsync());
            Assert.Equal(
                Path.GetFullPath(Path.Join(tempRoot, "Rooted Author")),
                Path.GetFullPath(audiobook.BasePath!));
        }

        [Fact]
        public async Task AddToLibrary_DestinationIsARootOutsideDestinationRoot_IsRefused()
        {
            // A root named as the destination never overrides a different DestinationRoot.
            var otherRoot = FileService.GetTempDirectory("listenarr-test-other");
            await _rootFolderRepository.AddAsync(new RootFolderBuilder().WithPath(otherRoot).Build());
            var controller = _provider.GetRequiredService<LibraryController>();

            var result = await controller.AddToLibrary(new LibraryController.AddToLibraryRequest
            {
                Metadata = new AudibleBookMetadata
                {
                    Title = "Root Selection Probe",
                    Authors = ["Rooted Author"]
                },
                DestinationPath = otherRoot,
                DestinationRoot = tempRoot,
                Monitored = true
            });

            Assert.IsNotType<OkObjectResult>(result);
            Assert.Empty(await _audiobookRepository.GetAllAsync());
        }

        [Theory]
        [InlineData(true, false)]
        [InlineData(false, true)]
        [InlineData(true, true)]
        [InlineData(false, false)]
        public async Task AddToLibrary_FolderPatternRendersNothingForTheBook_IsRefusedInsteadOfClaimingTheRoot(
            bool sendDestinationPath,
            bool sendDestinationRoot)
        {
            // A {Series} folder pattern renders nothing for a book without a
            // series, which would make the root itself the book's folder.
            var settings = await _applicationSettingsRepository.GetAsync();
            settings!.FolderNamingPattern = "{Series}";
            await _applicationSettingsRepository.SaveAsync(settings);
            var controller = _provider.GetRequiredService<LibraryController>();

            var result = await controller.AddToLibrary(new LibraryController.AddToLibraryRequest
            {
                Metadata = new AudibleBookMetadata
                {
                    Title = "No Series Probe",
                    Authors = ["Rooted Author"]
                },
                DestinationPath = sendDestinationPath ? tempRoot : null,
                DestinationRoot = sendDestinationRoot ? tempRoot : null,
                Monitored = true
            });

            var badRequest = Assert.IsType<BadRequestObjectResult>(result);
            using var document = System.Text.Json.JsonDocument.Parse(
                System.Text.Json.JsonSerializer.Serialize(badRequest.Value));
            Assert.Equal("destination_path_invalid", document.RootElement.GetProperty("code").GetString());
            Assert.Contains(
                "folder naming pattern",
                document.RootElement.GetProperty("message").GetString(),
                StringComparison.OrdinalIgnoreCase);
            Assert.Empty(await _audiobookRepository.GetAllAsync());
        }

        [Theory]
        [InlineData(true, false)]
        [InlineData(false, true)]
        [InlineData(true, true)]
        [InlineData(false, false)]
        public async Task AddToLibrary_FlatLayoutWithNoFolderPartInThePatterns_PlacesTheBookInTheRoot(
            bool sendDestinationPath,
            bool sendDestinationRoot)
        {
            // A file pattern of {Title} and no folder pattern is a chosen flat
            // layout, unlike a folder pattern that renders nothing for one book.
            var settings = await _applicationSettingsRepository.GetAsync();
            settings!.FolderNamingPattern = string.Empty;
            settings.FileNamingPattern = "{Title}";
            await _applicationSettingsRepository.SaveAsync(settings);
            var controller = _provider.GetRequiredService<LibraryController>();

            var result = await controller.AddToLibrary(new LibraryController.AddToLibraryRequest
            {
                Metadata = new AudibleBookMetadata
                {
                    Title = "Flat Layout Probe",
                    Authors = ["Rooted Author"]
                },
                DestinationPath = sendDestinationPath ? tempRoot : null,
                DestinationRoot = sendDestinationRoot ? tempRoot : null,
                Monitored = true
            });

            Assert.IsType<OkObjectResult>(result);
            var audiobook = Assert.Single(await _audiobookRepository.GetAllAsync());
            Assert.Equal(Path.GetFullPath(tempRoot), Path.GetFullPath(audiobook.BasePath!));
        }

        [WindowsFact]
        public async Task AddToLibrary_DestinationIsConfiguredRootInAnotherLetterCase_PlansFolderUnderRoot()
        {
            // On case-insensitive storage another letter case names the same
            // root, so it is still a root selection.
            var controller = _provider.GetRequiredService<LibraryController>();

            var result = await controller.AddToLibrary(new LibraryController.AddToLibraryRequest
            {
                Metadata = new AudibleBookMetadata
                {
                    Title = "Root Selection Probe",
                    Authors = ["Rooted Author"]
                },
                DestinationPath = tempRoot.ToUpperInvariant(),
                Monitored = true
            });

            Assert.IsType<OkObjectResult>(result);
            var audiobook = Assert.Single(await _audiobookRepository.GetAllAsync());
            Assert.Equal(
                Path.GetFullPath(Path.Join(tempRoot, "Rooted Author")),
                Path.GetFullPath(audiobook.BasePath!),
                ignoreCase: true);
        }

        [UnixFact]
        public async Task AddToLibrary_DestinationDiffersFromConfiguredRootOnlyByLetterCase_IsNotTheRoot()
        {
            // Without proof that both spellings are one directory, another
            // letter case is a different path. It is outside every root here.
            var controller = _provider.GetRequiredService<LibraryController>();

            var result = await controller.AddToLibrary(new LibraryController.AddToLibraryRequest
            {
                Metadata = new AudibleBookMetadata
                {
                    Title = "Root Selection Probe",
                    Authors = ["Rooted Author"]
                },
                DestinationPath = tempRoot.ToUpperInvariant(),
                Monitored = true
            });

            var badRequest = Assert.IsType<BadRequestObjectResult>(result);
            using var document = System.Text.Json.JsonDocument.Parse(
                System.Text.Json.JsonSerializer.Serialize(badRequest.Value));
            Assert.Equal("destination_path_outside_roots", document.RootElement.GetProperty("code").GetString());
            Assert.Empty(await _audiobookRepository.GetAllAsync());
        }

        [Fact]
        public void AddToLibrary_UsesOneControllerAndWorkflowPerRequestScope()
        {
            using var firstScope = _provider.CreateScope();
            using var secondScope = _provider.CreateScope();

            Assert.NotSame(
                firstScope.ServiceProvider.GetRequiredService<LibraryController>(),
                secondScope.ServiceProvider.GetRequiredService<LibraryController>());
            Assert.NotSame(
                firstScope.ServiceProvider.GetRequiredService<LibraryAddWorkflow>(),
                secondScope.ServiceProvider.GetRequiredService<LibraryAddWorkflow>());
        }

        [Fact]
        public async Task AddToLibrary_ConcurrentIdentifierlessSameDestination_CommitsExactlyOnce()
        {
            var destination = Path.Join(tempRoot, "Identifierless", "Book");
            LibraryController.AddToLibraryRequest CreateRequest() => new()
            {
                Metadata = new AudibleBookMetadataBuilder()
                    .WithTitle("Identifierless Duplicate Probe")
                    .Build(),
                DestinationPath = destination,
                Monitored = true
            };
            // One scope per request, as in the app: two requests never share a DbContext, which isn't
            // thread-safe; the same in-memory database stays behind both.
            using var firstScope = _provider.CreateScope();
            using var secondScope = _provider.CreateScope();

            var results = await Task.WhenAll(
                firstScope.ServiceProvider.GetRequiredService<LibraryController>().AddToLibrary(CreateRequest()),
                secondScope.ServiceProvider.GetRequiredService<LibraryController>().AddToLibrary(CreateRequest()));

            Assert.Single(results, result => result is OkObjectResult);
            Assert.Single(results, result => result is ConflictObjectResult);
            var persisted = await _audiobookRepository.GetAllAsync();
            var audiobook = Assert.Single(persisted);
            Assert.Equal("Identifierless Duplicate Probe", audiobook.Title);
            Assert.Equal(Path.GetFullPath(destination), Path.GetFullPath(audiobook.BasePath!));
        }

        [Fact]
        public async Task AddToLibrary_IdentifierlessSameDestination_WithProductionGuardReturnsExistingConflict()
        {
            await ReinitializeAsync(builder => builder
                .WithScoped<ILibraryDestinationMutationGuard>(provider =>
                    new LibraryDestinationMutationGuard(
                        provider.GetRequiredService<IRootFolderService>(),
                        provider.GetRequiredService<IRootFolderRelocationService>(),
                        provider.GetRequiredService<IFileSystemSemanticsResolver>(),
                        provider.GetRequiredService<IAudiobookRepository>())));
            var root = Assert.Single(await _rootFolderRepository.GetAllAsync());
            var rootResolution = await _provider
                .GetRequiredService<IFileSystemSemanticsResolver>()
                .ResolveAsync(root.Path, FileSystemCaseSensitivityMode.Auto);
            Assert.Equal(PathIdentityState.Valid, rootResolution.State);
            root.ResolvedCaseSensitivity = rootResolution.Semantics.CaseSensitivity;
            root.PathIdentityState = PathIdentityState.Valid;
            root.PathIdentityKey = FileSystemPathIdentity.CreateKey(
                "root",
                root.Path,
                rootResolution.Semantics);
            await _rootFolderRepository.UpdateAsync(root);

            var destination = Path.Join(tempRoot, "Identifierless", "Production Guard");
            LibraryController.AddToLibraryRequest CreateRequest() => new()
            {
                Metadata = new AudibleBookMetadataBuilder()
                    .WithTitle("Identifierless Production Guard")
                    .Build(),
                DestinationPath = destination,
                Monitored = true
            };
            var controller = _provider.GetRequiredService<LibraryController>();

            var first = await controller.AddToLibrary(CreateRequest());
            var second = await controller.AddToLibrary(CreateRequest());

            Assert.IsType<OkObjectResult>(first);
            var conflict = Assert.IsType<ConflictObjectResult>(second);
            var persisted = Assert.Single(await _audiobookRepository.GetAllAsync());
            var payload = System.Text.Json.JsonSerializer.Serialize(
                conflict.Value,
                new System.Text.Json.JsonSerializerOptions(
                    System.Text.Json.JsonSerializerDefaults.Web));
            using var document = System.Text.Json.JsonDocument.Parse(payload);
            Assert.Equal(
                "Audiobook already exists in library",
                document.RootElement.GetProperty("message").GetString());
            Assert.Equal(
                persisted.Id,
                document.RootElement.GetProperty("audiobook").GetProperty("id").GetInt32());
        }

        [Fact]
        public async Task AddToLibrary_DifferentBookSameDestination_ReturnsDestinationConflict()
        {
            await ReinitializeAsync(builder => builder
                .WithScoped<ILibraryDestinationMutationGuard>(provider =>
                    new LibraryDestinationMutationGuard(
                        provider.GetRequiredService<IRootFolderService>(),
                        provider.GetRequiredService<IRootFolderRelocationService>(),
                        provider.GetRequiredService<IFileSystemSemanticsResolver>(),
                        provider.GetRequiredService<IAudiobookRepository>())));
            var root = Assert.Single(await _rootFolderRepository.GetAllAsync());
            var rootResolution = await _provider
                .GetRequiredService<IFileSystemSemanticsResolver>()
                .ResolveAsync(root.Path, FileSystemCaseSensitivityMode.Auto);
            Assert.Equal(PathIdentityState.Valid, rootResolution.State);
            root.ResolvedCaseSensitivity = rootResolution.Semantics.CaseSensitivity;
            root.PathIdentityState = PathIdentityState.Valid;
            root.PathIdentityKey = FileSystemPathIdentity.CreateKey(
                "root",
                root.Path,
                rootResolution.Semantics);
            await _rootFolderRepository.UpdateAsync(root);

            var destination = Path.Join(tempRoot, "Shared Destination");
            var existingAudiobook = new AudiobookBuilder()
                .WithTitle("Existing Book")
                .WithBasePath(destination)
                .Build();
            existingAudiobook.Asin = "EXISTING-ASIN";
            var existing = await _audiobookRepository.AddAsync(existingAudiobook);

            var result = await _provider.GetRequiredService<LibraryController>().AddToLibrary(
                new LibraryController.AddToLibraryRequest
                {
                    Metadata = new AudibleBookMetadataBuilder()
                        .WithTitle("Different Book")
                        .WithAsin("B0DIFFERNT")
                        .WithAuthor("Different Author")
                        .Build(),
                    DestinationPath = destination,
                    Monitored = true
                });

            var badRequest = Assert.IsType<BadRequestObjectResult>(result);
            var payload = System.Text.Json.JsonSerializer.Serialize(
                badRequest.Value,
                new System.Text.Json.JsonSerializerOptions(
                    System.Text.Json.JsonSerializerDefaults.Web));
            using var document = System.Text.Json.JsonDocument.Parse(payload);
            Assert.Equal(
                "destination_path_blocked",
                document.RootElement.GetProperty("code").GetString());
            Assert.Contains(
                "already assigned",
                document.RootElement.GetProperty("message").GetString(),
                StringComparison.OrdinalIgnoreCase);
            var persisted = await _audiobookRepository.GetAllAsync();
            Assert.Single(persisted);
            Assert.Equal(existing.Id, persisted[0].Id);
        }

        [LinuxFact]
        public async Task AddToLibrary_StalePersistedInsensitiveRoot_DoesNotTurnCaseDistinctDestinationIntoExistingConflict()
        {
            await ReinitializeAsync(builder => builder
                .WithScoped<ILibraryDestinationMutationGuard>(provider =>
                    new LibraryDestinationMutationGuard(
                        provider.GetRequiredService<IRootFolderService>(),
                        provider.GetRequiredService<IRootFolderRelocationService>(),
                        provider.GetRequiredService<IFileSystemSemanticsResolver>(),
                        provider.GetRequiredService<IAudiobookRepository>())));
            var persistedSemantics = new FileSystemPathSemantics(
                FileSystemPathSyntax.Unix,
                FileSystemCaseSensitivity.Insensitive);
            var root = Assert.Single(await _rootFolderRepository.GetAllAsync());
            root.CaseSensitivityMode = FileSystemCaseSensitivityMode.Auto;
            root.ResolvedCaseSensitivity = FileSystemCaseSensitivity.Insensitive;
            root.PathIdentityState = PathIdentityState.Valid;
            root.PathIdentityKey = FileSystemPathIdentity.CreateKey(
                "root",
                root.Path,
                persistedSemantics);
            await _rootFolderRepository.UpdateAsync(root);

            var existingPath = Path.Join(tempRoot, "CaseBook");
            var requestedPath = Path.Join(tempRoot, "casebook");
            await _audiobookRepository.AddAsync(new AudiobookBuilder()
                .WithTitle("Existing Case Book")
                .WithBasePath(existingPath)
                .Build());

            var result = await _provider.GetRequiredService<LibraryController>().AddToLibrary(
                new LibraryController.AddToLibraryRequest
                {
                    Metadata = new AudibleBookMetadataBuilder()
                        .WithTitle("Distinct Case Book")
                        .Build(),
                    DestinationPath = requestedPath,
                    Monitored = true
                });

            var badRequest = Assert.IsType<BadRequestObjectResult>(result);
            Assert.Contains(
                "filesystem identity is unavailable",
                badRequest.Value?.ToString() ?? string.Empty,
                StringComparison.OrdinalIgnoreCase);
            Assert.Single(await _audiobookRepository.GetAllAsync());
        }

        [Fact]
        public async Task AddToLibrary_IdentifierlessDifferentDestination_RemainsAllowed()
        {
            var controller = _provider.GetRequiredService<LibraryController>();
            LibraryController.AddToLibraryRequest CreateRequest(string destination) => new()
            {
                Metadata = new AudibleBookMetadataBuilder()
                    .WithTitle("Identifierless Distinct Destination")
                    .Build(),
                DestinationPath = destination,
                Monitored = true
            };

            Assert.IsType<OkObjectResult>(await controller.AddToLibrary(
                CreateRequest(Path.Join(tempRoot, "Edition A"))));
            Assert.IsType<OkObjectResult>(await controller.AddToLibrary(
                CreateRequest(Path.Join(tempRoot, "Edition B"))));

            Assert.Equal(2, (await _audiobookRepository.GetAllAsync()).Count);
        }

        [Theory]
        [InlineData("erg")]
        [InlineData("B0BK9W82PQ1")]
        [InlineData("B0BK9W-2PQ")]
        public async Task AddToLibrary_MalformedAsin_IsRejectedWithoutAddingTheBook(string asin)
        {
            var controller = _provider.GetRequiredService<LibraryController>();
            var before = (await _audiobookRepository.GetAllAsync()).Count;

            var result = await controller.AddToLibrary(new LibraryController.AddToLibraryRequest
            {
                Metadata = new AudibleBookMetadataBuilder()
                    .WithTitle("Hand-edited ASIN")
                    .WithAsin(asin)
                    .Build(),
                DestinationPath = Path.Join(tempRoot, "Hand-edited ASIN"),
                Monitored = true
            });

            var badRequest = Assert.IsType<BadRequestObjectResult>(result);
            Assert.Contains("asin_invalid", badRequest.Value?.ToString() ?? string.Empty, StringComparison.Ordinal);
            Assert.Equal(before, (await _audiobookRepository.GetAllAsync()).Count);
        }

        [Theory]
        [InlineData("B0BK9W82PQ")]
        [InlineData("2821124945")]
        [InlineData("")]
        public async Task AddToLibrary_WellFormedOrMissingAsin_IsAccepted(string asin)
        {
            var controller = _provider.GetRequiredService<LibraryController>();

            var result = await controller.AddToLibrary(new LibraryController.AddToLibraryRequest
            {
                Metadata = new AudibleBookMetadataBuilder()
                    .WithTitle($"ASIN '{asin}'")
                    .WithAsin(asin)
                    .Build(),
                // "ASIN " (empty case) would end with a space, which Windows rejects as a folder name
                DestinationPath = Path.Join(tempRoot, asin.Length == 0 ? "No ASIN" : $"ASIN {asin}"),
                Monitored = true
            });

            Assert.IsType<OkObjectResult>(result);
        }

        [Fact]
        public async Task AddToLibrary_BlockedAuthorLookupDoesNotBlockUnrelatedFilesystemMutation()
        {
            // Given an author lookup that pauses mid-request
            var lookupEntered = new TaskCompletionSource(
                TaskCreationOptions.RunContinuationsAsynchronously);
            var releaseLookup = new TaskCompletionSource(
                TaskCreationOptions.RunContinuationsAsynchronously);
            await ReinitializeAsync(builder =>
                builder.WithSingleton<AudibleService>(provider => CreateFixtureBackedAudibleService(
                    provider,
                    async (_, call) =>
                    {
                        lookupEntered.SetResult();
                        await releaseLookup.Task;
                        return await call();
                    })));

            // When an add waits on that lookup, unrelated filesystem mutation still proceeds
            var addTask = _provider.GetRequiredService<LibraryController>().AddToLibrary(
                new LibraryController.AddToLibraryRequest
                {
                    Metadata = new AudibleBookMetadataBuilder()
                        .WithTitle("Slow Enrichment")
                        .WithAuthors("Slow Author")
                        .Build(),
                    Monitored = true
                });
            await lookupEntered.Task.WaitAsync(TimeSpan.FromSeconds(5));

            var unrelatedMutationCompleted = false;
            await _provider
                .GetRequiredService<IFilesystemMutationCoordinator>()
                .ExecuteExclusiveAsync(_ =>
                {
                    unrelatedMutationCompleted = true;
                    return Task.CompletedTask;
                })
                .WaitAsync(TimeSpan.FromSeconds(5));

            // Then the unrelated mutation completes while the author lookup is blocked
            Assert.True(unrelatedMutationCompleted);
            Assert.False(addTask.IsCompleted);
            releaseLookup.SetResult();
            Assert.IsType<OkObjectResult>(await addTask);
        }

        [Fact]
        public async Task AddToLibrary_NullAuthors_UsesUniformEnrichmentPipelineWithoutLookup()
        {
            // Given an add request with no authors and a fixture-backed provider
            var lookedUpAuthors = new List<string>();
            await ReinitializeAsync(builder =>
                builder.WithSingleton<AudibleService>(provider => CreateFixtureBackedAudibleService(
                    provider,
                    (author, call) =>
                    {
                        lookedUpAuthors.Add(author);
                        return call();
                    })));

            // When the audiobook is added
            var result = await _provider
                .GetRequiredService<LibraryController>()
                .AddToLibrary(new LibraryController.AddToLibraryRequest
                {
                    Metadata = new AudibleBookMetadataBuilder()
                        .WithTitle("No Author Enrichment")
                        .WithoutAuthors()
                        .Build(),
                    Monitored = true
                });

            // Then it commits without an author lookup
            Assert.IsType<OkObjectResult>(result);
            var audiobook = Assert.Single(
                await _audiobookRepository.GetAllAsync());
            Assert.NotNull(audiobook.AuthorAsins);
            Assert.Empty(audiobook.AuthorAsins);
            Assert.Empty(lookedUpAuthors);
        }

        [Fact]
        public async Task AddToLibrary_AuthorEnrichment_NormalizesDeduplicatesAndBoundsLookups()
        {
            // Given a long author list and a fixture-backed provider
            var lookedUpAuthors = new List<string>();
            await ReinitializeAsync(builder =>
                builder.WithSingleton<AudibleService>(provider => CreateFixtureBackedAudibleService(
                    provider,
                    (author, call) =>
                    {
                        lookedUpAuthors.Add(author);
                        return call();
                    })));
            var authors = new List<string>
            {
                " ",
                " Alice Author ",
                "alice author"
            };
            authors.AddRange(Enumerable.Range(0, 40)
                .Select(index => $"Author {index:00}"));

            // When the audiobook is added
            var result = await _provider
                .GetRequiredService<LibraryController>()
                .AddToLibrary(new LibraryController.AddToLibraryRequest
                {
                    Metadata = new AudibleBookMetadataBuilder()
                        .WithTitle("Bounded Author Enrichment")
                        .WithAuthors(authors)
                        .Build(),
                    Monitored = true
                });

            // Then author lookups are normalized, deduplicated, and capped at 32
            Assert.IsType<OkObjectResult>(result);
            Assert.Equal(32, lookedUpAuthors.Count);
            Assert.Equal(1, lookedUpAuthors.Count(author => author == "Alice Author"));
            Assert.DoesNotContain("alice author", lookedUpAuthors);
            Assert.DoesNotContain("Author 31", lookedUpAuthors);
        }

        [Fact]
        public async Task AddToLibrary_CancelledWhileWaitingForCommitGate_DoesNotPersist()
        {
            var coordinator = _provider.GetRequiredService<IFilesystemMutationCoordinator>();
            var lockEntered = new TaskCompletionSource(
                TaskCreationOptions.RunContinuationsAsynchronously);
            var releaseLock = new TaskCompletionSource(
                TaskCreationOptions.RunContinuationsAsynchronously);
            var blocker = coordinator.ExecuteExclusiveAsync(async _ =>
            {
                lockEntered.SetResult();
                await releaseLock.Task;
            });
            await lockEntered.Task;
            using var cancellation = new CancellationTokenSource();

            try
            {
                var addTask = _provider.GetRequiredService<LibraryController>().AddToLibrary(
                    new LibraryController.AddToLibraryRequest
                    {
                        Metadata = new AudibleBookMetadataBuilder()
                            .WithTitle("Cancelled Commit")
                            .WithAuthors()
                            .Build(),
                        Monitored = true
                    },
                    cancellation.Token);
                cancellation.Cancel();

                await Assert.ThrowsAnyAsync<OperationCanceledException>(() => addTask);
                Assert.Empty(await _audiobookRepository.GetAllAsync());
            }
            finally
            {
                releaseLock.TrySetResult();
                await blocker;
            }
        }

        // "Search for downloads immediately" is its own option, next to "Monitor for new releases" rather
        // than under it: ticking it searches right away whether or not the book is monitored.
        [Theory]
        [InlineData(true, true, true)]
        [InlineData(true, false, true)]
        [InlineData(false, true, false)]
        [InlineData(false, false, false)]
        public async Task AddToLibrary_AutoSearch_SearchesRightAfterTheAddRegardlessOfMonitored(
            bool autoSearch,
            bool monitored,
            bool expectSearch)
        {
            var downloads = new Mock<IDownloadService>();
            downloads
                .Setup(service => service.SearchAndDownloadAsync(It.IsAny<int>()))
                .ReturnsAsync(new SearchAndDownloadResult { Success = true, Message = "queued" });
            await ReinitializeAsync(builder => builder.WithSingleton(downloads.Object));

            var result = await _provider.GetRequiredService<LibraryController>().AddToLibrary(
                new LibraryController.AddToLibraryRequest
                {
                    Metadata = new AudibleBookMetadataBuilder()
                        .WithTitle("Bazaar")
                        .WithAuthors("Stephen King")
                        .Build(),
                    Monitored = monitored,
                    AutoSearch = autoSearch
                });

            Assert.IsType<OkObjectResult>(result);
            var audiobook = Assert.Single(await _audiobookRepository.GetAllAsync());
            Assert.Equal(monitored, audiobook.Monitored);
            var pending = _provider.GetRequiredService<LibraryAddWorkflow>().AutoSearchTask;
            if (pending != null)
            {
                await pending.WaitAsync(TimeSpan.FromSeconds(10));
            }

            Assert.Equal(expectSearch, pending != null);
            downloads.Verify(
                service => service.SearchAndDownloadAsync(audiobook.Id),
                expectSearch ? Times.Once() : Times.Never());
        }

        [Fact]
        public async Task AddToLibrary_AutoSearchFailure_DoesNotFailTheCommittedAdd()
        {
            var downloads = new Mock<IDownloadService>();
            downloads
                .Setup(service => service.SearchAndDownloadAsync(It.IsAny<int>()))
                .ThrowsAsync(new HttpRequestException("indexers unavailable"));
            await ReinitializeAsync(builder => builder.WithSingleton(downloads.Object));

            var result = await _provider.GetRequiredService<LibraryController>().AddToLibrary(
                new LibraryController.AddToLibraryRequest
                {
                    Metadata = new AudibleBookMetadataBuilder()
                        .WithTitle("Bazaar")
                        .WithAuthors("Stephen King")
                        .Build(),
                    Monitored = false,
                    AutoSearch = true
                });

            Assert.IsType<OkObjectResult>(result);
            Assert.Single(await _audiobookRepository.GetAllAsync());
            var pending = _provider.GetRequiredService<LibraryAddWorkflow>().AutoSearchTask;
            Assert.NotNull(pending);
            await pending!.WaitAsync(TimeSpan.FromSeconds(10));
            downloads.Verify(service => service.SearchAndDownloadAsync(It.IsAny<int>()), Times.Once);
        }

        [Fact]
        public async Task AddToLibrary_PostCommitWebhookFailure_DoesNotFailCommittedAdd()
        {
            var notifications = new Mock<INotificationService>();
            notifications
                .Setup(service => service.SendNotificationAsync(
                    It.IsAny<string>(),
                    It.IsAny<object>()))
                .ThrowsAsync(new HttpRequestException("webhook unavailable"));
            await ReinitializeAsync(builder =>
                builder.WithSingleton<INotificationService>(notifications.Object));

            var beforeAdd = DateTime.UtcNow;
            var result = await _provider.GetRequiredService<LibraryController>().AddToLibrary(
                new LibraryController.AddToLibraryRequest
                {
                    Metadata = new AudibleBookMetadataBuilder()
                        .WithTitle("Committed Despite Side Effects")
                        .WithAuthors()
                        .Build(),
                    Monitored = true
                });

            Assert.IsType<OkObjectResult>(result);
            var audiobook = Assert.Single(await _audiobookRepository.GetAllAsync());
            var added = Assert.IsType<DateTime>(audiobook.Added);
            Assert.Equal(DateTimeKind.Utc, added.Kind);
            Assert.InRange(added, beforeAdd, DateTime.UtcNow);
            var history = Assert.Single(await _historyRepository.GetByAudiobookIdAsync(audiobook.Id));
            Assert.Equal("Added", history.EventType);
            Assert.Equal(audiobook.Id, history.AudiobookId);
            notifications.Verify(
                service => service.SendNotificationAsync(
                    NotificationTriggers.BookAdded,
                    It.IsAny<object>()),
                Times.Once);
        }

        [Fact]
        public async Task AddToLibrary_AtomicCommitFailure_PersistsNeitherAudiobookNorHistory()
        {
            // Given a commit store that fails after image preparation
            imageCacheServiceMock
                .Setup(service => service.DownloadAndCacheImageAsync(
                    imageUrl1,
                    "B000TEST01",
                    It.IsAny<bool>()))
                .ReturnsAsync("config/cache/images/temp/B000TEST01.jpg");
            var commitStore = new Mock<ILibraryAddCommitStore>();
            commitStore
                .Setup(store => store.CommitAsync(
                    It.IsAny<Audiobook>(),
                    It.IsAny<History>(),
                    It.IsAny<CancellationToken>()))
                .ThrowsAsync(new InvalidOperationException("commit unavailable"));
            await ReinitializeAsync(builder =>
                builder.WithSingleton<ILibraryAddCommitStore>(commitStore.Object));

            // When the audiobook add commits
            var controller = _provider.GetRequiredService<LibraryController>();
            await Assert.ThrowsAsync<InvalidOperationException>(() =>
                controller.AddToLibrary(new LibraryController.AddToLibraryRequest
                {
                    Metadata = new AudibleBookMetadataBuilder()
                        .WithTitle("Atomic Commit Failure")
                        .WithAsin("B000TEST01")
                        .WithImageUrl(imageUrl1)
                        .WithAuthors()
                        .Build(),
                    Monitored = true
                }));

            // Then neither the audiobook nor history is persisted and the temp image is not promoted
            Assert.Empty(await _audiobookRepository.GetAllAsync());
            Assert.Equal(0, await _historyRepository.CountAsync());
            imageCacheServiceMock.Verify(
                service => service.DownloadAndCacheImageAsync(
                    imageUrl1,
                    "B000TEST01",
                    It.IsAny<bool>()),
                Times.Once);
            imageCacheServiceMock.Verify(
                service => service.MoveToLibraryStorageAsync(
                    "B000TEST01",
                    It.IsAny<string?>(),
                    It.IsAny<bool>()),
                Times.Never);
        }

        [Fact]
        public async Task AddToLibrary_UsesLegacyAuthorField_PopulatesAuthorsAndBasePath()
        {
            var controller = _provider.GetRequiredService<LibraryController>();

            var request = new LibraryController.AddToLibraryRequest
            {
                Metadata = new AudibleBookMetadataBuilder()
                    .WithTitle("Legacy Title")
                    .WithAuthor("Legacy Author")
                    .Build(),
                Monitored = true
            };

            // Act
            var actionResult = await controller.AddToLibrary(request);

            // Assert
            Assert.IsType<OkObjectResult>(actionResult);

            var stored = (await _audiobookRepository.GetAllAsync()).First();
            Assert.NotNull(stored);
            Assert.NotNull(stored.Authors);
            Assert.Contains("Legacy Author", stored.Authors);
            Assert.Equal(Path.Join(tempRoot, "Legacy Author"), stored.BasePath);
        }

        [Fact]
        public async Task AddToLibrary_RejectsDestinationProtectedByActiveRelocation()
        {
            // Given a destination guard that reports an active relocation
            destinationGuardMock
                .Setup(guard => guard.GetBlockingReasonAsync(
                    It.IsAny<string>(),
                    It.IsAny<CancellationToken>()))
                .ReturnsAsync("Destination overlaps an active root folder relocation.");
            // When the audiobook is added to that destination
            var controller = _provider.GetRequiredService<LibraryController>();

            var result = await controller.AddToLibrary(new LibraryController.AddToLibraryRequest
            {
                Metadata = new AudibleBookMetadataBuilder()
                    .WithTitle("Relocation Conflict")
                    .WithAuthor("Blocked Author")
                    .WithImageUrl(imageUrl1)
                    .Build(),
                DestinationPath = Path.Join(tempRoot, "Blocked Author", "Relocation Conflict")
            });

            // Then the add is rejected without promotion or storage
            var badRequest = Assert.IsType<BadRequestObjectResult>(result);
            Assert.Contains("active root folder relocation", badRequest.Value?.ToString() ?? string.Empty);
            Assert.DoesNotContain(
                await _audiobookRepository.GetAllAsync(),
                audiobook => audiobook.Title == "Relocation Conflict");
            imageCacheServiceMock.Verify(
                service => service.MoveToLibraryStorageAsync(
                    It.IsAny<string>(),
                    It.IsAny<string?>(),
                    It.IsAny<bool>()),
                Times.Never);
        }

        [Fact]
        public async Task AddToLibrary_WithGeneratedPathFromSanitizedMetadata_Succeeds()
        {
            var settings = await _applicationSettingsRepository.GetAsync()
                ?? await _applicationSettingsRepository.InitializeIfMissingAsync(
                    new ApplicationSettingsBuilder().Build());
            settings.FolderNamingPattern = "{Author}/{Title}";
            settings.FileNamingPattern = "{Title}";
            await _applicationSettingsRepository.SaveAsync(settings);
            var controller = _provider.GetRequiredService<LibraryController>();

            var request = new LibraryController.AddToLibraryRequest
            {
                Metadata = new AudibleBookMetadataBuilder()
                    .WithTitle("Book: The Ending.")
                    .WithAuthor("CON")
                    .Build(),
                Monitored = true
            };

            var actionResult = await controller.AddToLibrary(request);

            Assert.IsType<OkObjectResult>(actionResult);
            var stored = (await _audiobookRepository.GetAllAsync()).First();
            Assert.NotNull(stored);
            Assert.Equal(Path.Join(tempRoot, "CON_", "Book - The Ending"), stored.BasePath);
        }

        [Fact]
        public async Task AddToLibrary_PersistsEditableMetadataFields()
        {
            var controller = _provider.GetRequiredService<LibraryController>();

            var request = new LibraryController.AddToLibraryRequest
            {
                Metadata = new AudibleBookMetadataBuilder()
                    .WithTitle("Editable Title")
                    .WithSubtitle("Editable Subtitle")
                    .WithAuthors("Edited Author")
                    .WithNarrators("Edited Narrator")
                    .WithPublisher("Edited Publisher")
                    .WithLanguage("english")
                    .WithRuntime(615)
                    .WithEdition("Collector's Edition")
                    .WithVersion("Audible Version")
                    .WithAsin("B00EDIT123")
                    .WithIsbn("9781234567890")
                    .WithOpenLibraryId("OL12345M")
                    .Build(),
                Monitored = true
            };

            // Act
            var actionResult = await controller.AddToLibrary(request);

            // Assert
            Assert.IsType<OkObjectResult>(actionResult);

            var stored = (await _audiobookRepository.GetAllAsync()).First();
            Assert.NotNull(stored);
            Assert.Equal("Editable Title", stored.Title);
            Assert.Equal("Editable Subtitle", stored.Subtitle);
            Assert.Equal("Edited Publisher", stored.Publisher);
            Assert.Equal("english", stored.Language);
            Assert.Equal(615, stored.Runtime);
            Assert.Equal("Collector's Edition", stored.Edition);
            Assert.Equal("Audible Version", stored.Version);
            Assert.Equal("B00EDIT123", stored.Asin);
            Assert.Equal("OL12345M", stored.OpenLibraryId);
            Assert.NotNull(stored.Authors);
            Assert.Contains("Edited Author", stored.Authors);
            Assert.NotNull(stored.Narrators);
            Assert.Contains("Edited Narrator", stored.Narrators);
            Assert.NotNull(stored.Isbn);
            Assert.Contains("9781234567890", stored.Isbn);
        }

        [Fact]
        public async Task AddToLibrary_WithAsinRegion_PersistsIdentifierRegion()
        {
            var controller = _provider.GetRequiredService<LibraryController>();

            var request = new LibraryController.AddToLibraryRequest
            {
                Metadata = new AudibleBookMetadataBuilder()
                    .WithTitle("Region Title")
                    .WithAuthors("Region Author")
                    .WithAsin("B00REGION1")
                    .WithRegion("de")
                    .Build(),
                Monitored = true
            };

            var actionResult = await controller.AddToLibrary(request);

            Assert.IsType<OkObjectResult>(actionResult);

            var stored = await _audiobookRepository.GetByAsinAsync("B00REGION1");
            Assert.NotNull(stored);
            var asinIdentifier = Assert.Single(
                stored.ExternalIdentifiers ?? new List<AudiobookExternalIdentifier>(),
                identifier => identifier.Type == AudiobookExternalIdentifierType.Asin);
            Assert.Equal("de", asinIdentifier.Region);
            Assert.True(asinIdentifier.IsPrimary);
        }

        [Fact]
        public async Task AddToLibrary_WithAsin_MovesImageToLibraryStorage()
        {
            // Given an add request with an ASIN and cover image
            var asin = "B000TEST01";

            // Configuration service providing an OutputPath root
            var tempRoot = FileService.GetTempDirectory("listenarr-test");

            var controller = _provider.GetRequiredService<LibraryController>();

            var request = new LibraryController.AddToLibraryRequest
            {
                Metadata = new AudibleBookMetadataBuilder()
                    .WithTitle("Move Test")
                    .WithAuthor("A Uthor")
                    .WithAsin("B000TEST01")
                    .WithImageUrl(imageUrl1)
                    .Build(),
                Monitored = true
            };

            // When the audiobook is added
            var actionResult = await controller.AddToLibrary(request);

            // Then the image is downloaded and moved to library storage
            Assert.IsType<OkObjectResult>(actionResult);

            var stored = (await _audiobookRepository.GetAllAsync()).First();
            Assert.NotNull(stored);
            Assert.Equal($"/config/cache/images/library/B000TEST01.jpg", stored.ImageUrl);
            imageCacheServiceMock.Verify(m => m.DownloadAndCacheImageAsync(imageUrl1, asin, It.IsAny<bool>()), Times.Once);
            imageCacheServiceMock.Verify(m => m.MoveToLibraryStorageAsync(asin, null, It.IsAny<bool>()), Times.Once);
        }

        [Fact]
        public async Task AddToLibrary_WithoutAsin_UsesDerivedKey_AndMovesImageToLibraryStorage()
        {
            // Given an add request without an ASIN but with a cover image
            // Configuration service providing an OutputPath root
            var tempRoot = FileService.GetTempDirectory("listenarr-test");

            var controller = _provider.GetRequiredService<LibraryController>();

            var request = new LibraryController.AddToLibraryRequest
            {
                Metadata = new AudibleBookMetadataBuilder()
                    .WithTitle("Derived Test")
                    .WithAuthor("Some Author")
                    .WithImageUrl(imageUrl2)
                    .Build(),
                Monitored = true
            };

            // When the audiobook is added
            var actionResult = await controller.AddToLibrary(request);

            // Then the image uses a derived key and moves to library storage
            Assert.IsType<OkObjectResult>(actionResult);

            var stored = (await _audiobookRepository.GetAllAsync()).First();
            Assert.NotNull(stored);
            Assert.Equal($"/config/cache/images/library/derived.jpg", stored.ImageUrl);
            imageCacheServiceMock.Verify(
                m => m.DownloadAndCacheImageAsync(
                    imageUrl2,
                    It.Is<string>(value => value.StartsWith("img-", StringComparison.Ordinal)),
                    It.IsAny<bool>()),
                Times.Once);
            imageCacheServiceMock.Verify(
                m => m.MoveToLibraryStorageAsync(
                    It.Is<string>(value => value.StartsWith("img-", StringComparison.Ordinal)),
                    null,
                    It.IsAny<bool>()),
                Times.Once);
        }

        [Fact]
        public async Task AddToLibrary_ImagePreparationFailure_UsesFallbackAndCommitsHistory()
        {
            // Given image download fails during preparation
            const string asin = "B0FALLBACK";
            const string imageUrl = "https://example.com/fallback.jpg";
            imageCacheServiceMock
                .Setup(service => service.DownloadAndCacheImageAsync(imageUrl, asin, It.IsAny<bool>()))
                .ThrowsAsync(new HttpRequestException("image unavailable"));
            imageCacheServiceMock
                .Setup(service => service.MoveToLibraryStorageAsync(asin, null, It.IsAny<bool>()))
                .ReturnsAsync((string?)null);

            // When the audiobook is added
            var result = await _provider.GetRequiredService<LibraryController>().AddToLibrary(
                new LibraryController.AddToLibraryRequest
                {
                    Metadata = new AudibleBookMetadataBuilder()
                        .WithTitle("Fallback Image")
                        .WithAsin(asin)
                        .WithImageUrl(imageUrl)
                        .WithAuthors()
                        .Build(),
                    Monitored = true
                });

            // Then the add succeeds with the fallback URL and history
            Assert.IsType<OkObjectResult>(result);
            var audiobook = Assert.Single(await _audiobookRepository.GetAllAsync());
            Assert.Equal(imageUrl, audiobook.ImageUrl);
            Assert.Single(await _historyRepository.GetByAudiobookIdAsync(audiobook.Id));
        }

        [Fact]
        public async Task AddToLibrary_InvalidDestination_DoesNotStartExternalPreparation()
        {
            // Given a destination outside the configured roots and a fixture-backed provider
            var lookedUpAuthors = new List<string>();
            await ReinitializeAsync(builder =>
                builder.WithSingleton<AudibleService>(provider => CreateFixtureBackedAudibleService(
                    provider,
                    (author, call) =>
                    {
                        lookedUpAuthors.Add(author);
                        return call();
                    })));
            imageCacheServiceMock.Invocations.Clear();
            var outsideRoot = FileService.GetTempDirectory("outside-add-root");

            // When the audiobook is added
            var result = await _provider.GetRequiredService<LibraryController>().AddToLibrary(
                new LibraryController.AddToLibraryRequest
                {
                    Metadata = new AudibleBookMetadataBuilder()
                        .WithTitle("Invalid Destination")
                        .WithAsin("B0DESTPATH")
                        .WithImageUrl(imageUrl1)
                        .WithAuthors("External Author")
                        .Build(),
                    DestinationPath = Path.Join(outsideRoot, "Book"),
                    Monitored = true
                });

            // Then external image and author preparation never starts
            var badRequest = Assert.IsType<BadRequestObjectResult>(result);
            Assert.Equal(StatusCodes.Status400BadRequest, badRequest.StatusCode);
            imageCacheServiceMock.Verify(
                service => service.DownloadAndCacheImageAsync(
                    It.IsAny<string>(),
                    It.IsAny<string>(),
                    It.IsAny<bool>()),
                Times.Never);
            Assert.Empty(lookedUpAuthors);
        }

        [Fact]
        public async Task AddToLibrary_ConfiguredRootsExist_LegacyOutputPathDoesNotGrantIndependentDestinationAuthority()
        {
            var legacyOutputPath = FileService.GetTempDirectory(
                "listenarr-stale-output");
            var settings = await _applicationSettingsRepository.GetAsync()
                ?? await _applicationSettingsRepository.InitializeIfMissingAsync(
                    new ApplicationSettingsBuilder().Build());
            settings.OutputPath = legacyOutputPath;
            await _applicationSettingsRepository.SaveAsync(settings);
            var destination = Path.Join(legacyOutputPath, "Legacy Author", "Legacy Book");

            var result = await _provider.GetRequiredService<LibraryController>().AddToLibrary(
                new LibraryController.AddToLibraryRequest
                {
                    Metadata = new AudibleBookMetadataBuilder()
                        .WithTitle("Legacy Output Authority")
                        .WithAuthor("Legacy Author")
                        .Build(),
                    DestinationPath = destination,
                    Monitored = true
                });

            var badRequest = Assert.IsType<BadRequestObjectResult>(result);
            Assert.Equal(StatusCodes.Status400BadRequest, badRequest.StatusCode);
            Assert.Empty(await _audiobookRepository.GetAllAsync());
        }

        [Fact]
        public async Task AddToLibrary_WithCustomPath_StoresCustomPathAsBasePath()
        {
            var controller = _provider.GetRequiredService<LibraryController>();

            var customPath = Path.Join(tempRoot, "custom", "audiobooks", "Author", "Series", "Title");
            var request = new LibraryController.AddToLibraryRequest
            {
                Metadata = new AudibleBookMetadataBuilder()
                    .WithTitle("Custom Path Test")
                    .WithAuthor("Custom Author")
                    .Build(),
                Monitored = true,
                DestinationPath = customPath  // Custom path provided
            };

            // Act
            var actionResult = await controller.AddToLibrary(request);

            // Assert
            Assert.IsType<OkObjectResult>(actionResult);

            var stored = (await _audiobookRepository.GetAllAsync()).First();
            Assert.NotNull(stored);
            var expectedPath = Path.GetFullPath(customPath);
            Assert.Equal(expectedPath, stored.BasePath);
        }

        [Fact]
        public async Task AddToLibrary_InvalidLegacyRootDoesNotBlockValidConfiguredDestination()
        {
            var invalidLegacyRoot = "invalid\0legacy-root";
            await _rootFolderRepository.AddAsync(new RootFolder
            {
                Name = "Invalid legacy root",
                Path = invalidLegacyRoot
            });
            var destination = Path.Join(tempRoot, "Valid Author", "Valid Title");

            var result = await _provider.GetRequiredService<LibraryController>().AddToLibrary(
                new LibraryController.AddToLibraryRequest
                {
                    Metadata = new AudibleBookMetadataBuilder()
                        .WithTitle("Valid Destination With Legacy Root")
                        .WithAuthor("Valid Author")
                        .Build(),
                    Monitored = true,
                    DestinationPath = destination
                });

            Assert.IsType<OkObjectResult>(result);
            var audiobook = Assert.Single(await _audiobookRepository.GetAllAsync());
            Assert.EndsWith(
                Path.Join("Valid Author", "Valid Title"),
                audiobook.BasePath,
                StringComparison.OrdinalIgnoreCase);
        }

        [Fact]
        public async Task ExplicitManagedDestination_DoesNotRequireLegacySettingsRead_InServiceOrFallbackWorkflow()
        {
            var configurationService = new Mock<IConfigurationService>(MockBehavior.Strict);
            configurationService.Setup(service => service.GetApplicationSettingsAsync())
                .ThrowsAsync(new InvalidOperationException("Injected legacy settings outage."));
            await ReinitializeAsync(builder => builder
                .WithSingleton<IConfigurationService>(configurationService.Object));

            var serviceDestination = Path.Join(
                tempRoot,
                "Settings Independent",
                "Service Book");
            var serviceResult = await _provider
                .GetRequiredService<LibraryController>()
                .AddToLibrary(new LibraryController.AddToLibraryRequest
                {
                    Metadata = new AudibleBookMetadataBuilder()
                        .WithTitle("Settings Independent Service Book")
                        .WithAuthor("Settings Independent")
                        .Build(),
                    DestinationPath = serviceDestination,
                    Monitored = true
                });
            Assert.IsType<OkObjectResult>(serviceResult);

            var workflow = new LibraryAddWorkflow(
                _provider.GetRequiredService<IAudiobookRepository>(),
                _provider.GetRequiredService<IImageCacheService>(),
                _provider.GetRequiredService<IServiceScopeFactory>(),
                _provider.GetRequiredService<IHistoryRepository>(),
                _provider.GetRequiredService<ILibraryDestinationMutationGuard>(),
                _provider.GetRequiredService<IFilesystemMutationCoordinator>(),
                _provider.GetRequiredService<ILogger<LibraryAddWorkflow>>());
            var fallbackDestination = Path.Join(
                tempRoot,
                "Settings Independent",
                "Fallback Book");
            var fallbackResult = await workflow.AddAsync(
                new LibraryController.AddToLibraryRequest
                {
                    Metadata = new AudibleBookMetadataBuilder()
                        .WithTitle("Settings Independent Fallback Book")
                        .WithAuthor("Settings Independent")
                        .Build(),
                    DestinationPath = fallbackDestination,
                    Monitored = true
                });
            Assert.IsType<OkObjectResult>(fallbackResult);
            Assert.Equal(2, (await _audiobookRepository.GetAllAsync()).Count);
        }

        [Fact]
        public async Task AddWorkflowFallback_PostCommitNotificationSettingsFailure_ReturnsSuccessAndWritesHistory()
        {
            var configurationService = new Mock<IConfigurationService>(MockBehavior.Strict);
            configurationService.Setup(service => service.GetApplicationSettingsAsync())
                .ThrowsAsync(new InvalidOperationException("Injected notification settings outage."));
            await ReinitializeAsync(builder => builder
                .WithSingleton<IConfigurationService>(configurationService.Object));
            // The notification service reads the settings it needs, so the outage surfaces there.
            var notificationService = new Mock<INotificationService>(MockBehavior.Strict);
            notificationService
                .Setup(service => service.SendNotificationAsync(
                    NotificationTriggers.BookAdded,
                    It.IsAny<object>()))
                .ThrowsAsync(new InvalidOperationException("Injected notification settings outage."));
            var workflow = new LibraryAddWorkflow(
                _provider.GetRequiredService<IAudiobookRepository>(),
                _provider.GetRequiredService<IImageCacheService>(),
                _provider.GetRequiredService<IServiceScopeFactory>(),
                _provider.GetRequiredService<IHistoryRepository>(),
                _provider.GetRequiredService<ILibraryDestinationMutationGuard>(),
                _provider.GetRequiredService<IFilesystemMutationCoordinator>(),
                _provider.GetRequiredService<ILogger<LibraryAddWorkflow>>(),
                notificationService.Object,
                libraryAddService: null);
            var destination = Path.Join(
                tempRoot,
                "Post Commit",
                "Notification Failure");

            var result = await workflow.AddAsync(
                new LibraryController.AddToLibraryRequest
                {
                    Metadata = new AudibleBookMetadataBuilder()
                        .WithTitle("Post Commit Notification Failure")
                        .WithAuthor("Post Commit")
                        .Build(),
                    DestinationPath = destination,
                    Monitored = true
                });

            Assert.IsType<OkObjectResult>(result);
            var audiobook = Assert.Single(await _audiobookRepository.GetAllAsync());
            Assert.Single(await _historyRepository.GetByAudiobookIdAsync(audiobook.Id));
            notificationService.Verify(
                service => service.SendNotificationAsync(
                    NotificationTriggers.BookAdded,
                    It.IsAny<object>()),
                Times.Once);
            notificationService.VerifyNoOtherCalls();
        }

        [Fact]
        public async Task AddWorkflowFallback_PostCommitHistoryFailure_ReturnsSuccess()
        {
            var historyRepository = new Mock<IHistoryRepository>(MockBehavior.Strict);
            historyRepository.Setup(repository => repository.AddAsync(It.IsAny<History>()))
                .ThrowsAsync(new IOException("Injected history outage."));
            var workflow = new LibraryAddWorkflow(
                _provider.GetRequiredService<IAudiobookRepository>(),
                _provider.GetRequiredService<IImageCacheService>(),
                _provider.GetRequiredService<IServiceScopeFactory>(),
                historyRepository.Object,
                _provider.GetRequiredService<ILibraryDestinationMutationGuard>(),
                _provider.GetRequiredService<IFilesystemMutationCoordinator>(),
                _provider.GetRequiredService<ILogger<LibraryAddWorkflow>>(),
                notificationService: null,
                libraryAddService: null);
            var destination = Path.Join(
                tempRoot,
                "Post Commit",
                "History Failure");

            var result = await workflow.AddAsync(
                new LibraryController.AddToLibraryRequest
                {
                    Metadata = new AudibleBookMetadataBuilder()
                        .WithTitle("Post Commit History Failure")
                        .WithAuthor("Post Commit")
                        .Build(),
                    DestinationPath = destination,
                    Monitored = true
                });

            Assert.IsType<OkObjectResult>(result);
            Assert.Single(await _audiobookRepository.GetAllAsync());
            historyRepository.VerifyAll();
        }

        [Fact]
        public async Task AddWorkflowFallback_InvalidLegacyRootDoesNotBlockValidConfiguredDestination()
        {
            var invalidLegacyRoot = "invalid\0fallback-root";
            await _rootFolderRepository.AddAsync(new RootFolder
            {
                Name = "Invalid fallback root",
                Path = invalidLegacyRoot
            });
            var destination = Path.Join(tempRoot, "Fallback Author", "Fallback Title");
            var workflow = new LibraryAddWorkflow(
                _provider.GetRequiredService<IAudiobookRepository>(),
                _provider.GetRequiredService<IImageCacheService>(),
                _provider.GetRequiredService<IServiceScopeFactory>(),
                _provider.GetRequiredService<IHistoryRepository>(),
                _provider.GetRequiredService<ILibraryDestinationMutationGuard>(),
                _provider.GetRequiredService<IFilesystemMutationCoordinator>(),
                _provider.GetRequiredService<ILogger<LibraryAddWorkflow>>());

            var result = await workflow.AddAsync(new LibraryController.AddToLibraryRequest
            {
                Metadata = new AudibleBookMetadataBuilder()
                    .WithTitle("Fallback Valid Destination")
                    .WithAuthor("Fallback Author")
                    .Build(),
                Monitored = true,
                DestinationPath = destination
            });

            Assert.IsType<OkObjectResult>(result);
            var audiobook = Assert.Single(await _audiobookRepository.GetAllAsync());
            Assert.EndsWith(
                Path.Join("Fallback Author", "Fallback Title"),
                audiobook.BasePath,
                StringComparison.OrdinalIgnoreCase);
        }

        [Fact]
        public async Task AddToLibrary_RejectsCustomPathOutsideConfiguredBoundariesWithStructuredError()
        {
            var controller = _provider.GetRequiredService<LibraryController>();
            var outsideRoot = FileService.GetTempDirectory("listenarr-outside-add-root");
            var customPath = Path.Join(outsideRoot, "Author", "Title");
            var request = new LibraryController.AddToLibraryRequest
            {
                Metadata = new AudibleBookMetadataBuilder()
                    .WithTitle("Outside Custom Path Test")
                    .WithAuthor("Custom Author")
                    .Build(),
                Monitored = true,
                DestinationPath = customPath
            };

            var actionResult = await controller.AddToLibrary(request);

            var badRequest = Assert.IsType<BadRequestObjectResult>(actionResult);
            var payload = System.Text.Json.JsonSerializer.Serialize(badRequest.Value);
            using var payloadDocument = System.Text.Json.JsonDocument.Parse(payload);
            var payloadRoot = payloadDocument.RootElement;
            Assert.Equal(
                "destination_path_outside_roots",
                payloadRoot.GetProperty("code").GetString());
            Assert.Equal("destinationPath", payloadRoot.GetProperty("field").GetString());
            Assert.EndsWith(
                Path.Join("Author", "Title"),
                payloadRoot.GetProperty("resolvedDestination").GetString(),
                StringComparison.OrdinalIgnoreCase);
            Assert.Empty(await _audiobookRepository.GetAllAsync());
        }

        [Fact]
        public async Task AddToLibrary_RejectsCustomPathWithLeadingWhitespaceBeforeAbsolutePath()
        {
            var controller = _provider.GetRequiredService<LibraryController>();
            var customPath = " " + Path.Join(tempRoot, "custom", "audiobooks", "Author", "Title");
            var request = new LibraryController.AddToLibraryRequest
            {
                Metadata = new AudibleBookMetadataBuilder()
                    .WithTitle("Leading Space Path Test")
                    .WithAuthor("Custom Author")
                    .Build(),
                Monitored = true,
                DestinationPath = customPath
            };

            var actionResult = await controller.AddToLibrary(request);

            var badRequest = Assert.IsType<BadRequestObjectResult>(actionResult);
            Assert.Contains("leading whitespace", badRequest.Value.ToString(), StringComparison.OrdinalIgnoreCase);
            Assert.Empty(await _audiobookRepository.GetAllAsync());
        }

        [Fact]
        public async Task AddWorkflowFallback_ReturnsStructuredDestinationValidationError()
        {
            var workflow = new LibraryAddWorkflow(
                _provider.GetRequiredService<IAudiobookRepository>(),
                _provider.GetRequiredService<IImageCacheService>(),
                _provider.GetRequiredService<IServiceScopeFactory>(),
                _provider.GetRequiredService<IHistoryRepository>(),
                _provider.GetRequiredService<ILibraryDestinationMutationGuard>(),
                _provider.GetRequiredService<IFilesystemMutationCoordinator>(),
                _provider.GetRequiredService<ILogger<LibraryAddWorkflow>>());
            var customPath = " " + Path.Join(tempRoot, "custom", "audiobooks", "Author", "Title");

            var actionResult = await workflow.AddAsync(new LibraryController.AddToLibraryRequest
            {
                Metadata = new AudibleBookMetadataBuilder()
                    .WithTitle("Fallback Leading Space Test")
                    .WithAuthor("Custom Author")
                    .Build(),
                Monitored = true,
                DestinationPath = customPath
            });

            var badRequest = Assert.IsType<BadRequestObjectResult>(actionResult);
            var payload = System.Text.Json.JsonSerializer.Serialize(badRequest.Value);
            using var document = System.Text.Json.JsonDocument.Parse(payload);
            var root = document.RootElement;
            Assert.Equal("destination_path_invalid", root.GetProperty("code").GetString());
            Assert.Equal("destinationPath", root.GetProperty("field").GetString());
            Assert.Equal(customPath, root.GetProperty("resolvedDestination").GetString());
        }

        [Fact]
        public async Task AddToLibrary_WithoutProfile_AssignsDefaultProfile()
        {
            var actionResult = await _provider.GetRequiredService<LibraryController>().AddToLibrary(
                new LibraryController.AddToLibraryRequest
                {
                    Metadata = new AudibleBookMetadataBuilder()
                        .WithTitle("Default Profile Book")
                        .WithAuthor("Author")
                        .Build(),
                    Monitored = true
                });

            Assert.IsType<OkObjectResult>(actionResult);
            var stored = Assert.Single(await _audiobookRepository.GetAllAsync());
            Assert.Equal(defaultProfile.Id, stored.QualityProfileId);
        }

        [Fact]
        public async Task AddToLibrary_WithoutProfileAndNoDefault_IsRejected()
        {
            await _qualityProfileRepository.DeleteAsync(defaultProfile.Id);

            var actionResult = await _provider.GetRequiredService<LibraryController>().AddToLibrary(
                new LibraryController.AddToLibraryRequest
                {
                    Metadata = new AudibleBookMetadataBuilder()
                        .WithTitle("No Profile Book")
                        .WithAuthor("Author")
                        .Build(),
                    Monitored = true
                });

            AssertQualityProfileRejection(actionResult, "quality_profile_required");
            Assert.Empty(await _audiobookRepository.GetAllAsync());
        }

        [Fact]
        public async Task AddToLibrary_WithUnknownProfileId_IsRejected()
        {
            var actionResult = await _provider.GetRequiredService<LibraryController>().AddToLibrary(
                new LibraryController.AddToLibraryRequest
                {
                    Metadata = new AudibleBookMetadataBuilder()
                        .WithTitle("Unknown Profile Book")
                        .WithAuthor("Author")
                        .Build(),
                    Monitored = true,
                    QualityProfileId = defaultProfile.Id + 999
                });

            AssertQualityProfileRejection(actionResult, "quality_profile_invalid");
            Assert.Empty(await _audiobookRepository.GetAllAsync());
        }

        [Fact]
        public async Task AddWorkflowFallback_WithoutProfileAndNoDefault_IsRejected()
        {
            await _qualityProfileRepository.DeleteAsync(defaultProfile.Id);
            var workflow = new LibraryAddWorkflow(
                _provider.GetRequiredService<IAudiobookRepository>(),
                _provider.GetRequiredService<IImageCacheService>(),
                _provider.GetRequiredService<IServiceScopeFactory>(),
                _provider.GetRequiredService<IHistoryRepository>(),
                _provider.GetRequiredService<ILibraryDestinationMutationGuard>(),
                _provider.GetRequiredService<IFilesystemMutationCoordinator>(),
                _provider.GetRequiredService<ILogger<LibraryAddWorkflow>>());

            var actionResult = await workflow.AddAsync(new LibraryController.AddToLibraryRequest
            {
                Metadata = new AudibleBookMetadataBuilder()
                    .WithTitle("Fallback No Profile Book")
                    .WithAuthor("Author")
                    .Build(),
                Monitored = true
            });

            AssertQualityProfileRejection(actionResult, "quality_profile_required");
            Assert.Empty(await _audiobookRepository.GetAllAsync());
        }

        private static void AssertQualityProfileRejection(IActionResult actionResult, string expectedCode)
        {
            var badRequest = Assert.IsType<BadRequestObjectResult>(actionResult);
            var payload = System.Text.Json.JsonSerializer.Serialize(badRequest.Value);
            using var document = System.Text.Json.JsonDocument.Parse(payload);
            var root = document.RootElement;
            Assert.Equal(expectedCode, root.GetProperty("code").GetString());
            Assert.Equal("qualityProfileId", root.GetProperty("field").GetString());
        }

        [Fact]
        public async Task LibraryAddService_RejectsDestinationPathWithLeadingWhitespaceBeforeAbsolutePath()
        {
            var service = _provider.GetRequiredService<ILibraryAddService>();
            var customPath = " " + Path.Join(tempRoot, "custom", "audiobooks", "Author", "Title");
            var request = new LibraryAddOperationRequest
            {
                Metadata = new AudibleBookMetadataBuilder()
                    .WithTitle("Leading Space Service Path Test")
                    .WithAuthor("Custom Author")
                    .Build(),
                Monitored = true,
                DestinationPath = customPath
            };

            var result = await service.AddToLibraryAsync(request);

            Assert.True(result.ValidationFailed);
            Assert.Contains("leading whitespace", result.ValidationMessage, StringComparison.OrdinalIgnoreCase);
            Assert.Empty(await _audiobookRepository.GetAllAsync());
        }

        [Fact]
        public async Task AddToLibrary_RejectsCustomPathParentTraversal()
        {
            var controller = _provider.GetRequiredService<LibraryController>();

            var parentSegment = new string('.', 2);
            var customPath = Path.Join(tempRoot, "Books", parentSegment, "Other");
            var request = new LibraryController.AddToLibraryRequest
            {
                Metadata = new AudibleBookMetadataBuilder()
                    .WithTitle("Traversal Path Test")
                    .WithAuthor("Custom Author")
                    .Build(),
                Monitored = true,
                DestinationPath = customPath
            };

            var actionResult = await controller.AddToLibrary(request);

            var badRequest = Assert.IsType<BadRequestObjectResult>(actionResult);
            Assert.Contains("DestinationPath", badRequest.Value.ToString(), StringComparison.OrdinalIgnoreCase);
            Assert.Empty(await _audiobookRepository.GetAllAsync());
        }

        [Fact]
        public async Task AddToLibrary_HandlesWrongCustomPath()
        {
            var controller = _provider.GetRequiredService<LibraryController>();

            var customPath = "/custom/* ?|<>\0/Author/Series/Title";

            var request = new LibraryController.AddToLibraryRequest
            {
                Metadata = new AudibleBookMetadataBuilder()
                    .WithTitle("Custom Path Test")
                    .WithAuthor("Custom Author")
                    .Build(),
                Monitored = true,
                DestinationPath = customPath  // Custom path provided
            };

            // Act
            var actionResult = await controller.AddToLibrary(request);

            // Assert
            var badRequest = Assert.IsType<BadRequestObjectResult>(actionResult);
            Assert.Contains("DestinationPath", badRequest.Value.ToString(), StringComparison.OrdinalIgnoreCase);
            Assert.Empty(await _audiobookRepository.GetAllAsync());
        }

        private sealed class InMemoryLibraryAddCommitStore(ListenArrDbContext db)
            : ILibraryAddCommitStore
        {
            public async Task CommitAsync(
                Audiobook audiobook,
                History history,
                CancellationToken cancellationToken = default)
            {
                db.Audiobooks.Add(audiobook);
                Assert.True(audiobook.Id > 0);
                history.AudiobookId = audiobook.Id;
                db.History.Add(history);
                await db.SaveChangesAsync(cancellationToken);
            }
        }

        private static AudibleService CreateFixtureBackedAudibleService(
            IServiceProvider provider,
            Func<string, Func<Task<AuthorLookupItem?>>, Task<AuthorLookupItem?>>? aroundLookup = null)
        {
            var httpClient = provider
                .GetRequiredService<IHttpClientFactory>()
                .CreateClient(typeof(AudibleService).FullName!);
            var inner = new AudibleService(
                httpClient,
                provider.GetRequiredService<ILogger<AudibleService>>());
            return new TestAudibleService(inner, aroundLookup);
        }

        private sealed class TestAudibleService : AudibleService
        {
            private readonly AudibleService _inner;
            private readonly Func<string, Func<Task<AuthorLookupItem?>>, Task<AuthorLookupItem?>>? _aroundLookup;

            public TestAudibleService(
                AudibleService inner,
                Func<string, Func<Task<AuthorLookupItem?>>, Task<AuthorLookupItem?>>? aroundLookup)
                : base(new HttpClient(new OfflineHttpMessageHandler()), NullLogger<AudibleService>.Instance)
            {
                _inner = inner;
                _aroundLookup = aroundLookup;
            }

            public override Task<AuthorLookupItem?> LookupAuthorAsync(string author, string region = "us")
            {
                var call = () => _inner.LookupAuthorAsync(author, region);
                return _aroundLookup == null ? call() : _aroundLookup(author, call);
            }

            public override Task<AuthorLookupItem?> GetAuthorByAsinAsync(string authorAsin, string region = "us") =>
                _inner.GetAuthorByAsinAsync(authorAsin, region);
        }

        private sealed class OfflineHttpMessageHandler : HttpMessageHandler
        {
            protected override Task<HttpResponseMessage> SendAsync(
                HttpRequestMessage request,
                CancellationToken cancellationToken) =>
                Task.FromException<HttpResponseMessage>(
                    new InvalidOperationException(
                        "TestAudibleService must delegate provider calls to its fixture-backed inner service."));
        }
    }
}
