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
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Listenarr.Infrastructure.Persistence.Repositories;
using Listenarr.Tests.Builders;

namespace Listenarr.Tests.Features.Infrastructure.Repositories
{
    public class AudiobookRepositoryTests
    {
        [Fact]
        public async Task GetAll_IncludesWantedFlag_ForMonitoredWithoutFiles()
        {
            var options = new DbContextOptionsBuilder<ListenArrDbContext>()
                .UseInMemoryDatabase(Guid.NewGuid().ToString())
                .Options;

            using var db = new ListenArrDbContext(options);

            // Monitored without files -> wanted = true
            var wantedBook = new AudiobookBuilder().WithTitle("Wanted Book").WithMonitored().Build();
            db.Audiobooks.Add(wantedBook);

            // Monitored with files -> wanted = false
            var hasFileBook = new AudiobookBuilder().WithTitle("Has File").WithMonitored().Build();
            db.Audiobooks.Add(hasFileBook);
            await db.SaveChangesAsync();

            var file = new AudiobookFileBuilder().WithAudiobook(hasFileBook).WithPath("C:\\temp\\f.m4b").WithSize(1234).Build();
            db.AudiobookFiles.Add(file);
            await db.SaveChangesAsync();

            // Exercise repository directly similar to controller
            var audiobooks = await db.Audiobooks.Include(a => a.Files).ToListAsync();

            var dto = audiobooks.Select(a => new
            {
                id = a.Id,
                wanted = a.Monitored && (a.Files == null || !a.Files.Any())
            }).ToList();

            var wantedDto = dto.First(d => d.id == wantedBook.Id);
            var hasFileDto = dto.First(d => d.id == hasFileBook.Id);

            Assert.True(wantedDto.wanted);
            Assert.False(hasFileDto.wanted);
        }

        [Theory]
        [InlineData("B000000001", "With identifier")]
        [InlineData(" b000000001 ", "With identifier")]
        [InlineData("B000000002", "Asin column only")]
        [InlineData("B000000003", null)]
        [InlineData("B000000009", null)]
        public async Task GetByAsinAsync_MatchesAsin_WithoutNullComparisonWarning(string asin, string? expectedTitle)
        {
            await using var connection = new SqliteConnection("Filename=:memory:");
            await connection.OpenAsync();
            var options = new DbContextOptionsBuilder<ListenArrDbContext>()
                .UseSqlite(connection)
                .ConfigureWarnings(warnings => warnings.Throw(
                    CoreEventId.PossibleUnintendedCollectionNavigationNullComparisonWarning))
                .Options;
            await using (var seed = new ListenArrDbContext(options))
            {
                await seed.Database.EnsureCreatedAsync();
                var withIdentifier = new AudiobookBuilder().WithTitle("With identifier").Build();
                var asinColumnOnly = new AudiobookBuilder().WithTitle("Asin column only").WithAsin("B000000002").Build();
                seed.Audiobooks.AddRange(withIdentifier, asinColumnOnly);
                await seed.SaveChangesAsync();
                seed.AudiobookExternalIdentifiers.Add(new AudiobookExternalIdentifier
                {
                    AudiobookId = withIdentifier.Id,
                    Type = AudiobookExternalIdentifierType.Asin,
                    ValueRaw = "B000000001",
                    ValueNormalized = "B000000001"
                });
                seed.AudiobookExternalIdentifiers.Add(new AudiobookExternalIdentifier
                {
                    AudiobookId = withIdentifier.Id,
                    Type = AudiobookExternalIdentifierType.Isbn,
                    ValueRaw = "B000000003",
                    ValueNormalized = "B000000003"
                });
                await seed.SaveChangesAsync();
            }

            await using var db = new ListenArrDbContext(options);
            var result = await new AudiobookRepository(db).GetByAsinAsync(asin);

            Assert.Equal(expectedTitle, result?.Title);
        }

