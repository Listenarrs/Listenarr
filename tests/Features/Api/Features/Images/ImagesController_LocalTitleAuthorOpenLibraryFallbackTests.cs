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
using Listenarr.Infrastructure.Metadata.Providers.OpenLibrary;
using Listenarr.Tests.Builders;
using Listenarr.Tests.Common;

namespace Listenarr.Tests.Features.Api.Features.Images
{
    [Trait("Name", "ImagesController_LocalTitleAuthorOpenLibraryFallbackTests")]
    [Trait("Category", "Images")]
    public class ImagesController_LocalTitleAuthorOpenLibraryFallbackTests : BaseTests
    {
        [Fact]
        public async Task GetImage_UsesOpenLibraryTitleAuthorSearch_WhenProvidersAndLocalIdsAreMissing()
        {
            // Given
            var identifier = "B0DQR5KHHF";
            var title = "Alchemised";
            var author = "SenLinYu";
            var isbn = "9780593972700";
            var expectedUrl = $"https://covers.openlibrary.org/b/isbn/{isbn}-L.jpg";
            var relativePath = $"config/cache/images/temp/{identifier}.jpg";

            var mockImageCache = new Mock<IImageCacheService>();
            mockImageCache.SetupSequence(m => m.GetCachedImagePathAsync(identifier))
                .ReturnsAsync((string?)null)
                .ReturnsAsync(relativePath);
            mockImageCache.Setup(m => m.DownloadAndCacheImageAsync(expectedUrl, identifier, It.IsAny<bool>()))
                .ReturnsAsync(relativePath);

            var repoMock = new Mock<IAudiobookRepository>();
            repoMock.Setup(r => r.GetByAsinAsync(identifier))
                .ReturnsAsync(new AudiobookBuilder()
                    .WithAsin(identifier)
                    .WithTitle(title)
                    .WithAuthor(author)
                    .Build());

            var tempRoot = Path.Join(Path.GetTempPath(), $"listenarr_test_contentroot_local_title_author_fallback_{Guid.NewGuid():N}");
            Directory.CreateDirectory(Path.Join(tempRoot, "config", "cache", "images", "temp"));
            var fullPath = Path.Join(tempRoot, relativePath);
            File.WriteAllText(fullPath, "fake image data");

            var mockPathService = new Mock<IApplicationPathService>();
            mockPathService.SetupGet(p => p.ContentRootPath).Returns(tempRoot);

            var openLibraryClient = _provider.GetRequiredService<IHttpClientFactory>().CreateClient("default");
            var openLibraryService = new OpenLibraryService(
                openLibraryClient,
                _provider.GetRequiredService<ILogger<OpenLibraryService>>());
            var controller = new ImagesController(
                mockImageCache.Object,
                _provider.GetRequiredService<IAudiobookMetadataService>(),
                _provider.GetRequiredService<AudibleService>(),
                _provider.GetRequiredService<IAudnexusService>(),
                repoMock.Object,
                openLibraryService,
                Mock.Of<ILogger<ImagesController>>(),
                mockPathService.Object, new LocalFileSystem());
            controller.ControllerContext = new Microsoft.AspNetCore.Mvc.ControllerContext
            {
                HttpContext = new Microsoft.AspNetCore.Http.DefaultHttpContext()
            };

            // When
            var result = await controller.GetImage(identifier);

            // Then
            mockImageCache.Verify(m => m.DownloadAndCacheImageAsync(expectedUrl, identifier, It.IsAny<bool>()), Times.Once);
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
