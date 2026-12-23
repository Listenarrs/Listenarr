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
using Listenarr.Tests.Common;

namespace Listenarr.Tests.Features.Application.Common
{
    [Trait("Name", "ImageCacheVersioningTests")]
    [Trait("Category", "Common")]
    public class ImageCacheVersioningTests : BaseTests
    {
        [Fact]
        public void AppendVersionToken_ReplacesExistingVersionAndKeepsOtherParameters()
        {
            var url = ImageCacheVersioning.AppendVersionToken(
                "/api/v1/images/B000TESTID?url=https%3A%2F%2Fexample.com%2Fcover.jpg&v=old",
                "new-token");

            Assert.Equal(
                "/api/v1/images/B000TESTID?url=https%3A%2F%2Fexample.com%2Fcover.jpg&v=new-token",
                url);
        }

        [Fact]
        public void AppendVersionToken_LeavesUrlUnchangedWithoutToken()
        {
            Assert.Equal("/api/v1/images/B000TESTID", ImageCacheVersioning.AppendVersionToken(
                "/api/v1/images/B000TESTID",
                null));
        }

        [Fact]
        public void TryGetCacheImageFullPath_RejectsNonCacheAndTraversalPaths()
        {
            var root = Path.Join(Path.GetTempPath(), "listenarr-versioning-test");

            Assert.True(ImageCacheVersioning.TryGetCacheImageFullPath(
                "/config/cache/images/library/B000TESTID.jpg?v=abc",
                root,
                out var fullPath));
            Assert.Equal(
                Path.Join(root, "config", "cache", "images", "library", "B000TESTID.jpg"),
                fullPath);

            Assert.False(ImageCacheVersioning.TryGetCacheImageFullPath(
                "https://example.com/config/cache/images/library/B000TESTID.jpg",
                root,
                out _));
            Assert.False(ImageCacheVersioning.TryGetCacheImageFullPath(
                "/config/cache/images/library/../authors/B000TESTID.jpg",
                root,
                out _));
            Assert.False(ImageCacheVersioning.TryGetCacheImageFullPath(
                "/images/B000TESTID.jpg",
                root,
                out _));
        }

        [Fact]
        public void CacheControlPolicies_OnlyUseLongMaxAgeForVersionedUrls()
        {
            Assert.Equal("private, max-age=604800", ImageCacheVersioning.GetApiCacheControl(true));
            Assert.Equal("private, no-cache", ImageCacheVersioning.GetApiCacheControl(false));
            Assert.Equal("public, max-age=604800", ImageCacheVersioning.GetPublicCacheControl(true));
            Assert.Equal("no-cache", ImageCacheVersioning.GetPublicCacheControl(false));
        }
    }
}
