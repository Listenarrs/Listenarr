/*
 * Listenarr - Audiobook Management System
 * Copyright (C) 2024-2026 Listenarr Contributors
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
using Listenarr.Infrastructure.Persistence.Configurations;
using Listenarr.Tests.Common;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;

namespace Listenarr.Tests.Features.Infrastructure.Persistence;

[Trait("Name", nameof(AuthorIdentityPersistenceTests))]
[Trait("Category", "Infrastructure")]
public sealed class AuthorIdentityPersistenceTests : BaseTests
{
    private sealed class OptInContext(DbContextOptions<ListenArrDbContext> options)
        : ListenArrDbContext(options)
    {
        protected override void OnModelCreating(ModelBuilder modelBuilder)
        {
            base.OnModelCreating(modelBuilder);
            AuthorIdentityModel.Configure(modelBuilder);
        }
    }

    private static DbContextOptions<ListenArrDbContext> Options(SqliteConnection connection) =>
        new DbContextOptionsBuilder<ListenArrDbContext>().UseSqlite(connection).Options;

    private static async Task<SqliteConnection> OpenDatabaseAsync()
    {
        var connection = new SqliteConnection("Data Source=:memory:;Foreign Keys=True");
        try
        {
            await connection.OpenAsync();
            await using var context = new OptInContext(Options(connection));
            await context.Database.EnsureCreatedAsync();
            return connection;
        }
        catch
        {
            await connection.DisposeAsync();
            throw;
        }
    }

    private static async Task BackfillAndCommitAsync(OptInContext context)
    {
        await using var transaction = await context.Database.BeginTransactionAsync();
        await AuthorIdentityBackfill.BackfillAsync(context);
        await transaction.CommitAsync();
    }

    private static async Task ExpectConstraintAsync(OptInContext context, string sql)
    {
        var error = await Assert.ThrowsAsync<SqliteException>(() => context.Database.ExecuteSqlRawAsync(sql));
        Assert.Equal(19, error.SqliteErrorCode);
    }

    [Fact]
    public async Task OptInModel_DoesNotChangeProductionMigrationModel()
    {
        await using var connection = await OpenDatabaseAsync();
        await using var production = new ListenArrDbContext(Options(connection));
        await using var candidate = new OptInContext(Options(connection));
        Assert.Null(production.Model.FindEntityType(typeof(AuthorIdentity)));
        Assert.NotNull(candidate.Model.FindEntityType(typeof(AuthorIdentity)));
        Assert.Null(production.Model.FindEntityType(typeof(AudiobookAuthorState)));
    }

    [Fact]
    public async Task Backfill_PreservesEveryCreditWithoutGuessingFromLegacyIdentifiers()
    {
        await using var connection = await OpenDatabaseAsync();
        await using var context = new OptInContext(Options(connection));
        context.Audiobooks.AddRange(
            new Audiobook
            {
                Id = 1,
                Authors = [" Jane Doe ", "John Smith", "Kim Lee"],
                AuthorAsins = ["B000000001", "B000000003"]
            },
            new Audiobook
            {
                Id = 2,
                Authors = ["Jane Doe"]
            },
            new Audiobook
            {
                Id = 3
            });
        await context.SaveChangesAsync();
        context.ChangeTracker.Clear();
        await BackfillAndCommitAsync(context);

        var credits = await context.Set<AudiobookAuthor>()
            .OrderBy(credit => credit.AudiobookId).ThenBy(credit => credit.Position)
            .ToArrayAsync();
        Assert.Equal(new[] { " Jane Doe ", "John Smith", "Kim Lee", "Jane Doe" },
            credits.Select(credit => credit.CreditedName));
        Assert.Equal(new[] { 0, 1, 2, 0 }, credits.Select(credit => credit.Position));
        Assert.Equal(4, credits.Select(credit => credit.Id).Distinct().Count());
        Assert.Equal(4, credits.Select(credit => credit.AuthorId).Distinct().Count());
        Assert.All(await context.Set<AuthorIdentity>().ToListAsync(),
            author => Assert.Equal(AuthorIdentityStatus.Unresolved, author.Status));
        Assert.Empty(await context.Set<AuthorExternalIdentifier>().ToListAsync());
        Assert.Equal(3, await context.Set<AudiobookAuthorState>().CountAsync());
        Assert.Equal(new[] { "B000000001", "B000000003" },
            (await context.Audiobooks.FindAsync(1))!.AuthorAsins);
    }

    [Fact]
    public async Task Backfill_MalformedJsonInLaterBatchRollsBackEarlierWrites()
    {
        await using var connection = await OpenDatabaseAsync();
        await using var context = new OptInContext(Options(connection));
        context.Audiobooks.AddRange(Enumerable.Range(1, 129)
            .Select(id => new Audiobook
            {
                Id = id,
                Authors = ["Author"]
            }));
        await context.SaveChangesAsync();
        context.ChangeTracker.Clear();
        await context.Database.ExecuteSqlRawAsync(
            """UPDATE "Audiobooks" SET "Authors" = 'not json' WHERE "Id" = 129""");

        await using var transaction = await context.Database.BeginTransactionAsync();
        await Assert.ThrowsAsync<InvalidDataException>(() => AuthorIdentityBackfill.BackfillAsync(context));
        Assert.Empty(await context.Set<AudiobookAuthorState>().ToListAsync());
        Assert.Empty(await context.Set<AudiobookAuthor>().ToListAsync());
        Assert.Empty(await context.Set<AuthorIdentity>().ToListAsync());
        // Even if the caller commits after the error, the backfill savepoint
        // has removed all partial data. The real cutover must still abort.
        await transaction.CommitAsync();
        Assert.Equal(129, await context.Audiobooks.CountAsync());
    }

    [Fact]
    public async Task Backfill_RequiresTransactionAndRefusesToOverwriteExistingRows()
    {
        await using var connection = await OpenDatabaseAsync();
        await using var context = new OptInContext(Options(connection));
        context.Audiobooks.Add(new Audiobook
        {
            Id = 1,
            Authors = ["Author"]
        });
        await context.SaveChangesAsync();
        context.ChangeTracker.Clear();
        await Assert.ThrowsAsync<InvalidOperationException>(() => AuthorIdentityBackfill.BackfillAsync(context));
        await BackfillAndCommitAsync(context);
        var before = await context.Set<AudiobookAuthor>().AsNoTracking().SingleAsync();

        await using var transaction = await context.Database.BeginTransactionAsync();
        await Assert.ThrowsAsync<InvalidOperationException>(() => AuthorIdentityBackfill.BackfillAsync(context));
        await transaction.RollbackAsync();
        var after = await context.Set<AudiobookAuthor>().AsNoTracking().SingleAsync();
        Assert.Equal(before.Id, after.Id);
        Assert.Equal(before.AuthorId, after.AuthorId);
    }

    [Fact]
    public async Task Schema_EnforcesCreditAndIdentifierIntegrityWithoutUniqueNames()
    {
        await using var connection = await OpenDatabaseAsync();
        await using var context = new OptInContext(Options(connection));
        context.Audiobooks.Add(new Audiobook
        {
            Id = 1,
            Authors = ["Same Name", "Same Name"]
        });
        await context.SaveChangesAsync();
        context.ChangeTracker.Clear();
        await BackfillAndCommitAsync(context);

        Assert.Equal(2, await context.Set<AuthorIdentity>().CountAsync());
        var owners = await context.Set<AuthorIdentity>().OrderBy(author => author.Id).ToArrayAsync();
        Assert.Equal(owners[0].NormalizedSearchName, owners[1].NormalizedSearchName);
        await ExpectConstraintAsync(context, """
            INSERT INTO AudiobookAuthors (Id, AudiobookId, AuthorId, CreditedName, Position, Ownership)
            SELECT '11111111-1111-1111-1111-111111111111', AudiobookId, AuthorId, CreditedName, Position, Ownership
            FROM AudiobookAuthors WHERE Position = 0
            """);
        await ExpectConstraintAsync(context, """
            UPDATE AudiobookAuthors SET AuthorId = -1 WHERE Position = 0
            """);
        await ExpectConstraintAsync(context, """
            UPDATE AuthorIdentities SET Status = 3, MergedIntoAuthorId = Id
            """);
        await ExpectConstraintAsync(context, """
            INSERT INTO AuthorExternalIdentifiers (AuthorId, Provider, Region, Identifier, Evidence, VerifiedAt)
            SELECT Id, 'audible', 'us', 'B000000001', 0, NULL FROM AuthorIdentities LIMIT 1
            """);
        await context.Database.ExecuteSqlRawAsync("UPDATE AuthorIdentities SET Status = 1");
        await context.Database.ExecuteSqlRawAsync("""
            INSERT INTO AuthorExternalIdentifiers (AuthorId, Provider, Region, Identifier, Evidence, VerifiedAt)
            SELECT MIN(Id), 'audible', 'us', 'B000000001', 1, CURRENT_TIMESTAMP FROM AuthorIdentities
            """);
        await ExpectConstraintAsync(context, """
            INSERT INTO AuthorExternalIdentifiers (AuthorId, Provider, Region, Identifier, Evidence, VerifiedAt)
            SELECT MAX(Id), 'audible', 'us', 'B000000001', 1, CURRENT_TIMESTAMP FROM AuthorIdentities
            """);
        await ExpectConstraintAsync(context, """
            INSERT INTO AuthorExternalIdentifiers (AuthorId, Provider, Region, Identifier, Evidence, VerifiedAt)
            SELECT MAX(Id), 'Audible', 'US', 'b000000001', 1, CURRENT_TIMESTAMP FROM AuthorIdentities
            """);
        await ExpectConstraintAsync(context, """
            INSERT INTO AuthorExternalIdentifiers (AuthorId, Provider, Region, Identifier, Evidence, VerifiedAt)
            SELECT MAX(Id), 'audible' || char(0) || 'other', 'us', 'B000000002', 1, CURRENT_TIMESTAMP FROM AuthorIdentities
            """);
        await ExpectConstraintAsync(context, """
            INSERT INTO AuthorExternalIdentifiers (AuthorId, Provider, Region, Identifier, Evidence, VerifiedAt)
            SELECT MAX(Id), 'audible', 'us', 'B000000002' || char(0), 1, CURRENT_TIMESTAMP FROM AuthorIdentities
            """);
        await ExpectConstraintAsync(context, """
            INSERT INTO AudiobookAuthors (Id, AudiobookId, AuthorId, CreditedName, Position, Ownership)
            SELECT lower(Id), AudiobookId, AuthorId, CreditedName, 99, Ownership
            FROM AudiobookAuthors WHERE Position = 0
            """);
        Assert.Single(await context.Set<AuthorExternalIdentifier>().ToListAsync());
    }

    [Fact]
    public async Task Backfill_OuterRollbackLeavesLegacyDataAndAllowsRetry()
    {
        await using var connection = await OpenDatabaseAsync();
        await using var context = new OptInContext(Options(connection));
        context.Audiobooks.Add(new Audiobook
        {
            Id = 1,
            Authors = ["Author"]
        });
        await context.SaveChangesAsync();
        context.ChangeTracker.Clear();

        await using (var transaction = await context.Database.BeginTransactionAsync())
        {
            await AuthorIdentityBackfill.BackfillAsync(context);
            Assert.Single(await context.Set<AudiobookAuthor>().AsNoTracking().ToListAsync());
            await transaction.RollbackAsync();
        }

        Assert.Empty(await context.Set<AudiobookAuthor>().AsNoTracking().ToListAsync());
        Assert.Empty(await context.Set<AuthorIdentity>().AsNoTracking().ToListAsync());
        await BackfillAndCommitAsync(context);
        Assert.Single(await context.Set<AudiobookAuthor>().ToListAsync());
        Assert.Single(await context.Audiobooks.AsNoTracking().ToListAsync());
    }

    [Theory]
    [InlineData("")]
    [InlineData("  ")]
    [InlineData("Invalid\0Name")]
    public async Task Backfill_InvalidCreditFailsWithoutDroppingIt(string invalidName)
    {
        await using var connection = await OpenDatabaseAsync();
        await using var context = new OptInContext(Options(connection));
        context.Audiobooks.Add(new Audiobook
        {
            Id = 1,
            Authors = ["Author", invalidName]
        });
        await context.SaveChangesAsync();
        context.ChangeTracker.Clear();
        await using var transaction = await context.Database.BeginTransactionAsync();
        await Assert.ThrowsAsync<InvalidDataException>(() => AuthorIdentityBackfill.BackfillAsync(context));
        Assert.Empty(await context.Set<AudiobookAuthor>().ToListAsync());
        Assert.Empty(await context.Set<AuthorIdentity>().ToListAsync());
        await transaction.RollbackAsync();
        Assert.Equal(new[] { "Author", invalidName }, (await context.Audiobooks.FindAsync(1))!.Authors);
    }

    [Fact]
    public async Task CreditStateRevision_RejectsStaleWritersAndProtectsEmptyManualList()
    {
        await using var connection = await OpenDatabaseAsync();
        var options = Options(connection);
        await using (var setup = new OptInContext(options))
        {
            setup.Audiobooks.Add(new Audiobook
            {
                Id = 1
            });
            await setup.SaveChangesAsync();
            setup.ChangeTracker.Clear();
            await BackfillAndCommitAsync(setup);
        }

        await using var first = new OptInContext(options);
        await using var stale = new OptInContext(options);
        var current = await first.Set<AudiobookAuthorState>().SingleAsync();
        var old = await stale.Set<AudiobookAuthorState>().SingleAsync();
        current.ManualCreditsProtected = true;
        current.Revision++;
        await first.SaveChangesAsync();

        old.Revision++;
        await Assert.ThrowsAsync<DbUpdateConcurrencyException>(() => stale.SaveChangesAsync());
        await using var verification = new OptInContext(options);
        var persisted = await verification.Set<AudiobookAuthorState>().SingleAsync();
        Assert.True(persisted.ManualCreditsProtected);
        Assert.Equal(1L, persisted.Revision);
        Assert.Empty(await verification.Set<AudiobookAuthor>().ToListAsync());
    }
}
