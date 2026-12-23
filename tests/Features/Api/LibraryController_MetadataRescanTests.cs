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
using System.Net;
using System.Text.Json;
using Listenarr.Tests.Builders;
using Listenarr.Tests.Common;
using Listenarr.Tests.Mocks.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection.Extensions;

namespace Listenarr.Tests.Features.Api
{
    [Trait("Name", "LibraryController_MetadataRescanTests")]
    [Trait("Category", "LibraryController")]
    public class LibraryController_MetadataRescanTests : BaseTests, IClassFixture<ListenarrWebApplicationFactory>
    {
        private readonly ListenarrWebApplicationFactory _factory;

        public LibraryController_MetadataRescanTests(ListenarrWebApplicationFactory factory)
        {
            _factory = factory;
        }

        [Fact]
        public async Task RescanMetadata_UnresolvedMoveExecution_BlocksMetadataCommit()
        {
            // Given an audiobook whose failed move must be recovered before metadata commit
            var factory = _factory;
            await EnsureAudibleMetadataSourceAsync(factory);
            int audiobookId;
            using (var scope = factory.Services.CreateScope())
            {
                var db = scope.ServiceProvider.GetRequiredService<ListenArrDbContext>();
                var source = Path.Join(Path.GetTempPath(), $"metadata-move-source-{Guid.NewGuid():N}");
                var target = Path.Join(Path.GetTempPath(), $"metadata-move-target-{Guid.NewGuid():N}");
                var audiobook = new AudiobookBuilder()
                    .WithTitle("Catalog Title")
                    .WithBasePath(source)
                    .WithAsin("B0MOVEFENC")
                    .WithExternalIdentifier(AudiobookExternalIdentifierType.Asin, "B0MOVEFENC", "us", isPrimary: true, source: AudiobookExternalIdentifierSource.Manual, valueNormalized: "B0MOVEFENC")
                    .Build();
                db.Audiobooks.Add(audiobook);
                await db.SaveChangesAsync();
                audiobookId = audiobook.Id;
                db.MoveJobs.Add(new MoveJob
                {
                    AudiobookId = audiobookId,
                    SourcePath = source,
                    RequestedPath = target,
                    Status = MoveJobStatus.Failed,
                    Phase = MoveJobPhase.Published,
                    FailureKind = MoveFailureKind.Unknown,
                    Entries =
                    [
                        new MoveJobEntry
                        {
                            RelativePath = "book.m4b",
                            EntryType = MoveJobEntryType.File,
                            Length = 1,
                            LastWriteTimeUtc = DateTime.UnixEpoch,
                            Sha256 = new string('A', 64),
                            CopyState = MoveJobEntryCopyState.Verified,
                            CleanupState = MoveJobEntryCleanupState.Deleted
                        }
                    ]
                });
                await db.SaveChangesAsync();
            }

            // When the audiobook is rescanned
            using var client = factory.CreateClient();
            var response = await PostRescanAsync(client, audiobookId);

            // Then the move recovery conflict blocks the metadata commit
            Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
            var payload = await response.Content.ReadAsStringAsync();
            Assert.Contains("move_recovery_required", payload, StringComparison.Ordinal);
            using var verificationScope = factory.Services.CreateScope();
            var verification = verificationScope.ServiceProvider.GetRequiredService<ListenArrDbContext>();
            Assert.Equal(
                "Catalog Title",
                (await verification.Audiobooks.SingleAsync(book => book.Id == audiobookId)).Title);
        }

