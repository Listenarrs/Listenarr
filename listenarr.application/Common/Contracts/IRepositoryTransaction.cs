/*
 * Listenarr - Audiobook Management System
 * Copyright (C) 2024-2026 Listenarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published
 * by the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

namespace Listenarr.Application.Common.Contracts;

/// <summary>
/// Runs several repository calls as one unit: they share one database context and one transaction,
/// which commits when the work returns and rolls back when it throws.
/// </summary>
/// <remarks>
/// Only repository methods that take part in the ambient context join the transaction (they say so in
/// their own documentation); any other call inside the work opens a connection of its own and, on
/// SQLite, waits for this transaction's write lock if it writes.
/// </remarks>
public interface IRepositoryTransaction
{
    Task<T> RunAsync<T>(Func<Task<T>> work, CancellationToken cancellationToken = default);
}