        [Fact]
        public async Task GetAsinRegions_GivesEachAsinsRegion_PrimaryFirst()
        {
            var options = new DbContextOptionsBuilder<ListenArrDbContext>()
                .UseInMemoryDatabase(Guid.NewGuid().ToString())
                .Options;
            await using var db = new ListenArrDbContext(options);
            var book = new AudiobookBuilder().WithTitle("Book").WithAsin("B000000001").Build();
            db.Audiobooks.Add(book);
            await db.SaveChangesAsync();

            AudiobookExternalIdentifier Identifier(AudiobookExternalIdentifierType type, string value, string? region, bool isPrimary) =>
                new() { AudiobookId = book.Id, Type = type, ValueRaw = value, ValueNormalized = value, Region = region, IsPrimary = isPrimary };
            db.AudiobookExternalIdentifiers.AddRange(
                Identifier(AudiobookExternalIdentifierType.Asin, "B000000001", "uk", false),
                Identifier(AudiobookExternalIdentifierType.Asin, "B000000001", "fr", true),
                Identifier(AudiobookExternalIdentifierType.Asin, "B000000002", null, false),
                Identifier(AudiobookExternalIdentifierType.Isbn, "9781039400740", null, true));
            await db.SaveChangesAsync();

            var regions = await new AudiobookRepository(db).GetAsinRegionsAsync();

            Assert.Equal(2, regions.Count);
            Assert.Equal("fr", regions[(book.Id, "B000000001")]);
            Assert.Null(regions[(book.Id, "B000000002")]);
        }

        [Fact]
        public async Task GetAuthorAsinByNameAsync_UsesExplicitNameAssociations()
        {
            var options = new DbContextOptionsBuilder<ListenArrDbContext>()
                .UseInMemoryDatabase(Guid.NewGuid().ToString())
                .Options;
            await using var db = new ListenArrDbContext(options);
            var book = new AudiobookBuilder()
                .WithTitle("Co-authored Book")
                .WithAuthor("Jane Doe")
                .WithAuthor("John Smith")
                .WithAuthorAsin("B00JANEDOE")
                .WithAuthorAsin("B00JOHNSMI")
                .Build();
            db.Audiobooks.Add(book);
            await db.SaveChangesAsync();
            var repository = new AudiobookRepository(db);

            await repository.UpsertCachedAuthorAsync(new AuthorCacheEntry
            {
                AuthorName = "Jane Doe",
                AuthorAsin = "B00JANEDOE",
                Region = "us"
            });
            await repository.UpsertCachedAuthorAsync(new AuthorCacheEntry
            {
                AuthorName = "John Smith",
                AuthorAsin = "B00JOHNSMI",
                Region = "us"
            });

            Assert.Equal("B00JANEDOE", await repository.GetAuthorAsinByNameAsync("Jane Doe"));
            Assert.Equal("B00JOHNSMI", await repository.GetAuthorAsinByNameAsync("John Smith"));
            Assert.Null(await repository.GetAuthorAsinByNameAsync("Someone Else"));
        }

        [Theory]
        [InlineData(false, false)]
        [InlineData(false, true)]
        [InlineData(true, false)]
        [InlineData(true, true)]
        public async Task GetAuthorAsinByNameAsync_AuthorChangesNeverReassignLegacyAsins(
            bool rescan, bool hasNamedCache)
        {
            await using var connection = new SqliteConnection("DataSource=:memory:");
            await connection.OpenAsync();
            await using var db = new ListenArrDbContext(new DbContextOptionsBuilder<ListenArrDbContext>()
                .UseSqlite(connection).Options);
            await db.Database.EnsureCreatedAsync();
            var book = new Audiobook
            {
                Title = "Reordered credits",
                Authors = new() { "Jane Doe", "John Smith" },
                AuthorAsins = new() { "B00JANEDOE", "B00JOHNSMI" }
            };
            db.Audiobooks.Add(book);
            await db.SaveChangesAsync();
            var repository = new AudiobookRepository(db);
            if (hasNamedCache)
            {
                await repository.UpsertCachedAuthorAsync(new AuthorCacheEntry
                {
                    AuthorName = "Jane Doe",
                    AuthorAsin = "B00JANEDOE",
                    Region = "us"
                });
            }

            if (rescan)
            {
                var applyPatch = typeof(LibraryMetadataRescanWorkflow).GetMethod(
                    "ApplyMetadataRescanPatch",
                    System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Static)!;
                applyPatch.Invoke(null, new object[]
                {
                    book, new AudibleBookMetadata { Authors = new() { "John Smith", "Jane Doe" } }
                });
            }
            else
            {
                book.Authors = new() { "John Smith", "Jane Doe" };
            }
            await db.SaveChangesAsync();
            db.ChangeTracker.Clear();

            Assert.Equal(hasNamedCache ? "B00JANEDOE" : null,
                await repository.GetAuthorAsinByNameAsync("Jane Doe"));
            Assert.Null(await repository.GetAuthorAsinByNameAsync("John Smith"));
        }

