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
            Assert.Equal(
                "public, max-age=31536000, immutable",
                ListenarrStaticAssetsStartup.GetStaticFileCacheControl(
                    new PathString("/assets/index-abc123.js"),
                    EmptyQuery));
        }

        [Fact]
        public void GetStaticFileCacheControl_IndexAndOtherFilesRevalidate()
        {
            Assert.Equal(
                "no-cache",
                ListenarrStaticAssetsStartup.GetStaticFileCacheControl(
                    new PathString("/index.html"),
                    EmptyQuery));
            Assert.Equal(
                "no-cache",
                ListenarrStaticAssetsStartup.GetStaticFileCacheControl(
                    new PathString("/favicon.ico"),
                    EmptyQuery));
        }

        [Fact]
        public void GetCacheImagesCacheControl_RequiresVersionTokenForLongCache()
        {
            Assert.Equal(
                "public, max-age=604800",
                ListenarrStaticAssetsStartup.GetCacheImagesCacheControl(VersionedQuery));
            Assert.Equal(
                "no-cache",
                ListenarrStaticAssetsStartup.GetCacheImagesCacheControl(EmptyQuery));
        }

        [Fact]
        public void GetStaticFileCacheControl_CacheImagePathUsesVersionPolicy()
        {
            Assert.Equal(
                "public, max-age=604800",
                ListenarrStaticAssetsStartup.GetStaticFileCacheControl(
                    new PathString("/config/cache/images/library/id.jpg"),
                    VersionedQuery));
            Assert.Equal(
                "no-cache",
                ListenarrStaticAssetsStartup.GetStaticFileCacheControl(
                    new PathString("/config/cache/images/library/id.jpg"),
                    EmptyQuery));
        }
    }
}
