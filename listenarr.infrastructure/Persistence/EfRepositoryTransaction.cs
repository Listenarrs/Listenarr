/*
 * Listenarr - Audiobook Management System
 * Copyright (C) 2024-2026 Listenarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published
 * by the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */
using Microsoft.EntityFrameworkCore;

namespace Listenarr.Infrastructure.Persistence;

public sealed class EfRepositoryTransaction(IDbContextFactory<ListenArrDbContext> dbFactory) : IRepositoryTransaction
{
    public async Task<T> RunAsync<T>(Func<Task<T>> work, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(work);
        if (AmbientDbContext.IsActiveFor(dbFactory))
        {
            // Already inside one: join it, so the outer caller alone decides whether it commits.
            return await work();
        }

        await using var context = await dbFactory.CreateDbContextAsync(cancellationToken);
        await using var transaction = context.Database.IsRelational()
            ? await context.Database.BeginTransactionAsync(cancellationToken)
            : null;
        var previous = AmbientDbContext.Enter(dbFactory, context);
        try
        {
            var result = await work();
            if (transaction != null)
            {
                await transaction.CommitAsync(cancellationToken);
            }

            return result;
        }
        finally
        {
            // Disposing the transaction without a commit rolls it back.
            AmbientDbContext.Exit(previous);
        }
    }
}