        [Fact]
        public async Task RescanMetadata_StoresContributorNamesWithoutTheirRoleSuffix()
        {
            // Given contributor fixtures with role suffixes
            var factory = _factory;
            await EnsureAudibleMetadataSourceAsync(factory);
            int audiobookId;
            using (var scope = factory.Services.CreateScope())
            {
                var db = scope.ServiceProvider.GetRequiredService<ListenArrDbContext>();
                var audiobook = new AudiobookBuilder()
                    .WithTitle("The Brothers Karamazov [Naxos AudioBooks Edition]")
                    .WithAuthor("Fyodor Dostoevsky")
                    .WithAuthor("Constance Garnett - translator")
                    .WithAsin("B00EZAXAF8")
                    .WithExternalIdentifier(AudiobookExternalIdentifierType.Asin, "B00EZAXAF8", "us", isPrimary: true, source: AudiobookExternalIdentifierSource.Manual, valueNormalized: "B00EZAXAF8")
                    .Build();
                db.Audiobooks.Add(audiobook);
                await db.SaveChangesAsync();
                audiobookId = audiobook.Id;
            }

            // When the audiobook is rescanned
            using var client = factory.CreateClient();
            var response = await PostRescanAsync(client, audiobookId);

            // Then contributor names lose their role suffix
            Assert.True(response.IsSuccessStatusCode, await response.Content.ReadAsStringAsync());
            using var verificationScope = factory.Services.CreateScope();
            var verification = verificationScope.ServiceProvider.GetRequiredService<ListenArrDbContext>();
            var updated = await verification.Audiobooks.SingleAsync(book => book.Id == audiobookId);
            Assert.Equal(new[] { "Fyodor Dostoevsky", "Constance Garnett" }, updated.Authors);
        }

        [Fact]
        public async Task RescanMetadata_UsesIdentifiersAndUpdatesAudiobook()
        {
            // Given an audiobook with stale metadata and fixture-backed provider metadata
            var factory = _factory;
            await EnsureAudibleMetadataSourceAsync(factory);
            int audiobookId;
            using (var scope = factory.Services.CreateScope())
            {
                var db = scope.ServiceProvider.GetRequiredService<ListenArrDbContext>();
                var audiobook = new AudiobookBuilder()
                    .WithTitle("Broken Title")
                    .WithAuthor("Wrong Author")
                    .WithMonitored()
                    .WithAsin("B0TESTASIN")
                    .WithExternalIdentifier(AudiobookExternalIdentifierType.Asin, "B0TESTASIN", "us", isPrimary: true, source: AudiobookExternalIdentifierSource.Manual, valueNormalized: "B0TESTASIN")
                    .Build();

                db.Audiobooks.Add(audiobook);
                await db.SaveChangesAsync();
                audiobookId = audiobook.Id;
            }

            // When the audiobook is rescanned
            var client = factory.CreateClient();
            var response = await PostRescanAsync(client, audiobookId);
            // Then the fixture metadata replaces the stale fields
            var responseBody = await response.Content.ReadAsStringAsync();
            Assert.True(
                response.IsSuccessStatusCode,
                $"Expected success but got {(int)response.StatusCode} {response.StatusCode}: {responseBody}");

            await using (var stream = new System.IO.MemoryStream(System.Text.Encoding.UTF8.GetBytes(responseBody)))
            using (var json = await JsonDocument.ParseAsync(stream))
            {
                Assert.Equal("Metadata rescanned successfully", json.RootElement.GetProperty("message").GetString());
                Assert.Equal("Audible", json.RootElement.GetProperty("source").GetString());
                Assert.Equal("B0TESTASIN", json.RootElement.GetProperty("asin").GetString());
            }

            using (var scope = factory.Services.CreateScope())
            {
                var db = scope.ServiceProvider.GetRequiredService<ListenArrDbContext>();
                var updated = await db.Audiobooks
                    .Include(a => a.ExternalIdentifiers)
                    .FirstAsync(a => a.Id == audiobookId);

                Assert.Equal("Fixed Metadata Title", updated.Title);
                Assert.Equal("Recovered Subtitle", updated.Subtitle);
                Assert.Contains("Correct Author", updated.Authors ?? new List<string>());
                Assert.Contains("Correct Narrator", updated.Narrators ?? new List<string>());
                Assert.Equal("Test Publisher", updated.Publisher);
                Assert.Equal("<p>Recovered description</p>", updated.Description);
                Assert.True(!string.IsNullOrWhiteSpace(updated.PublishedDate));
                Assert.StartsWith("2024-01-", updated.PublishedDate);
                Assert.Equal("2024", updated.PublishYear);
                Assert.Equal(615, updated.Runtime);
                Assert.Contains("Fantasy", updated.Genres ?? new List<string>());
                Assert.Contains("Epic Fantasy", updated.Genres ?? new List<string>());
                Assert.Contains("9781234567897", updated.Isbn ?? new List<string>());
                Assert.Contains(updated.ExternalIdentifiers ?? new List<AudiobookExternalIdentifier>(), i =>
                    i.Type == AudiobookExternalIdentifierType.Isbn &&
                    i.ValueNormalized == "9781234567897");
            }

            var detailResponse = await client.GetAsync($"/api/v1/library/{audiobookId}");
            detailResponse.EnsureSuccessStatusCode();
            using (var detailJson = JsonDocument.Parse(await detailResponse.Content.ReadAsStringAsync()))
            {
                var genres = detailJson.RootElement.GetProperty("genres").EnumerateArray().Select(e => e.GetString()).ToList();
                Assert.Contains("Fantasy", genres);
                Assert.Contains("Epic Fantasy", genres);
            }

        }

