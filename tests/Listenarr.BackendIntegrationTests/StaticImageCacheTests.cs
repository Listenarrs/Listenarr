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

using Xunit;

namespace Listenarr.BackendIntegrationTests;

[Trait("Name", "StaticImageCacheTests")]
[Trait("Category", "BackendIntegration")]
public sealed class StaticImageCacheTests : BackendIntegrationTests
{
    [Fact]
    public async Task StaticImageCachePath_ServesImageCachedAfterStartup_WithVersionedCachePolicy()
    {
        var relativePath = Path.Join("config", "cache", "images", "series", "SERIESLATE01.png");
        var fullPath = Path.Join(Host.ContentRootPath, relativePath);
        Directory.CreateDirectory(Path.GetDirectoryName(fullPath)!);
        await File.WriteAllBytesAsync(fullPath, [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);

        using var unversioned = await Host.GetAsync("/config/cache/images/series/SERIESLATE01.png");
        Assert.Equal(HttpStatusCode.OK, unversioned.StatusCode);
        Assert.Equal("image/png", unversioned.Content.Headers.ContentType?.MediaType);
        Assert.Equal("no-cache", unversioned.Headers.CacheControl?.ToString());

        using var versioned = await Host.GetAsync("/config/cache/images/series/SERIESLATE01.png?v=token123");
        Assert.Equal(HttpStatusCode.OK, versioned.StatusCode);
        Assert.Equal("image/png", versioned.Content.Headers.ContentType?.MediaType);
        Assert.Equal("public, max-age=604800", versioned.Headers.CacheControl?.ToString());
    }
}
