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
            // Given
            const string urlWithOldToken = "/api/v1/images/B000TESTID?url=https%3A%2F%2Fexample.com%2Fcover.jpg&v=old";

            // When
            var url = ImageCacheVersioning.AppendVersionToken(urlWithOldToken, "new-token");

            // Then
            Assert.Equal(
                "/api/v1/images/B000TESTID?url=https%3A%2F%2Fexample.com%2Fcover.jpg&v=new-token",
                url);
        }

        [Fact]
        public void AppendVersionToken_LeavesUrlUnchangedWithoutToken()
        {
            // Given
            const string url = "/api/v1/images/B000TESTID";

            // When
            var result = ImageCacheVersioning.AppendVersionToken(url, null);

            // Then
            Assert.Equal(url, result);
        }

        [Fact]
        public void TryGetCacheImageFullPath_RejectsNonCacheAndTraversalPaths()
        {
            // Given
            var root = Path.Join(Path.GetTempPath(), "listenarr-versioning-test");

            // When
            var accepted = ImageCacheVersioning.TryGetCacheImageFullPath(
                "/config/cache/images/library/B000TESTID.jpg?v=abc",
                root,
                out var fullPath);
            var rejectedExternal = ImageCacheVersioning.TryGetCacheImageFullPath(
                "https://example.com/config/cache/images/library/B000TESTID.jpg",
                root,
                out _);
            var rejectedTraversal = ImageCacheVersioning.TryGetCacheImageFullPath(
                "/config/cache/images/library/../authors/B000TESTID.jpg",
                root,
                out _);
            var rejectedOtherRoot = ImageCacheVersioning.TryGetCacheImageFullPath(
                "/images/B000TESTID.jpg",
                root,
                out _);

            // Then
            Assert.True(accepted);
            Assert.Equal(
                Path.Join(root, "config", "cache", "images", "library", "B000TESTID.jpg"),
                fullPath);
            Assert.False(rejectedExternal);
            Assert.False(rejectedTraversal);
            Assert.False(rejectedOtherRoot);
        }

        [Fact]
        public void CacheControlPolicies_OnlyUseLongMaxAgeForVersionedUrls()
        {
            // Given versioned and unversioned URLs

            // When
            var privateVersioned = ImageCacheVersioning.GetApiCacheControl(true);
            var privateUnversioned = ImageCacheVersioning.GetApiCacheControl(false);
            var publicVersioned = ImageCacheVersioning.GetPublicCacheControl(true);
            var publicUnversioned = ImageCacheVersioning.GetPublicCacheControl(false);

            // Then
            Assert.Equal("private, max-age=604800", privateVersioned);
            Assert.Equal("private, no-cache", privateUnversioned);
            Assert.Equal("public, max-age=604800", publicVersioned);
            Assert.Equal("no-cache", publicUnversioned);
        }
    }
}
