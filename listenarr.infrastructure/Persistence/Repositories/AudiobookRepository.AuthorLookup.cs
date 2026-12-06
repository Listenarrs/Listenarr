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

namespace Listenarr.Infrastructure.Persistence.Repositories;

public partial class AudiobookRepository
{
    public async Task<string?> GetAuthorAsinByNameAsync(string name)
    {
        if (string.IsNullOrWhiteSpace(name)) return null;

        var target = NormalizeAuthorName(name);

        if (string.IsNullOrWhiteSpace(target)) return null;

        // A book's AuthorAsins is a compacted list without names. Even equal-length
        // lists can be stale after an author edit or rescan, so only trust an
        // explicit name-to-ASIN association from the author cache.
        var candidates = await _db.AuthorCacheEntries
            .AsNoTracking()
            .Where(entry => entry.AuthorNameNormalized == target)
            .Select(entry => entry.AuthorAsin)
            .ToListAsync();

        var asins = candidates
            .Where(asin => !string.IsNullOrWhiteSpace(asin))
            .Select(asin => asin!.Trim())
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .Take(2)
            .ToList();

        // This interface has no region argument. Leave conflicting regional
        // identities to the caller's region-aware name lookup.
        return asins.Count == 1 ? asins[0] : null;
    }
}
