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
using Listenarr.Api.Startup;
using Listenarr.Tests.Common;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Primitives;

namespace Listenarr.Tests.Features.Api.Startup
{
    [Trait("Name", "ListenarrStaticAssetsStartupCacheTests")]
    [Trait("Category", "Startup")]
    public class ListenarrStaticAssetsStartupCacheTests : BaseTests
    {
        private static readonly IQueryCollection EmptyQuery =
            new QueryCollection(new Dictionary<string, StringValues>());

        private static readonly IQueryCollection VersionedQuery =
            new QueryCollection(new Dictionary<string, StringValues> { ["v"] = "abc123" });

        [Fact]
        public void GetStaticFileCacheControl_ContentHashedAssetsStayImmutable()
        {
            // Given
            const string hashedAsset = "/assets/index-abc123.js";

            // When
            var cacheControl = ListenarrStaticAssetsStartup.GetStaticFileCacheControl(
                new PathString(hashedAsset),
                EmptyQuery);

            // Then
            Assert.Equal(
                "public, max-age=31536000, immutable",
                cacheControl);
        }

        [Fact]
        public void GetStaticFileCacheControl_IndexAndOtherFilesRevalidate()
        {
            // Given
            var index = new PathString("/index.html");
            var favicon = new PathString("/favicon.ico");

            // When
            var indexCacheControl = ListenarrStaticAssetsStartup.GetStaticFileCacheControl(index, EmptyQuery);
            var faviconCacheControl = ListenarrStaticAssetsStartup.GetStaticFileCacheControl(favicon, EmptyQuery);

            // Then
            Assert.Equal("no-cache", indexCacheControl);
            Assert.Equal("no-cache", faviconCacheControl);
        }

        [Fact]
        public void GetStaticFileCacheControl_PlaceholderKeepsShortPublicCache()
        {
            // Given
            var placeholder = new PathString("/placeholder.svg");
            var nested = new PathString("/placeholder.svg/extra");

            // When
            var cacheControl = ListenarrStaticAssetsStartup.GetStaticFileCacheControl(placeholder, EmptyQuery);
            var nestedCacheControl = ListenarrStaticAssetsStartup.GetStaticFileCacheControl(nested, EmptyQuery);

            // Then
            Assert.Equal("public, max-age=300", cacheControl);
            Assert.Equal("no-cache", nestedCacheControl);
        }

        [Fact]
        public void GetCacheImagesCacheControl_RequiresVersionTokenForLongCache()
        {
            // Given
            var versionedQuery = VersionedQuery;
            var emptyQuery = EmptyQuery;

            // When
            var versioned = ListenarrStaticAssetsStartup.GetCacheImagesCacheControl(versionedQuery);
            var unversioned = ListenarrStaticAssetsStartup.GetCacheImagesCacheControl(emptyQuery);

            // Then
            Assert.Equal("public, max-age=604800", versioned);
            Assert.Equal("no-cache", unversioned);
        }

        [Fact]
        public void GetStaticFileCacheControl_CacheImagePathUsesVersionPolicy()
        {
            // Given
            var cacheImagePath = new PathString("/config/cache/images/library/id.jpg");

            // When
            var versioned = ListenarrStaticAssetsStartup.GetStaticFileCacheControl(cacheImagePath, VersionedQuery);
            var unversioned = ListenarrStaticAssetsStartup.GetStaticFileCacheControl(cacheImagePath, EmptyQuery);

            // Then
            Assert.Equal("public, max-age=604800", versioned);
            Assert.Equal("no-cache", unversioned);
        }
    }
}