        [Fact]
        public async Task GetAuthorAsinByNameAsync_ConflictingRegionalIdentitiesRequireNameLookup()
        {
            var options = new DbContextOptionsBuilder<ListenArrDbContext>()
                .UseInMemoryDatabase(Guid.NewGuid().ToString()).Options;
            await using var db = new ListenArrDbContext(options);
            var repository = new AudiobookRepository(db);
            await repository.UpsertCachedAuthorAsync(new AuthorCacheEntry
            {
                AuthorName = "Jane Doe",
                AuthorAsin = "B00JANEDOE",
                Region = "us"
            });
            await repository.UpsertCachedAuthorAsync(new AuthorCacheEntry
            {
                AuthorName = "Jane Doe",
                AuthorAsin = "B00OTHER11",
                Region = "uk"
            });

            Assert.Null(await repository.GetAuthorAsinByNameAsync("Jane Doe"));
        }

        [Fact]
        public async Task GetAuthorAsinByNameAsync_DoesNotBorrowAnotherAuthorsAsin()
        {
            var options = new DbContextOptionsBuilder<ListenArrDbContext>()
                .UseInMemoryDatabase(Guid.NewGuid().ToString())
                .Options;
            await using var db = new ListenArrDbContext(options);
            var book = new AudiobookBuilder()
                .WithTitle("Partially Resolved Book")
                .WithAuthor("Jane Doe")
                .WithAuthor("John Smith")
                .WithAuthorAsin("B00JANEDOE")
                .Build();
            db.Audiobooks.Add(book);
            await db.SaveChangesAsync();
            var repository = new AudiobookRepository(db);

            Assert.Null(await repository.GetAuthorAsinByNameAsync("John Smith"));
        }

        [Fact]
        public async Task GetAuthorAsinByNameAsync_DoesNotShiftAsinsWhenAnAuthorLookupIsMissing()
        {
            var options = new DbContextOptionsBuilder<ListenArrDbContext>()
                .UseInMemoryDatabase(Guid.NewGuid().ToString())
                .Options;
            await using var db = new ListenArrDbContext(options);
            // The middle author's lookup failed, so AuthorAsins holds only the first and
            // third ASINs and their positions no longer line up with Authors. Pairing by
            // index would hand John Smith the ASIN that belongs to Kim Lee.
            var book = new AudiobookBuilder()
                .WithTitle("Partially Resolved Co-authored Book")
                .WithAuthor("Jane Doe")
                .WithAuthor("John Smith")
                .WithAuthor("Kim Lee")
                .WithAuthorAsin("B00JANEDOE")
                .WithAuthorAsin("B00KIMLEE1")
                .Build();
            db.Audiobooks.Add(book);
            await db.SaveChangesAsync();
            var repository = new AudiobookRepository(db);

            Assert.Null(await repository.GetAuthorAsinByNameAsync("John Smith"));
            Assert.Null(await repository.GetAuthorAsinByNameAsync("Kim Lee"));
            // Even the author whose entry is still first gets nothing: the leftover list
            // cannot prove that the surviving entry belongs to them.
            Assert.Null(await repository.GetAuthorAsinByNameAsync("Jane Doe"));
        }

