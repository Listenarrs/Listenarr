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

/// <summary>
/// The context an <see cref="EfRepositoryTransaction"/> is running on, visible to the repository calls made
/// inside it so they join its transaction instead of opening a context of their own.
/// </summary>
internal static class AmbientDbContext
{
    private static readonly AsyncLocal<Frame?> Current = new();

    /// <summary>
    /// The ambient context when one is active for <paramref name="factory"/>, otherwise a new context the
    /// lease owns. A context from another factory may point at another database, so it is never borrowed.
    /// </summary>
    public static async ValueTask<DbContextLease> LeaseAsync(
        IDbContextFactory<ListenArrDbContext> factory,
        CancellationToken cancellationToken = default)
    {
        var frame = Current.Value;
        return frame != null && ReferenceEquals(frame.Factory, factory)
            ? new DbContextLease(frame.Context, owned: false)
            : new DbContextLease(await factory.CreateDbContextAsync(cancellationToken), owned: true);
    }

    public static bool IsActiveFor(IDbContextFactory<ListenArrDbContext> factory) =>
        Current.Value is { } frame && ReferenceEquals(frame.Factory, factory);

    public static Frame? Enter(IDbContextFactory<ListenArrDbContext> factory, ListenArrDbContext context)
    {
        var previous = Current.Value;
        Current.Value = new Frame(factory, context);
        return previous;
    }

    public static void Exit(Frame? previous) => Current.Value = previous;

    internal sealed record Frame(IDbContextFactory<ListenArrDbContext> Factory, ListenArrDbContext Context);
}

/// <summary>
/// A context for one repository call. An owned context is disposed afterwards. A borrowed one stays open for
/// the transaction but forgets what the call tracked, so an entity read and then changed in memory (for
/// example by DownloadProcessingJob.Requeue) is never written by a later save on the same context: every
/// write inside the transaction stays the explicit one its repository method makes.
/// </summary>
internal readonly struct DbContextLease(ListenArrDbContext context, bool owned) : IAsyncDisposable
{
    public ListenArrDbContext Context { get; } = context;

    public ValueTask DisposeAsync()
    {
        if (owned)
        {
            return Context.DisposeAsync();
        }

        Context.ChangeTracker.Clear();
        return ValueTask.CompletedTask;
    }
}