        [Fact]
        public async Task RescanMetadata_KeepsTheRegionOfTheImportedAsinIdentifier()
        {
            // Given an imported ASIN from the French catalogue
            var factory = _factory;
            await EnsureAudibleMetadataSourceAsync(factory);
            int audiobookId;
            using (var scope = factory.Services.CreateScope())
            {
                var db = scope.ServiceProvider.GetRequiredService<ListenArrDbContext>();
                var audiobook = new AudiobookBuilder()
                    .WithTitle("Dragons et serpents")
                    .WithAuthor("Robin Hobb")
                    .WithMonitored()
                    .WithAsin("B077XZC72T")
                    .WithExternalIdentifier(AudiobookExternalIdentifierType.Asin, "B077XZC72T", "fr", isPrimary: true, source: AudiobookExternalIdentifierSource.Imported, valueNormalized: "B077XZC72T")
                    .Build();

                db.Audiobooks.Add(audiobook);
                await db.SaveChangesAsync();
                audiobookId = audiobook.Id;
            }

            // When the audiobook is rescanned
            var response = await PostRescanAsync(factory.CreateClient(), audiobookId);
            // Then the French catalogue supplies metadata and keeps the ASIN region
            Assert.True(response.IsSuccessStatusCode, await response.Content.ReadAsStringAsync());

            using (var scope = factory.Services.CreateScope())
            {
                var db = scope.ServiceProvider.GetRequiredService<ListenArrDbContext>();
                var updated = await db.Audiobooks
                    .Include(a => a.ExternalIdentifiers)
                    .FirstAsync(a => a.Id == audiobookId);

                // The ISBN proves the imported identifiers were rebuilt by this rescan.
                Assert.Contains(updated.ExternalIdentifiers!, i =>
                    i.Type == AudiobookExternalIdentifierType.Isbn && i.ValueNormalized == "9782290000007");
                var asin = Assert.Single(updated.ExternalIdentifiers!, i => i.Type == AudiobookExternalIdentifierType.Asin);
                Assert.Equal("fr", asin.Region);
            }
        }