        [Fact]
        public async Task GetByIdQueries_DoNotTriggerMultipleCollectionIncludeWarning()
        {
            await using var connection = new SqliteConnection("DataSource=:memory:");
            await connection.OpenAsync();
            var options = new DbContextOptionsBuilder<ListenArrDbContext>()
                .UseSqlite(connection)
                .ConfigureWarnings(warnings => warnings.Throw(
                    RelationalEventId.MultipleCollectionIncludeWarning))
                .Options;
            await using var db = new ListenArrDbContext(options);
            await db.Database.EnsureCreatedAsync();

            var qualityProfile = new QualityProfile { Name = "Split Query Profile" };
            var audiobook = new Audiobook
            {
                Title = "Split Query Book",
                QualityProfile = qualityProfile,
                Files = [new AudiobookFile { Path = "/library/book.m4b" }],
                ExternalIdentifiers =
                [
                    new AudiobookExternalIdentifier
                    {
                        Type = AudiobookExternalIdentifierType.Asin,
                        ValueRaw = "B000SPLIT1",
                        ValueNormalized = "B000SPLIT1",
                        Source = AudiobookExternalIdentifierSource.Manual
                    }
                ],
                SeriesMemberships =
                [
                    new AudiobookSeriesMembership
                    {
                        SeriesName = "Split Query Series"
                    }
                ]
            };
            db.Audiobooks.Add(audiobook);
            await db.SaveChangesAsync();
            db.ChangeTracker.Clear();
            var repository = new AudiobookRepository(db);

            var tracked = Assert.IsType<Audiobook>(
                await repository.GetByIdAsync(audiobook.Id));
            Assert.NotNull(tracked.QualityProfile);
            Assert.Single(tracked.Files!);
            Assert.Single(tracked.ExternalIdentifiers!);
            Assert.Single(tracked.SeriesMemberships!);

            db.ChangeTracker.Clear();
            var snapshot = Assert.IsType<Audiobook>(
                await repository.GetByIdSnapshotAsync(audiobook.Id));
            Assert.NotNull(snapshot.QualityProfile);
            Assert.Single(snapshot.Files!);
            Assert.Single(snapshot.ExternalIdentifiers!);
            Assert.Single(snapshot.SeriesMemberships!);
            Assert.Equal(EntityState.Detached, db.Entry(snapshot).State);
        }

        [Fact]
        public async Task GetByIdsWithFilesAsync_ReturnsDetachedPreviewSnapshots()
        {
            var options = new DbContextOptionsBuilder<ListenArrDbContext>()
                .UseInMemoryDatabase(Guid.NewGuid().ToString())
                .Options;
            await using var db = new ListenArrDbContext(options);
            var audiobook = new Audiobook
            {
                Title = "Preview Snapshot",
                Files = [new AudiobookFile { Path = "/library/book.m4b" }]
            };
            db.Audiobooks.Add(audiobook);
            await db.SaveChangesAsync();
            var repository = new AudiobookRepository(db);

            var snapshot = Assert.Single(await repository.GetByIdsWithFilesAsync([audiobook.Id]));

            Assert.Equal(EntityState.Detached, db.Entry(snapshot).State);
            Assert.All(snapshot.Files!, file => Assert.Equal(EntityState.Detached, db.Entry(file).State));
        }

