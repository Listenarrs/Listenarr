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

        // Materialize first because SQLite cannot translate list-property checks on our JSON-backed columns.
        var candidates = await _db.Audiobooks
            .AsNoTracking()
            .ToListAsync();

        foreach (var b in candidates)
        {
            if (b.AuthorAsins == null || b.AuthorAsins.Count == 0 || b.Authors == null || b.Authors.Count == 0)
            {
                continue;
            }

            // AuthorAsins holds only the lookups that succeeded, so its positions line up
            // with Authors only when every author produced one. A single missing lookup
            // shifts the remaining ASINs onto the wrong authors, so pair by index only
            // when the lists are provably the same length; otherwise report nothing and
            // let the caller resolve the author by name.
            var resolvedAuthors = new List<string>(b.Authors.Count);
            var seenAuthors = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var author in b.Authors)
            {
                var trimmed = author?.Trim();
                if (string.IsNullOrWhiteSpace(trimmed) || !seenAuthors.Add(trimmed))
                {
                    continue;
                }

                resolvedAuthors.Add(trimmed);
            }

            if (resolvedAuthors.Count != b.AuthorAsins.Count ||
                b.AuthorAsins.Any(string.IsNullOrWhiteSpace))
            {
                continue;
            }

            var authorIndex = resolvedAuthors.FindIndex(a => NormalizeAuthorName(a) == target);
            if (authorIndex < 0)
            {
                continue;
            }

            var asin = b.AuthorAsins[authorIndex];
            if (!string.IsNullOrWhiteSpace(asin)) return asin;
        }

        return null;
    }
}