        [Fact]
        public async Task RescanMetadata_DoesNotSwitchCatalogueWhenTheAsinRegionHasNoRecord()
        {
            // Given a French ASIN with no French catalogue record
            var factory = _factory;
            await EnsureAudibleMetadataSourceAsync(factory);
            int audiobookId;
            using (var scope = factory.Services.CreateScope())
            {
                var db = scope.ServiceProvider.GetRequiredService<ListenArrDbContext>();
                var audiobook = new AudiobookBuilder()
                    .WithTitle("Une princesse de Mars")
                    .WithAuthor("Edgar Rice Burroughs")
                    .WithMonitored()
                    .WithAsin("B008DFUGCQ")
                    .WithExternalIdentifier(AudiobookExternalIdentifierType.Asin, "B008DFUGCQ", "fr", isPrimary: true, source: AudiobookExternalIdentifierSource.Manual, valueNormalized: "B008DFUGCQ")
                    .Build();

                db.Audiobooks.Add(audiobook);
                await db.SaveChangesAsync();
                audiobookId = audiobook.Id;
            }

            // When the audiobook is rescanned
            var response = await PostRescanAsync(factory.CreateClient(), audiobookId);
            // Then no other catalogue is tried and the record stays unchanged
            Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);

            using (var scope = factory.Services.CreateScope())
            {
                var db = scope.ServiceProvider.GetRequiredService<ListenArrDbContext>();
                var unchanged = await db.Audiobooks
                    .Include(a => a.ExternalIdentifiers)
                    .FirstAsync(a => a.Id == audiobookId);

                Assert.Equal("Une princesse de Mars", unchanged.Title);
                var asin = Assert.Single(unchanged.ExternalIdentifiers!, i => i.Type == AudiobookExternalIdentifierType.Asin);
                Assert.Equal("fr", asin.Region);
            }
        }

        [Fact]
        public async Task RescanMetadata_PublishesImageOnlyAfterMetadataCommit()
        {
            // Given fixture metadata with a cover image
            const string asin = "B0IMGORDER";
            const string sourceImage = "https://example.test/cover.jpg";
            Microsoft.AspNetCore.Mvc.Testing.WebApplicationFactory<Program>?
                configuredFactory = null;
            var imageCache = new Mock<IImageCacheService>();
            imageCache.Setup(service => service.MoveToLibraryStorageAsync(
                    asin,
                    sourceImage,
                    It.IsAny<bool>()))
                .Returns(async () =>
                {
                    using var scope = configuredFactory!.Services.CreateScope();
                    var db = scope.ServiceProvider
                        .GetRequiredService<ListenArrDbContext>();
                    var persisted = await db.Audiobooks.AsNoTracking()
                        .SingleAsync(candidate => candidate.Asin == asin);
                    Assert.Equal("Committed Before Image", persisted.Title);
                    Assert.Equal(sourceImage, persisted.ImageUrl);
                    return "library-images/committed-cover.jpg";
                });
            configuredFactory = _factory.WithWebHostBuilder(builder =>
            {
                builder.ConfigureServices(services =>
                {
                    services.RemoveAll<IImageCacheService>();
                    services.AddSingleton(imageCache.Object);
                });
            });
            await EnsureAudibleMetadataSourceAsync(configuredFactory);

            int audiobookId;
            using (var scope = configuredFactory.Services.CreateScope())
            {
                var db = scope.ServiceProvider
                    .GetRequiredService<ListenArrDbContext>();
                var audiobook = new AudiobookBuilder()
                    .WithTitle("Before Image Rescan")
                    .WithAsin(asin)
                    .WithExternalIdentifier(AudiobookExternalIdentifierType.Asin, asin, "us", isPrimary: true, source: AudiobookExternalIdentifierSource.Manual, valueNormalized: asin)
                    .Build();
                db.Audiobooks.Add(audiobook);
                await db.SaveChangesAsync();
                audiobookId = audiobook.Id;
            }

            // When the audiobook is rescanned
            var response = await PostRescanAsync(
                configuredFactory.CreateClient(),
                audiobookId);

            // Then the image is published only after the metadata commit
            response.EnsureSuccessStatusCode();
            using var verificationScope =
                configuredFactory.Services.CreateScope();
            var verification = verificationScope.ServiceProvider
                .GetRequiredService<ListenArrDbContext>();
            var updated = await verification.Audiobooks.AsNoTracking()
                .SingleAsync(candidate => candidate.Id == audiobookId);
            Assert.Equal(
                "/library-images/committed-cover.jpg",
                updated.ImageUrl);
            imageCache.Verify(service => service.MoveToLibraryStorageAsync(
                asin,
                sourceImage,
                It.IsAny<bool>()), Times.Once);
        }