        [Fact]
        public async Task GetForScanAsync_DoesNotLoadUnneededNavigationGraphs()
        {
            var options = new DbContextOptionsBuilder<ListenArrDbContext>()
                .UseInMemoryDatabase(Guid.NewGuid().ToString())
                .Options;
            await using var db = new ListenArrDbContext(options);
            var qualityProfile = new QualityProfile { Name = "Scan Profile" };
            db.QualityProfiles.Add(qualityProfile);
            await db.SaveChangesAsync();
            var audiobook = new Audiobook
            {
                Title = "Narrow Scan Read",
                BasePath = "/library/book",
                QualityProfileId = qualityProfile.Id
            };
            db.Audiobooks.Add(audiobook);
            await db.SaveChangesAsync();
            db.AudiobookFiles.Add(new AudiobookFile
            {
                AudiobookId = audiobook.Id,
                Path = "/library/book/book.m4b"
            });
            db.AudiobookExternalIdentifiers.Add(new AudiobookExternalIdentifier
            {
                AudiobookId = audiobook.Id,
                Type = AudiobookExternalIdentifierType.Asin,
                ValueRaw = "B000SCAN01",
                ValueNormalized = "B000SCAN01",
                Source = AudiobookExternalIdentifierSource.Manual
            });
            db.AudiobookSeriesMemberships.Add(new AudiobookSeriesMembership
            {
                AudiobookId = audiobook.Id,
                SeriesName = "Scan Series"
            });
            await db.SaveChangesAsync();
            db.ChangeTracker.Clear();
            var repository = new AudiobookRepository(db);

            var tracked = Assert.IsType<Audiobook>(
                await repository.GetForScanAsync(audiobook.Id));

            var entry = db.Entry(tracked);
            Assert.False(entry.Collection(candidate => candidate.Files!).IsLoaded);
            Assert.False(entry.Collection(candidate => candidate.ExternalIdentifiers!).IsLoaded);
            Assert.False(entry.Collection(candidate => candidate.SeriesMemberships!).IsLoaded);
            Assert.False(entry.Reference(candidate => candidate.QualityProfile).IsLoaded);
            Assert.Null(tracked.Files);
            Assert.Null(tracked.ExternalIdentifiers);
            Assert.Null(tracked.SeriesMemberships);
            Assert.Null(tracked.QualityProfile);

            db.ChangeTracker.Clear();
            var snapshot = Assert.IsType<Audiobook>(
                await repository.GetForScanSnapshotAsync(audiobook.Id));
            Assert.Equal(EntityState.Detached, db.Entry(snapshot).State);
            Assert.Null(snapshot.Files);
            Assert.Null(snapshot.ExternalIdentifiers);
            Assert.Null(snapshot.SeriesMemberships);
            Assert.Null(snapshot.QualityProfile);

            var updateSnapshot = Assert.IsType<Audiobook>(
                await repository.GetForUpdateSnapshotAsync(audiobook.Id));
            Assert.Equal(EntityState.Detached, db.Entry(updateSnapshot).State);
            Assert.Null(updateSnapshot.Files);
            Assert.Null(updateSnapshot.ExternalIdentifiers);
            Assert.Null(updateSnapshot.SeriesMemberships);
            Assert.Null(updateSnapshot.QualityProfile);
        }

        [Fact]
        public async Task TryUpdateBasePathAsync_InitialPlacementAndRollback_CannotOverwriteNewerPlacement()
        {
            await using var connection = new SqliteConnection("DataSource=:memory:");
            await connection.OpenAsync();
            var options = new DbContextOptionsBuilder<ListenArrDbContext>()
                .UseSqlite(connection).Options;
            await using var db = new ListenArrDbContext(options);
            await db.Database.EnsureCreatedAsync();
            var repository = new AudiobookRepository(db);
            var book = await repository.AddAsync(new AudiobookBuilder()
                .WithTitle("Placement compare-and-set").Build());
            Assert.Null(book.BasePath);
            Assert.True(await repository.TryUpdateBasePathAsync(book.Id, null, "/library/first"));
            Assert.False(await repository.TryUpdateBasePathAsync(book.Id, null, "/library/stale"));
            await using (var other = new ListenArrDbContext(options))
                Assert.True(await new AudiobookRepository(other).TryUpdateBasePathAsync(book.Id, "/library/first", "/library/second"));
            Assert.False(await repository.TryUpdateBasePathAsync(book.Id, "/library/first", null));
            Assert.Equal("/library/second", (await repository.GetByIdSnapshotAsync(book.Id))!.BasePath);
            Assert.True(await repository.TryUpdateBasePathAsync(book.Id, "/library/second", null));
            Assert.Null((await repository.GetByIdSnapshotAsync(book.Id))!.BasePath);
            Assert.False(await repository.TryUpdateBasePathAsync(int.MaxValue, null, "/library/missing"));
        }

