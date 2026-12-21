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
namespace Listenarr.Tests.Features.Api.Features.Metadata
{
    [Trait("Area", "Metadata")]
    [Trait("Name", "MetadataImageCacheWorkflowTests")]
    public class MetadataImageCacheWorkflowTests
    {
        [Fact]
        public async Task ResolveCachedAuthorImagePathAsync_PromotesTempImageToAuthorStorage()
        {
            // Given
            var repo = new Mock<IAudiobookRepository>();
            var imageCache = new Mock<IImageCacheService>();
            imageCache.Setup(s => s.GetCachedImagePathAsync("AUTHOR123"))
                .ReturnsAsync("config/cache/images/temp/AUTHOR123.jpg");
            imageCache.Setup(s => s.MoveToAuthorLibraryStorageAsync("AUTHOR123", null, false))
                .ReturnsAsync("config/cache/images/authors/AUTHOR123.jpg");
            var workflow = new MetadataImageCacheWorkflow(repo.Object, imageCache.Object, Mock.Of<ILogger>());

            // When
            var cachedPath = await workflow.ResolveCachedAuthorImagePathAsync("AUTHOR123");

            // Then
            Assert.Equal("/config/cache/images/authors/AUTHOR123.jpg", cachedPath);
            imageCache.Verify(s => s.MoveToAuthorLibraryStorageAsync("AUTHOR123", null, false), Times.Once);
        }

        [Fact]
        public async Task ResolveCachedSeriesImagePathAsync_PromotesTempImageToSeriesStorage()
        {
            // Given
            var repo = new Mock<IAudiobookRepository>();
            var imageCache = new Mock<IImageCacheService>();
            imageCache.Setup(s => s.GetCachedImagePathAsync("SERIES123"))
                .ReturnsAsync("config/cache/images/temp/SERIES123.jpg");
            imageCache.Setup(s => s.MoveToSeriesLibraryStorageAsync("SERIES123", null, false))
                .ReturnsAsync("config/cache/images/series/SERIES123.jpg");
            var workflow = new MetadataImageCacheWorkflow(repo.Object, imageCache.Object, Mock.Of<ILogger>());

            // When
            var cachedPath = await workflow.ResolveCachedSeriesImagePathAsync("SERIES123");

            // Then
            Assert.Equal("/config/cache/images/series/SERIES123.jpg", cachedPath);
            imageCache.Verify(s => s.MoveToSeriesLibraryStorageAsync("SERIES123", null, false), Times.Once);
        }

        [Fact]
        public async Task ResolveCachedAuthorImagePathAsync_KeepsPermanentPathWithoutMoving()
        {
            // Given
            var repo = new Mock<IAudiobookRepository>();
            var imageCache = new Mock<IImageCacheService>();
            imageCache.Setup(s => s.GetCachedImagePathAsync("AUTHOR123"))
                .ReturnsAsync("config/cache/images/authors/AUTHOR123.jpg");
            var workflow = new MetadataImageCacheWorkflow(repo.Object, imageCache.Object, Mock.Of<ILogger>());

            // When
            var cachedPath = await workflow.ResolveCachedAuthorImagePathAsync("AUTHOR123");

            // Then
            Assert.Equal("/config/cache/images/authors/AUTHOR123.jpg", cachedPath);
            imageCache.Verify(s => s.MoveToAuthorLibraryStorageAsync(It.IsAny<string>(), It.IsAny<string?>(), It.IsAny<bool>()), Times.Never);
        }

        [Fact]
        public async Task ResolveCachedSeriesImagePathAsync_ReturnsTempPathWhenPromotionFails()
        {
            // Given
            var repo = new Mock<IAudiobookRepository>();
            var imageCache = new Mock<IImageCacheService>();
            imageCache.Setup(s => s.GetCachedImagePathAsync("SERIES123"))
                .ReturnsAsync("config/cache/images/temp/SERIES123.jpg");
            imageCache.Setup(s => s.MoveToSeriesLibraryStorageAsync("SERIES123", null, false))
                .ReturnsAsync((string?)null);
            var workflow = new MetadataImageCacheWorkflow(repo.Object, imageCache.Object, Mock.Of<ILogger>());

            // When
            var cachedPath = await workflow.ResolveCachedSeriesImagePathAsync("SERIES123");

            // Then
            Assert.Equal("/config/cache/images/temp/SERIES123.jpg", cachedPath);
        }
    }
}