        [Fact]
        public async Task RescanMetadata_BasePathChangesDuringProviderLookup_PreservesCurrentPath()
        {
            // Given a fixture-backed metadata lookup that pauses mid-request
            var lookupStarted = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            var releaseLookup = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            var factory = _factory.WithWebHostBuilder(builder =>
            {
                builder.ConfigureServices(services => RegisterTestMetadataService(services, async call =>
                {
                    lookupStarted.SetResult();
                    await releaseLookup.Task;
                    return await call();
                }));
            });
            await EnsureAudibleMetadataSourceAsync(factory);

            var oldBasePath = Path.Join(Path.GetTempPath(), $"metadata-rescan-old-{Guid.NewGuid():N}");
            var newBasePath = Path.Join(Path.GetTempPath(), $"metadata-rescan-new-{Guid.NewGuid():N}");
            int audiobookId;
            using (var scope = factory.Services.CreateScope())
            {
                var db = scope.ServiceProvider.GetRequiredService<ListenArrDbContext>();
                var audiobook = new AudiobookBuilder()
                    .WithTitle("Before Race")
                    .WithBasePath(oldBasePath)
                    .WithAsin("B0PATHRACE")
                    .WithExternalIdentifier(AudiobookExternalIdentifierType.Asin, "B0PATHRACE", "us", isPrimary: true, source: AudiobookExternalIdentifierSource.Manual, valueNormalized: "B0PATHRACE")
                    .Build();
                db.Audiobooks.Add(audiobook);
                await db.SaveChangesAsync();
                audiobookId = audiobook.Id;
            }

            // When the base path changes while the provider lookup is in flight
            var client = factory.CreateClient();
            var rescan = PostRescanAsync(client, audiobookId);
            await lookupStarted.Task;
            using (var scope = factory.Services.CreateScope())
            {
                var db = scope.ServiceProvider.GetRequiredService<ListenArrDbContext>();
                var audiobook = await db.Audiobooks.SingleAsync(candidate => candidate.Id == audiobookId);
                audiobook.BasePath = newBasePath;
                await db.SaveChangesAsync();
            }

            releaseLookup.SetResult();
            var response = await rescan;
            // Then the rescan commits and keeps the current base path
            response.EnsureSuccessStatusCode();

            using var verificationScope = factory.Services.CreateScope();
            var verification = verificationScope.ServiceProvider.GetRequiredService<ListenArrDbContext>();
            var updated = await verification.Audiobooks.SingleAsync(candidate => candidate.Id == audiobookId);
            Assert.Equal(FileUtils.NormalizeStoredPath(newBasePath), updated.BasePath);
            Assert.Equal("Updated During Race", updated.Title);
        }

