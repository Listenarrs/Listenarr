/*
 * Listenarr - Audiobook Management System
 * Copyright (C) 2024-2026 Listenarr Contributors
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
using System.Text;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage;

namespace Listenarr.Infrastructure.Persistence;

/// <summary>
/// Local-only migration primitive for the opt-in author schema. Requires a
/// dedicated, empty change tracker and a caller-owned migration transaction.
/// The caller must quiesce writers and commit the validated cutover marker in
/// that same transaction. This primitive never activates the new schema.
/// </summary>
internal static class AuthorIdentityBackfill
{
    private const int BatchSize = 128;
    private const string Savepoint = "AuthorIdentityBackfill";

    internal static async Task BackfillAsync(
        ListenArrDbContext context,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(context);
        var transaction = context.Database.CurrentTransaction
            ?? throw new InvalidOperationException("Author backfill requires an active migration transaction.");
        if (!transaction.SupportsSavepoints)
            throw new InvalidOperationException("Author backfill requires transaction savepoints.");
        if (context.ChangeTracker.Entries().Any())
            throw new InvalidOperationException("Author backfill requires a dedicated context without tracked entities.");
        if (context.Model.FindEntityType(typeof(AuthorIdentity)) is null)
            throw new InvalidOperationException("The author identity schema is not registered.");

        if (await context.Set<AuthorIdentity>().AnyAsync(cancellationToken)
            || await context.Set<AudiobookAuthorState>().AnyAsync(cancellationToken)
            || await context.Set<AudiobookAuthor>().AnyAsync(cancellationToken)
            || await context.Set<AuthorExternalIdentifier>().AnyAsync(cancellationToken))
            throw new InvalidOperationException("Author backfill requires empty target tables; do not overwrite existing identities.");
        if (await context.Audiobooks.AnyAsync(book => book.Id <= 0, cancellationToken))
            throw new InvalidDataException("Legacy library contains an invalid audiobook ID.");

        await transaction.CreateSavepointAsync(Savepoint, cancellationToken);
        try
        {
            var lastId = 0;
            long expectedCredits = 0;
            while (true)
            {
                var batch = await ReadBatchAsync(context, transaction, lastId, cancellationToken);
                if (batch.Count == 0)
                    break;

                var credits = new List<(int BookId, int Position, string Name, AuthorIdentity Identity)>();
                foreach (var row in batch)
                {
                    cancellationToken.ThrowIfCancellationRequested();
                    context.Set<AudiobookAuthorState>().Add(new AudiobookAuthorState
                    {
                        AudiobookId = row.Id
                    });

                    for (var position = 0; position < row.Names.Length; position++)
                    {
                        var name = row.Names[position];
                        // Preserve the credited spelling and position exactly. A
                        // malformed credit requires repair, not silent deletion.
                        if (string.IsNullOrWhiteSpace(name) || name.Contains('\0'))
                            throw new InvalidDataException($"Audiobook {row.Id} contains an invalid author credit at position {position}.");
                        var displayName = name.Trim();
                        var identity = new AuthorIdentity
                        {
                            DisplayName = displayName,
                            NormalizedSearchName = displayName.Normalize(NormalizationForm.FormC).ToUpperInvariant(),
                            Status = AuthorIdentityStatus.Unresolved
                        };
                        context.Set<AuthorIdentity>().Add(identity);
                        credits.Add((row.Id, position, name, identity));
                    }
                }

                await context.SaveChangesAsync(cancellationToken);
                foreach (var credit in credits)
                {
                    context.Set<AudiobookAuthor>().Add(new AudiobookAuthor
                    {
                        Id = Guid.NewGuid(),
                        AudiobookId = credit.BookId,
                        AuthorId = credit.Identity.Id,
                        Position = credit.Position,
                        CreditedName = credit.Name,
                        Ownership = AuthorCreditOwnership.Imported
                    });
                }
                await context.SaveChangesAsync(cancellationToken);
                var endId = batch[^1].Id;
                var persisted = await context.Set<AudiobookAuthor>()
                    .AsNoTracking()
                    .Where(credit => credit.AudiobookId > lastId && credit.AudiobookId <= endId)
                    .OrderBy(credit => credit.AudiobookId)
                    .ThenBy(credit => credit.Position)
                    .ToArrayAsync(cancellationToken);
                if (persisted.Length != credits.Count
                    || persisted.Where((credit, index) =>
                        credit.AudiobookId != credits[index].BookId
                        || credit.Position != credits[index].Position
                        || credit.AuthorId != credits[index].Identity.Id
                        || !string.Equals(credit.CreditedName, credits[index].Name, StringComparison.Ordinal)).Any())
                    throw new InvalidDataException("Author backfill failed credit integrity validation.");
                expectedCredits += credits.Count;
                context.ChangeTracker.Clear();
                lastId = endId;
            }

            if (await context.Set<AudiobookAuthorState>().LongCountAsync(cancellationToken)
                != await context.Audiobooks.LongCountAsync(cancellationToken))
                throw new InvalidDataException("Author backfill did not preserve every audiobook's credit state.");

            if (await context.Set<AudiobookAuthor>().LongCountAsync(cancellationToken) != expectedCredits
                || await context.Set<AuthorIdentity>().LongCountAsync(cancellationToken) != expectedCredits)
                throw new InvalidDataException("Author backfill did not preserve every credited identity.");

            await transaction.ReleaseSavepointAsync(Savepoint, cancellationToken);
        }
        catch
        {
            try
            {
                await transaction.RollbackToSavepointAsync(Savepoint, CancellationToken.None);
                await transaction.ReleaseSavepointAsync(Savepoint, CancellationToken.None);
            }
            finally
            {
                context.ChangeTracker.Clear();
            }
            throw;
        }
    }

    private static async Task<List<LegacyRow>> ReadBatchAsync(
        ListenArrDbContext context,
        IDbContextTransaction transaction,
        int lastId,
        CancellationToken cancellationToken)
    {
        // Read raw JSON: a forgiving legacy value converter must not silently
        // turn malformed credits into an empty list during migration.
        await using var command = context.Database.GetDbConnection().CreateCommand();
        command.Transaction = transaction.GetDbTransaction();
        command.CommandText = """
            SELECT "Id", "Authors" FROM "Audiobooks"
            WHERE "Id" > @lastId
            ORDER BY "Id"
            LIMIT @batchSize
            """;
        var last = command.CreateParameter();
        last.ParameterName = "@lastId";
        last.Value = lastId;
        command.Parameters.Add(last);
        var limit = command.CreateParameter();
        limit.ParameterName = "@batchSize";
        limit.Value = BatchSize;
        command.Parameters.Add(limit);

        var rows = new List<LegacyRow>(BatchSize);
        await using var reader = await command.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
        {
            var id = reader.GetInt32(0);
            try
            {
                var names = reader.IsDBNull(1)
                    ? Array.Empty<string?>()
                    : JsonSerializer.Deserialize<string?[]>(reader.GetString(1)) ?? Array.Empty<string?>();
                rows.Add(new LegacyRow(id, names));
            }
            catch (JsonException ex)
            {
                throw new InvalidDataException($"Audiobook {id} has malformed legacy author JSON; repair before cutover.", ex);
            }
        }
        return rows;
    }

    private sealed record LegacyRow(int Id, string?[] Names);
}