        [Fact]
        public async Task UpdateAsync_TrackedMetadataChange_DoesNotOverwriteNewerBasePathFromAnotherContext()
        {
            var databaseName = Guid.NewGuid().ToString();
            var options = new DbContextOptionsBuilder<ListenArrDbContext>()
                .UseInMemoryDatabase(databaseName)
                .Options;
            int audiobookId;

            await using (var seed = new ListenArrDbContext(options))
            {
                var audiobook = new AudiobookBuilder()
                    .WithTitle("Concurrent Update")
                    .WithBasePath("/library/source")
                    .Build();
                seed.Audiobooks.Add(audiobook);
                await seed.SaveChangesAsync();
                audiobookId = audiobook.Id;
            }

            await using var metadataContext = new ListenArrDbContext(options);
            var metadataRepository = new AudiobookRepository(metadataContext);
            var staleMetadataEntity = await metadataRepository.GetByIdAsync(audiobookId);
            Assert.NotNull(staleMetadataEntity);

            await using (var moveContext = new ListenArrDbContext(options))
            {
                var movedAudiobook = await moveContext.Audiobooks.SingleAsync(candidate => candidate.Id == audiobookId);
                movedAudiobook.BasePath = "/library/target";
                await moveContext.SaveChangesAsync();
            }

            staleMetadataEntity!.Monitored = false;
            await metadataRepository.UpdateAsync(staleMetadataEntity);

            await using var verification = new ListenArrDbContext(options);
            var persisted = await verification.Audiobooks.SingleAsync(candidate => candidate.Id == audiobookId);
            Assert.Equal("/library/target", persisted.BasePath);
            Assert.False(persisted.Monitored);
        }

        [Fact]
        public async Task UpdateAsync_DetachedMetadataChange_PreservesPathReferencesAndAddedDate()
        {
            var databaseName = Guid.NewGuid().ToString();
            var options = new DbContextOptionsBuilder<ListenArrDbContext>()
                .UseInMemoryDatabase(databaseName)
                .Options;
            Audiobook staleMetadataEntity;

            await using (var seed = new ListenArrDbContext(options))
            {
                var audiobook = new AudiobookBuilder()
                    .WithTitle("Detached Concurrent Update")
                    .WithBasePath("/library/source")
                    .Build();
                audiobook.FilePath = "/library/source/book.m4b";
                audiobook.FileSize = 100;
                audiobook.ImageUrl = "/library/source/cover.jpg";
                audiobook.Added = new DateTime(2026, 8, 19, 18, 30, 0, DateTimeKind.Utc);
                seed.Audiobooks.Add(audiobook);
                await seed.SaveChangesAsync();
                staleMetadataEntity = await seed.Audiobooks
                    .AsNoTracking()
                    .SingleAsync(candidate => candidate.Id == audiobook.Id);
            }

            await using (var moveContext = new ListenArrDbContext(options))
            {
                var movedAudiobook = await moveContext.Audiobooks
                    .SingleAsync(candidate => candidate.Id == staleMetadataEntity.Id);
                movedAudiobook.BasePath = "/library/target";
                movedAudiobook.FilePath = "/library/target/book.m4b";
                movedAudiobook.FileSize = 200;
                movedAudiobook.ImageUrl = "/library/target/cover.jpg";
                await moveContext.SaveChangesAsync();
            }

            staleMetadataEntity.Monitored = false;
            staleMetadataEntity.Added = null;
            await using (var metadataContext = new ListenArrDbContext(options))
            {
                var metadataRepository = new AudiobookRepository(metadataContext);
                await metadataRepository.UpdateAsync(staleMetadataEntity);
            }

            await using var verification = new ListenArrDbContext(options);
            var persisted = await verification.Audiobooks
                .SingleAsync(candidate => candidate.Id == staleMetadataEntity.Id);
            Assert.Equal("/library/target", persisted.BasePath);
            Assert.Equal("/library/target/book.m4b", persisted.FilePath);
            Assert.Equal(200, persisted.FileSize);
            Assert.Equal("/library/target/cover.jpg", persisted.ImageUrl);
            Assert.Equal(new DateTime(2026, 8, 19, 18, 30, 0, DateTimeKind.Utc), persisted.Added);
            Assert.False(persisted.Monitored);
        }

