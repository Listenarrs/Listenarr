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
using Listenarr.Tests.Common;

namespace Listenarr.Tests.Features.Api.Features.Images
{
    [Trait("Name", "ImagesController_AudnexusAuthorByAsinTests")]
    [Trait("Category", "Images")]
    public class ImagesController_AudnexusAuthorByAsinTests : BaseTests
    {
        [Fact]
        public async Task GetImage_UsesAudnexusGetAuthor_WhenIdentifierIsAsin()
        {
            // Given
            var identifier = "B00AUTHOR1"; // Added fixture answers Audnexus author lookup for this ASIN
            var relativePath = $"config/cache/images/temp/{identifier}.jpg";
            var imageUrl = "https://audnexus.covers/author_by_asin.jpg";

            var mockImageCache = new Mock<IImageCacheService>();
            mockImageCache.SetupSequence(m => m.GetCachedImagePathAsync(identifier)).ReturnsAsync((string?)null).ReturnsAsync(relativePath);
            mockImageCache.Setup(m => m.DownloadAndCacheImageAsync(imageUrl, identifier, It.IsAny<bool>())).ReturnsAsync(relativePath);

            var tempRoot = Path.Join(Path.GetTempPath(), $"listenarr_test_contentroot_audnexus_{Guid.NewGuid():N}");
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
                Mock.Of<IAudiobookRepository>(),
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
