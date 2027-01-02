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

using Microsoft.EntityFrameworkCore;

namespace Listenarr.Infrastructure.Persistence.Repositories;

public sealed class EfIndexerRotationWriter(ListenArrDbContext db, TimeProvider clock) : IIndexerRotationWriter
{
    public async Task<bool> TryRotateAsync(Indexer observed, int settingsVersion, string newUrl, CancellationToken ct)
    {
        var now = clock.GetUtcNow().UtcDateTime;
        // Compare and update in one statement. Tests of the previous URL no
        // longer describe the new endpoint. Leave all other user data alone.
        var changed = await db.Indexers
            .Where(i => i.Id == observed.Id && i.IsEnabled &&
                i.Implementation == observed.Implementation && i.Type == observed.Type &&
                i.Url == observed.Url && i.UpdatedAt == observed.UpdatedAt &&
                i.ApiKey == observed.ApiKey && i.AdditionalSettings == observed.AdditionalSettings &&
                db.ApplicationSettings.Any(s => s.Id == 1 && s.EnableIndexerDomainRotation &&
                    s.Version == settingsVersion))
            .ExecuteUpdateAsync(setters => setters
                .SetProperty(i => i.Url, newUrl)
                .SetProperty(i => i.UpdatedAt, now)
                .SetProperty(i => i.LastTestedAt, (DateTime?)null)
                .SetProperty(i => i.LastTestSuccessful, (bool?)null)
                .SetProperty(i => i.LastTestError, (string?)null), ct);

        return changed == 1;
    }
}