        [Fact]
        public async Task UpdateWithIdentifierReplaceAsync_DoesNotOverwriteNewerBasePath()
        {
            var databaseName = Guid.NewGuid().ToString();
            var options = new DbContextOptionsBuilder<ListenArrDbContext>()
                .UseInMemoryDatabase(databaseName)
                .Options;
            int audiobookId;

            await using (var seed = new ListenArrDbContext(options))
            {
                var audiobook = new AudiobookBuilder()
                    .WithTitle("Identifier Update")
                    .WithBasePath("/library/source")
                    .Build();
                seed.Audiobooks.Add(audiobook);
                await seed.SaveChangesAsync();
                audiobookId = audiobook.Id;
            }

            await using var identifierContext = new ListenArrDbContext(options);
            var repository = new AudiobookRepository(identifierContext);
            var staleAudiobook = await repository.GetByIdAsync(audiobookId);
            Assert.NotNull(staleAudiobook);

            await using (var moveContext = new ListenArrDbContext(options))
            {
                var movedAudiobook = await moveContext.Audiobooks.SingleAsync(candidate => candidate.Id == audiobookId);
                movedAudiobook.BasePath = "/library/target";
                await moveContext.SaveChangesAsync();
            }

            await repository.UpdateWithIdentifierReplaceAsync(
                staleAudiobook!,
                [new AudiobookExternalIdentifier
                {
                    Type = AudiobookExternalIdentifierType.Asin,
                    ValueRaw = "B012345678",
                    ValueNormalized = "B012345678",
                    IsPrimary = true,
                    Source = AudiobookExternalIdentifierSource.Manual
                }]);

            await using var verification = new ListenArrDbContext(options);
            var persisted = await verification.Audiobooks
                .Include(audiobook => audiobook.ExternalIdentifiers)
                .SingleAsync(candidate => candidate.Id == audiobookId);
            Assert.Equal("/library/target", persisted.BasePath);
            var identifier = Assert.Single(persisted.ExternalIdentifiers);
            Assert.Equal("B012345678", identifier.ValueNormalized);
        }

        [Fact]
        public async Task GetById_IncludesWantedFlag_Correctly()
        {
            var options = new DbContextOptionsBuilder<ListenArrDbContext>()
                .UseInMemoryDatabase(Guid.NewGuid().ToString())
                .Options;

            using var db = new ListenArrDbContext(options);

            var book = new AudiobookBuilder().WithTitle("Single Book").WithMonitored().Build();
            db.Audiobooks.Add(book);
            await db.SaveChangesAsync();

            // Initially should be wanted
            var updated = await db.Audiobooks.Include(a => a.Files).FirstOrDefaultAsync(a => a.Id == book.Id);
            var wanted = updated.Monitored && (updated.Files == null || !updated.Files.Any());
            Assert.True(wanted);

            // Add file and re-evaluate
            var file = new AudiobookFileBuilder().WithAudiobook(book).WithPath("C:\\temp\\single.m4b").WithSize(1024).Build();
            db.AudiobookFiles.Add(file);
            await db.SaveChangesAsync();

            var updated2 = await db.Audiobooks.Include(a => a.Files).FirstOrDefaultAsync(a => a.Id == book.Id);
            var wanted2 = updated2.Monitored && (updated2.Files == null || !updated2.Files.Any());
            Assert.False(wanted2);
        }
    }
}