        [Fact]
        public async Task RescanMetadata_MetadataChangesDuringProviderLookup_ReturnsConflictWithoutOverwrite()
        {
            // Given a fixture-backed metadata lookup that pauses mid-request
            var lookupStarted = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            var releaseLookup = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            var factory = _factory.WithWebHostBuilder(builder =>
            {
                builder.ConfigureServices(services => RegisterTestMetadataService(services, async call =>
                {
                    lookupStarted.SetResult();
                    await releaseLookup.Task;
                    return await call();
                }));
            });
            await EnsureAudibleMetadataSourceAsync(factory);

            int audiobookId;
            using (var scope = factory.Services.CreateScope())
            {
                var db = scope.ServiceProvider.GetRequiredService<ListenArrDbContext>();
                var audiobook = new AudiobookBuilder()
                    .WithTitle("Original Title")
                    .WithAsin("B0METARACE")
                    .WithExternalIdentifier(AudiobookExternalIdentifierType.Asin, "B0METARACE", "us", isPrimary: true, source: AudiobookExternalIdentifierSource.Manual, valueNormalized: "B0METARACE")
                    .Build();
                db.Audiobooks.Add(audiobook);
                await db.SaveChangesAsync();
                audiobookId = audiobook.Id;
            }

            // When the metadata changes while the provider lookup is in flight
            var client = factory.CreateClient();
            var rescan = PostRescanAsync(client, audiobookId);
            await lookupStarted.Task;
            using (var scope = factory.Services.CreateScope())
            {
                var db = scope.ServiceProvider.GetRequiredService<ListenArrDbContext>();
                var audiobook = await db.Audiobooks.SingleAsync(candidate => candidate.Id == audiobookId);
                audiobook.Title = "Manual Title";
                await db.SaveChangesAsync();
            }

            releaseLookup.SetResult();
            var response = await rescan;
            // Then the rescan returns a conflict and does not overwrite the manual change
            Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
            Assert.Contains(
                "audiobook_metadata_changed",
                await response.Content.ReadAsStringAsync(),
                StringComparison.Ordinal);

            using var verificationScope = factory.Services.CreateScope();
            var verification = verificationScope.ServiceProvider.GetRequiredService<ListenArrDbContext>();
            Assert.Equal(
                "Manual Title",
                (await verification.Audiobooks.SingleAsync(candidate => candidate.Id == audiobookId)).Title);
        }

        [Fact]
        public async Task RescanMetadata_RequestCancelledDuringProviderLookup_DoesNotCommit()
        {
            // Given a fixture-backed metadata lookup that pauses mid-request
            const string asin = "B0CANCEL01";
            var lookupStarted = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            var releaseLookup = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            var factory = _factory.WithWebHostBuilder(builder =>
            {
                builder.ConfigureServices(services => RegisterTestMetadataService(services, async call =>
                {
                    lookupStarted.SetResult();
                    await releaseLookup.Task;
                    return await call();
                }));
            });
            await EnsureAudibleMetadataSourceAsync(factory);

            int audiobookId;
            using (var scope = factory.Services.CreateScope())
            {
                var db = scope.ServiceProvider.GetRequiredService<ListenArrDbContext>();
                var audiobook = new AudiobookBuilder()
                    .WithTitle("Original Title")
                    .WithAsin(asin)
                    .WithExternalIdentifier(AudiobookExternalIdentifierType.Asin, asin, "us", isPrimary: true, source: AudiobookExternalIdentifierSource.Manual, valueNormalized: asin)
                    .Build();
                db.Audiobooks.Add(audiobook);
                await db.SaveChangesAsync();
                audiobookId = audiobook.Id;
            }

            using var workflowScope = factory.Services.CreateScope();
            var workflow = workflowScope.ServiceProvider.GetRequiredService<LibraryMetadataRescanWorkflow>();
            using var cancellation = new CancellationTokenSource();
            var httpContext = new DefaultHttpContext
            {
                RequestAborted = cancellation.Token
            };

            // When the request is cancelled during the provider lookup
            var rescan = workflow.RescanAsync(audiobookId, httpContext);
            await lookupStarted.Task;
            cancellation.Cancel();
            releaseLookup.SetResult();

            // Then the rescan is cancelled and no metadata is committed
            await Assert.ThrowsAnyAsync<OperationCanceledException>(() => rescan);

            using var verificationScope = factory.Services.CreateScope();
            var verification = verificationScope.ServiceProvider.GetRequiredService<ListenArrDbContext>();
            Assert.Equal(
                "Original Title",
                (await verification.Audiobooks.SingleAsync(candidate => candidate.Id == audiobookId)).Title);
        }

