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
using Microsoft.AspNetCore.Mvc;
using Listenarr.Tests.Builders;
using Listenarr.Tests.Common;

namespace Listenarr.Tests.Features.Api.Features.Images
{
    [Trait("Name", "ImagesController_AuthorStoredAsinTests")]
    [Trait("Category", "Images")]
    public class ImagesController_AuthorStoredAsinTests : BaseTests
    {
        [Fact]
        public async Task GetImage_ServesCachedStoredAuthorAsinImage_WhenFreshMissingMarkerExistsForAuthorName()
        {
            // Given
            const string identifier = "Jane Doe";
            const string authorAsin = "B00AUTHOR2";
            const string relativePath = "config/cache/images/authors/B00AUTHOR2.jpg";

            var mockImageCache = new Mock<IImageCacheService>();
            mockImageCache.Setup(m => m.GetCachedImagePathAsync(identifier)).ReturnsAsync((string?)null);
            mockImageCache.Setup(m => m.IsKnownMissingAsync(identifier, "us")).ReturnsAsync(true);
            mockImageCache.Setup(m => m.GetCachedImagePathAsync(authorAsin)).ReturnsAsync(relativePath);
            mockImageCache.Setup(m => m.MoveToAuthorLibraryStorageAsync(authorAsin, null, false)).ReturnsAsync(relativePath);

            var mockRepo = new Mock<IAudiobookRepository>();
            mockRepo.Setup(r => r.GetAuthorAsinByNameAsync(identifier)).ReturnsAsync(authorAsin);

            var tempRoot = Path.Join(Path.GetTempPath(), $"listenarr_test_contentroot_author_marker_{Guid.NewGuid():N}");
            var fullPath = Path.Join(tempRoot, relativePath);
            Directory.CreateDirectory(Path.GetDirectoryName(fullPath)!);
            File.WriteAllText(fullPath, "fake author image");

            var mockPathService = new Mock<IApplicationPathService>();
            mockPathService.SetupGet(p => p.ContentRootPath).Returns(tempRoot);

            var controller = new ImagesController(
                mockImageCache.Object,
                _provider.GetRequiredService<IAudiobookMetadataService>(),
                _provider.GetRequiredService<AudibleService>(),
                _provider.GetRequiredService<IAudnexusService>(),
                mockRepo.Object,
                Mock.Of<ILogger<ImagesController>>(),
                mockPathService.Object,
                new LocalFileSystem());
            controller.ControllerContext = new Microsoft.AspNetCore.Mvc.ControllerContext
            {
                HttpContext = new Microsoft.AspNetCore.Http.DefaultHttpContext()
            };

            // When
            var result = await controller.GetImage(identifier);

            // Then
            var fileResult = Assert.IsType<PhysicalFileResult>(result);
            Assert.Equal(fullPath, fileResult.FileName);
            mockImageCache.Verify(m => m.DownloadAndCacheImageAsync(It.IsAny<string>(), It.IsAny<string>(), It.IsAny<bool>()), Times.Never);

            try
            {
                Directory.Delete(tempRoot, true);
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
            {
                // Best-effort test cleanup; ignore cleanup failures.
            }
        }

        [Fact]
        public async Task GetImage_StoredAuthorAsinCachedImage_IsKept_WhenCandidateDownloadFails()
        {
            // Given
            const string identifier = "Jane Doe";
            const string authorAsin = "B00AUTHOR2";
            const string tempRelative = "config/cache/images/temp/B00AUTHOR2.jpg";
            const string authorRelative = "config/cache/images/authors/B00AUTHOR2.jpg";

            var mockImageCache = new Mock<IImageCacheService>();
            mockImageCache.Setup(m => m.GetCachedImagePathAsync(identifier)).ReturnsAsync((string?)null);
            mockImageCache.Setup(m => m.IsKnownMissingAsync(identifier, "us")).ReturnsAsync(false);
            mockImageCache.Setup(m => m.GetCachedImagePathAsync(authorAsin)).ReturnsAsync(tempRelative);
            mockImageCache.Setup(m => m.MoveToAuthorLibraryStorageAsync(authorAsin, null, false)).ReturnsAsync(authorRelative);

            var mockRepo = new Mock<IAudiobookRepository>();
            mockRepo.Setup(r => r.GetAuthorAsinByNameAsync(identifier)).ReturnsAsync(authorAsin);

            var tempRoot = Path.Join(Path.GetTempPath(), $"listenarr_test_contentroot_author_candidate_{Guid.NewGuid():N}");
            var fullPath = Path.Join(tempRoot, authorRelative);
            Directory.CreateDirectory(Path.GetDirectoryName(fullPath)!);
            File.WriteAllText(fullPath, "fake author image");

            var mockPathService = new Mock<IApplicationPathService>();
            mockPathService.SetupGet(p => p.ContentRootPath).Returns(tempRoot);

            var controller = new ImagesController(
                mockImageCache.Object,
                _provider.GetRequiredService<IAudiobookMetadataService>(),
                _provider.GetRequiredService<AudibleService>(),
                _provider.GetRequiredService<IAudnexusService>(),
                mockRepo.Object,
                Mock.Of<ILogger<ImagesController>>(),
                mockPathService.Object,
                new LocalFileSystem());
            controller.ControllerContext = new Microsoft.AspNetCore.Mvc.ControllerContext
            {
                HttpContext = new Microsoft.AspNetCore.Http.DefaultHttpContext()
            };

            // When
            var result = await controller.GetImage(identifier);

            // Then
            var fileResult = Assert.IsType<PhysicalFileResult>(result);
            Assert.Equal(fullPath, fileResult.FileName);
            mockImageCache.Verify(m => m.DownloadAndCacheImageAsync(It.IsAny<string>(), It.IsAny<string>(), It.IsAny<bool>()), Times.Never);
            mockImageCache.Verify(m => m.MarkMissingAsync(It.IsAny<string>(), It.IsAny<string?>()), Times.Never);

            try
            {
                Directory.Delete(tempRoot, true);
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
            {
                // Best-effort test cleanup; ignore cleanup failures.
            }
        }

        [Fact]
        public async Task GetImage_UsesStoredAuthorAsin_FromRepository_ToCallAudnexus_GetAuthor()
        {
            // Given
            const string identifier = "Jane Doe"; // author name
            const string authorAsin = "B00AUTHOR2";
            var relativePath = $"config/cache/images/temp/{identifier.Replace(' ', '_')}.jpg";
            const string imageUrl = "https://audnexus.covers/author_stored_asin.jpg";

            var mockImageCache = new Mock<IImageCacheService>();
            mockImageCache.SetupSequence(m => m.GetCachedImagePathAsync(identifier)).ReturnsAsync((string?)null).ReturnsAsync(relativePath);
            mockImageCache.Setup(m => m.DownloadAndCacheImageAsync(imageUrl, identifier, It.IsAny<bool>())).ReturnsAsync(relativePath);

            var book = new AudiobookBuilder()
                .WithTitle("Sample")
                .WithAuthor(identifier)
                .WithAuthorAsin(authorAsin)
                .Build();
            var mockRepo = new Mock<IAudiobookRepository>();
            mockRepo.Setup(r => r.GetAllAsync()).ReturnsAsync(new List<Audiobook> { book });
            mockRepo.Setup(r => r.GetAuthorAsinByNameAsync(identifier)).ReturnsAsync(authorAsin);

            var tempRoot = Path.Join(Path.GetTempPath(), $"listenarr_test_contentroot_author_stored_asin_{Guid.NewGuid():N}");
            Directory.CreateDirectory(Path.Join(tempRoot, "config", "cache", "images", "temp"));
            var fullPath = Path.Join(tempRoot, relativePath);
            File.WriteAllText(fullPath, "fake author image");

            var mockPathService = new Mock<IApplicationPathService>();
            mockPathService.SetupGet(p => p.ContentRootPath).Returns(tempRoot);

            var controller = new ImagesController(
                mockImageCache.Object,
                _provider.GetRequiredService<IAudiobookMetadataService>(),
                _provider.GetRequiredService<AudibleService>(),
                _provider.GetRequiredService<IAudnexusService>(),
                mockRepo.Object,
                Mock.Of<ILogger<ImagesController>>(),
                mockPathService.Object,
                new LocalFileSystem());
            controller.ControllerContext = new Microsoft.AspNetCore.Mvc.ControllerContext
            {
                HttpContext = new Microsoft.AspNetCore.Http.DefaultHttpContext()
            };

            // When
            var result = await controller.GetImage(identifier);

            // Then
            mockImageCache.Verify(m => m.DownloadAndCacheImageAsync(imageUrl, identifier, It.IsAny<bool>()), Times.Once);
            var fileResult = Assert.IsType<PhysicalFileResult>(result);
            Assert.Equal(fullPath, fileResult.FileName);

            try
            {
                Directory.Delete(tempRoot, true);
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
            {
                // Best-effort test cleanup; ignore cleanup failures.
            }
        }
    }
}
