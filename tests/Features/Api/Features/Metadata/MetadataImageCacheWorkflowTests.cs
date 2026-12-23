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

namespace Listenarr.Tests.Features.Api.Features.Metadata
{
    [Trait("Area", "Metadata")]
    [Trait("Category", "Metadata")]
    [Trait("Name", "MetadataImageCacheWorkflowTests")]
    public class MetadataImageCacheWorkflowTests : BaseTests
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
        public async Task ResolveCachedAuthorImagePathAsync_AppendsCacheVersionToken()
        {
            // Given
            var repo = new Mock<IAudiobookRepository>();
            var imageCache = new Mock<IImageCacheService>();
            imageCache.Setup(s => s.GetCachedImagePathAsync("AUTHOR123"))
                .ReturnsAsync("config/cache/images/authors/AUTHOR123.jpg");
            imageCache.Setup(s => s.GetCachedImageVersion("config/cache/images/authors/AUTHOR123.jpg"))
                .Returns("abc-4");
            var workflow = new MetadataImageCacheWorkflow(repo.Object, imageCache.Object, Mock.Of<ILogger>());

            // When
            var cachedPath = await workflow.ResolveCachedAuthorImagePathAsync("AUTHOR123");

            // Then
            Assert.Equal("/config/cache/images/authors/AUTHOR123.jpg?v=abc-4", cachedPath);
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

        [Fact]
        public async Task TryCacheAuthorImageAsync_CachesImage_WhenNoMissingMarkerExists()
        {
            // Given
            var repo = new Mock<IAudiobookRepository>();
            var imageCache = new Mock<IImageCacheService>();
            imageCache.Setup(s => s.MoveToAuthorLibraryStorageAsync("AUTHOR123", "https://example.com/andy-weir.jpg", false))
                .ReturnsAsync("config/cache/images/authors/AUTHOR123.jpg");
            var workflow = new MetadataImageCacheWorkflow(repo.Object, imageCache.Object, Mock.Of<ILogger>());

            // When
            var cachedPath = await workflow.TryCacheAuthorImageAsync("AUTHOR123", "https://example.com/andy-weir.jpg");

            // Then
            Assert.Equal("/config/cache/images/authors/AUTHOR123.jpg", cachedPath);
            imageCache.Verify(
                s => s.MoveToAuthorLibraryStorageAsync("AUTHOR123", "https://example.com/andy-weir.jpg", false),
                Times.Once);
        }

        [Fact]
        public async Task TryCacheSeriesImageAsync_CachesImage_WhenNoMissingMarkerExists()
        {
            // Given
            var repo = new Mock<IAudiobookRepository>();
            var imageCache = new Mock<IImageCacheService>();
            imageCache.Setup(s => s.MoveToSeriesLibraryStorageAsync("SERIES123", "https://example.com/mistborn.jpg", false))
                .ReturnsAsync("config/cache/images/series/SERIES123.jpg");
            var workflow = new MetadataImageCacheWorkflow(repo.Object, imageCache.Object, Mock.Of<ILogger>());

            // When
            var cachedPath = await workflow.TryCacheSeriesImageAsync("SERIES123", "https://example.com/mistborn.jpg");

            // Then
            Assert.Equal("/config/cache/images/series/SERIES123.jpg", cachedPath);
            imageCache.Verify(
                s => s.MoveToSeriesLibraryStorageAsync("SERIES123", "https://example.com/mistborn.jpg", false),
                Times.Once);
        }

        [Fact]
        public async Task TryCacheSeriesImageAsync_ReturnsNull_WhenMoveReturnsNull()
        {
            // Given
            var repo = new Mock<IAudiobookRepository>();
            var imageCache = new Mock<IImageCacheService>();
            imageCache.Setup(s => s.MoveToSeriesLibraryStorageAsync("SERIES123", "https://example.com/mistborn.jpg", true))
                .ReturnsAsync((string?)null);
            var workflow = new MetadataImageCacheWorkflow(repo.Object, imageCache.Object, Mock.Of<ILogger>());

            // When
            var cachedPath = await workflow.TryCacheSeriesImageAsync("SERIES123", "https://example.com/mistborn.jpg", forceRefresh: true);

            // Then
            Assert.Null(cachedPath);
            imageCache.Verify(
                s => s.MoveToSeriesLibraryStorageAsync("SERIES123", "https://example.com/mistborn.jpg", true),
                Times.Once);
        }

        [Fact]
        public async Task ResolveCachedAuthorImagePathAsync_ChangesVersionAfterRewriteAndClearsAfterDelete()
        {
            // Given
            using var layout = new ImageCacheTestLayout();
            var authorImage = Path.Join(layout.AuthorCachePath, "AUTHOR123.jpg");
            Directory.CreateDirectory(Path.GetDirectoryName(authorImage)!);
            await File.WriteAllBytesAsync(authorImage, new byte[] { 1, 2, 3, 4 });
            var workflow = new MetadataImageCacheWorkflow(
                Mock.Of<IAudiobookRepository>(),
                layout.Service,
                Mock.Of<ILogger>());

            // When
            var first = await workflow.ResolveCachedAuthorImagePathAsync("AUTHOR123");

            await File.WriteAllBytesAsync(authorImage, new byte[] { 1, 2, 3, 4, 5, 6 });
            File.SetLastWriteTimeUtc(authorImage, DateTime.UtcNow.AddMinutes(5));
            var second = await workflow.ResolveCachedAuthorImagePathAsync("AUTHOR123");

            File.Delete(authorImage);
            var afterDelete = await workflow.ResolveCachedAuthorImagePathAsync("AUTHOR123");

            // Then
            Assert.StartsWith("/config/cache/images/authors/AUTHOR123.jpg?v=", first);
            Assert.StartsWith("/config/cache/images/authors/AUTHOR123.jpg?v=", second);
            Assert.NotEqual(first, second);
            Assert.Null(afterDelete);
        }

        [Fact]
        public async Task TryCacheAuthorImageAsync_ReturnsExistingCachedImage_WhenFreshMissingMarkerExists()
        {
            // Given
            using var layout = new ImageCacheTestLayout();
            await layout.Service.MarkMissingAsync("AUTHOR123");
            var authorImage = Path.Join(layout.AuthorCachePath, "AUTHOR123.jpg");
            Directory.CreateDirectory(Path.GetDirectoryName(authorImage)!);
            await File.WriteAllBytesAsync(authorImage, new byte[] { 1, 2, 3, 4 });
            var repo = new Mock<IAudiobookRepository>();
            var workflow = new MetadataImageCacheWorkflow(repo.Object, layout.Service, Mock.Of<ILogger>());

            // When
            var cachedPath = await workflow.TryCacheAuthorImageAsync("AUTHOR123", "https://93.184.216.34/author.jpg");

            // Then
            Assert.StartsWith("/config/cache/images/authors/AUTHOR123.jpg?v=", cachedPath);
            Assert.Equal(0, layout.HttpRequestCount);
        }
    }
}