        [Fact]
        public async Task RescanMetadata_Returns429_WhenRepeatedImmediately_ForSameAudiobookAndActor()
        {
            // Given a fixture-backed metadata service that counts lookups
            var metadataAttempts = 0;
            var factory = _factory.WithWebHostBuilder(builder =>
            {
                builder.ConfigureServices(services => RegisterTestMetadataService(services, async call =>
                {
                    metadataAttempts++;
                    return await call();
                }));
            });
            await EnsureAudibleMetadataSourceAsync(factory);

            int audiobookId;
            using (var scope = factory.Services.CreateScope())
            {
                var db = scope.ServiceProvider.GetRequiredService<ListenArrDbContext>();
                var audiobook = new AudiobookBuilder()
                    .WithTitle("Cooldown Book")
                    .WithMonitored()
                    .WithAsin("B0COOLDWN1")
                    .WithExternalIdentifier(AudiobookExternalIdentifierType.Asin, "B0COOLDWN1", "us", isPrimary: true, source: AudiobookExternalIdentifierSource.Manual, valueNormalized: "B0COOLDWN1")
                    .Build();

                db.Audiobooks.Add(audiobook);
                await db.SaveChangesAsync();
                audiobookId = audiobook.Id;
            }

            // When the same audiobook is rescanned twice in a row
            var client = factory.CreateClient();
            var first = await PostRescanAsync(client, audiobookId);
            Assert.True(first.IsSuccessStatusCode, await first.Content.ReadAsStringAsync());

            // Then the second request is rate limited without another provider lookup
            var second = await PostRescanAsync(client, audiobookId);
            Assert.Equal(HttpStatusCode.TooManyRequests, second.StatusCode);
            Assert.True(second.Headers.TryGetValues("Retry-After", out var retryAfterValues));
            Assert.True(int.TryParse(retryAfterValues!.FirstOrDefault(), out var retryAfter));
            Assert.True(retryAfter > 0);

            using (var json = JsonDocument.Parse(await second.Content.ReadAsStringAsync()))
            {
                Assert.Equal("Rescan cooldown active. Please wait " + retryAfter + " seconds before rescanning this audiobook again.", json.RootElement.GetProperty("message").GetString());
                Assert.Equal(retryAfter, json.RootElement.GetProperty("retryAfterSeconds").GetInt32());
            }

            Assert.Equal(1, metadataAttempts);
        }

        [Fact]
        public async Task RescanMetadata_CapsProviderAttempts_PerRequest()
        {
            // Given a fixture-backed metadata service that counts lookups and identifiers with no fixture
            var metadataAttempts = 0;
            var factory = _factory.WithWebHostBuilder(builder =>
            {
                builder.ConfigureServices(services => RegisterTestMetadataService(services, async call =>
                {
                    metadataAttempts++;
                    return await call();
                }));
            });
            await EnsureAudibleMetadataSourceAsync(factory);

            int audiobookId;
            using (var scope = factory.Services.CreateScope())
            {
                var db = scope.ServiceProvider.GetRequiredService<ListenArrDbContext>();
                var audiobookBuilder = new AudiobookBuilder()
                    .WithTitle("Cap Test")
                    .WithMonitored();
                for (var i = 1; i <= 10; i++)
                {
                    audiobookBuilder.WithExternalIdentifier(
                        AudiobookExternalIdentifierType.Asin,
                        $"B{i:000000000}",
                        "us",
                        isPrimary: i == 1,
                        source: AudiobookExternalIdentifierSource.Manual);
                }
                var audiobook = audiobookBuilder.Build();

                db.Audiobooks.Add(audiobook);
                await db.SaveChangesAsync();
                audiobookId = audiobook.Id;
            }

            // When the audiobook with ten identifiers is rescanned
            var client = factory.CreateClient();
            var response = await PostRescanAsync(client, audiobookId);

            // Then lookups stop at eight attempts and the request reports no metadata
            Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
            using (var json = JsonDocument.Parse(await response.Content.ReadAsStringAsync()))
            {
                Assert.Equal("No metadata found using the available identifiers.", json.RootElement.GetProperty("message").GetString());
                Assert.False(json.RootElement.TryGetProperty("attempts", out _));
            }

            Assert.Equal(8, metadataAttempts);
        }

