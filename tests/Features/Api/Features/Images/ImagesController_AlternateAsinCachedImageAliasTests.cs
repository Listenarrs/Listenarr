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
    [Trait("Name", "ImagesController_AlternateAsinCachedImageAliasTests")]
    [Trait("Category", "Images")]
    public class ImagesController_AlternateAsinCachedImageAliasTests : BaseTests
    {
        [Fact]
        public async Task GetImage_ServesCachedImageFromAlternateStoredAsin_WhenFreshMissingMarkerExistsForRequestedAsin()
        {
            // Given
            var requestedAsin = "B0NEWASI12";
            var oldAsin = "B0OLDASI34";
            var relativePath = $"config/cache/images/library/{oldAsin}.jpg";

            var mockImageCache = new Mock<IImageCacheService>();
            mockImageCache.Setup(m => m.GetCachedImagePathAsync(requestedAsin))
                .ReturnsAsync((string?)null);
            mockImageCache.Setup(m => m.IsKnownMissingAsync(requestedAsin, "us"))
                .ReturnsAsync(true);
            mockImageCache.Setup(m => m.GetCachedImagePathAsync(oldAsin))
                .ReturnsAsync(relativePath);

            var metadataService = _provider.GetRequiredService<IAudiobookMetadataService>();
            var audibleService = _provider.GetRequiredService<AudibleService>();
            var audnexusService = _provider.GetRequiredService<IAudnexusService>();

            var repoMock = new Mock<IAudiobookRepository>();
            repoMock.Setup(r => r.GetByAsinAsync(requestedAsin))
                .ReturnsAsync(new AudiobookBuilder()
                    .WithAsin(requestedAsin)
                    .WithExternalIdentifier(AudiobookExternalIdentifierType.Asin, requestedAsin, isPrimary: true)
                    .WithExternalIdentifier(AudiobookExternalIdentifierType.Asin, oldAsin, isPrimary: false)
                    .Build());

            var tempRoot = Path.Join(Path.GetTempPath(), $"listenarr_test_contentroot_alt_asin_marker_{Guid.NewGuid():N}");
            var fullPath = Path.Join(tempRoot, relativePath);
            Directory.CreateDirectory(Path.GetDirectoryName(fullPath)!);
            File.WriteAllText(fullPath, "fake image data");

            var mockPathService = new Mock<IApplicationPathService>();
            mockPathService.SetupGet(p => p.ContentRootPath).Returns(tempRoot);

            var controller = new ImagesController(
                mockImageCache.Object,
                metadataService,
                audibleService,
                audnexusService,
                repoMock.Object,
                Mock.Of<ILogger<ImagesController>>(),
                mockPathService.Object, new LocalFileSystem());
            controller.ControllerContext = new Microsoft.AspNetCore.Mvc.ControllerContext
            {
                HttpContext = new Microsoft.AspNetCore.Http.DefaultHttpContext()
            };

            // When
            var result = await controller.GetImage(requestedAsin);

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
        public async Task GetImage_UsesCachedImageFromAlternateStoredAsin_WhenRequestedPrimaryAsinCacheMisses()
        {
            // Given
            var requestedAsin = "B0NEWASI12";
            var oldAsin = "B0OLDASI34";
            var relativePath = $"config/cache/images/library/{oldAsin}.jpg";

            var mockImageCache = new Mock<IImageCacheService>();
            mockImageCache.Setup(m => m.GetCachedImagePathAsync(requestedAsin))
                .ReturnsAsync((string?)null);
            mockImageCache.Setup(m => m.GetCachedImagePathAsync(oldAsin))
                .ReturnsAsync(relativePath);

            var metadataService = _provider.GetRequiredService<IAudiobookMetadataService>();
            var audibleService = _provider.GetRequiredService<AudibleService>();
            var audnexusService = _provider.GetRequiredService<IAudnexusService>();

            var repoMock = new Mock<IAudiobookRepository>();
            repoMock.Setup(r => r.GetByAsinAsync(requestedAsin))
                .ReturnsAsync(new AudiobookBuilder()
                    .WithAsin(requestedAsin)
                    .WithExternalIdentifier(AudiobookExternalIdentifierType.Asin, requestedAsin, isPrimary: true)
                    .WithExternalIdentifier(AudiobookExternalIdentifierType.Asin, oldAsin, isPrimary: false)
                    .Build());

            var tempRoot = Path.Join(Path.GetTempPath(), $"listenarr_test_contentroot_alt_asin_alias_{Guid.NewGuid():N}");
            var fullPath = Path.Join(tempRoot, relativePath);
            Directory.CreateDirectory(Path.GetDirectoryName(fullPath)!);
            File.WriteAllText(fullPath, "fake image data");

            var mockPathService = new Mock<IApplicationPathService>();
            mockPathService.SetupGet(p => p.ContentRootPath).Returns(tempRoot);

            var controller = new ImagesController(
                mockImageCache.Object,
                metadataService,
                audibleService,
                audnexusService,
                repoMock.Object,
                Mock.Of<ILogger<ImagesController>>(),
                mockPathService.Object, new LocalFileSystem());
            controller.ControllerContext = new Microsoft.AspNetCore.Mvc.ControllerContext
            {
                HttpContext = new Microsoft.AspNetCore.Http.DefaultHttpContext()
            };

            // When
            var result = await controller.GetImage(requestedAsin);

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
    }
}