        private static async Task EnsureAudibleMetadataSourceAsync(Microsoft.AspNetCore.Mvc.Testing.WebApplicationFactory<Program> factory)
        {
            using var scope = factory.Services.CreateScope();
            var db = scope.ServiceProvider.GetRequiredService<ListenArrDbContext>();
            if (await db.ApiConfigurations.AnyAsync(api => api.Type == "metadata" && api.Name == "Audible"))
            {
                return;
            }

            db.ApiConfigurations.Add(new ApiConfiguration
            {
                Name = "Audible",
                BaseUrl = "https://api.audible.com",
                Type = "metadata",
                IsEnabled = true,
                Priority = 0
            });
            await db.SaveChangesAsync();
        }

        private static void RegisterTestMetadataService(
            IServiceCollection services,
            Func<Func<Task<AudiobookMetadataEnvelope?>>, Task<AudiobookMetadataEnvelope?>> aroundGetMetadata)
        {
            services.RemoveAll<IAudiobookMetadataService>();
            services.AddScoped<IAudiobookMetadataService>(sp => new TestMetadataService(
                new AudiobookMetadataService(
                    sp.GetRequiredService<ISearchService>(),
                    sp.GetRequiredService<AudibleService>(),
                    sp.GetRequiredService<IAudnexusService>(),
                    sp.GetRequiredService<ILogger<AudiobookMetadataService>>()),
                aroundGetMetadata));
        }

        private static async Task<HttpResponseMessage> PostRescanAsync(HttpClient client, int audiobookId)
        {
            var csrfToken = await GetAntiforgeryTokenAsync(client);
            using var request = new HttpRequestMessage(HttpMethod.Post, $"/api/v1/library/{audiobookId}/rescan-metadata");
            request.Headers.Add("X-XSRF-TOKEN", csrfToken);
            return await client.SendAsync(request);
        }

        private static async Task<string> GetAntiforgeryTokenAsync(HttpClient client)
        {
            var tokenResponse = await client.GetAsync("/api/v1/antiforgery/token");
            tokenResponse.EnsureSuccessStatusCode();
            using var tokenJson = JsonDocument.Parse(await tokenResponse.Content.ReadAsStringAsync());
            var csrfToken = tokenJson.RootElement.GetProperty("token").GetString();
            Assert.False(string.IsNullOrWhiteSpace(csrfToken));
            return csrfToken!;
        }

        private sealed class TestMetadataService : IAudiobookMetadataService
        {
            private readonly IAudiobookMetadataService _inner;
            private readonly Func<Func<Task<AudiobookMetadataEnvelope?>>, Task<AudiobookMetadataEnvelope?>> _aroundGetMetadata;

            public TestMetadataService(
                IAudiobookMetadataService inner,
                Func<Func<Task<AudiobookMetadataEnvelope?>>, Task<AudiobookMetadataEnvelope?>> aroundGetMetadata)
            {
                _inner = inner;
                _aroundGetMetadata = aroundGetMetadata;
            }

            public Task<AudiobookMetadataEnvelope?> GetMetadataAsync(string asin, string region = "us", bool cache = true) =>
                _aroundGetMetadata(() => _inner.GetMetadataAsync(asin, region, cache));

            public Task<AudibleBookResponse?> GetAudibleMetadataAsync(string asin, string region = "us", bool cache = true) =>
                _inner.GetAudibleMetadataAsync(asin, region, cache);
        }
    }
}
