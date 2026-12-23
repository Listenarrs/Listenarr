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
using Microsoft.EntityFrameworkCore;
using Listenarr.Infrastructure.Persistence.Repositories;
using Listenarr.Tests.Builders;
using Listenarr.Tests.Common;

namespace Listenarr.Tests.Features.Api.Features.Images
{
    [Trait("Name", "ImagesController_AuthorFallbackTests")]
    [Trait("Category", "Images")]
    public class ImagesController_AuthorFallbackTests : BaseTests
    {
        [Fact]
        public async Task GetImage_UsesAuthorLookup_WhenIdentifierIsAuthorName()
        {
            // Given
            var identifier = "J. R. R. Tolkien";
            var relativePath = $"config/cache/images/temp/{identifier.Replace(' ', '_')}.jpg";
            var imageUrl = "https://audible.covers/author.jpg";

            var mockImageCache = new Mock<IImageCacheService>();
            mockImageCache.SetupSequence(m => m.GetCachedImagePathAsync(identifier)).ReturnsAsync((string?)null).ReturnsAsync(relativePath);
            mockImageCache.Setup(m => m.DownloadAndCacheImageAsync(imageUrl, identifier, It.IsAny<bool>())).ReturnsAsync(relativePath);

            var tempRoot = Path.Join(Path.GetTempPath(), $"listenarr_test_contentroot_author_{Guid.NewGuid():N}");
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

        [Fact]
        public async Task GetImage_FallsBackToAuthorNameLookup_WhenStoredAuthorAsinIsUnavailable()
        {
            // Given: John Smith is the second of three authors, but the book only has the
            // first and third authors' ASINs. The list is misaligned, so the repository must
            // not hand John the third author's ASIN (whose portrait is cached and would be
            // served instead of his own).
            var identifier = "John Smith";
            var relativePath = $"config/cache/images/temp/{identifier.Replace(' ', '_')}.jpg";
            var imageUrl = "https://example.com/john-smith.jpg";
            var otherAuthorCachedPath = "config/cache/images/temp/Kim_Lee.jpg";

            var mockImageCache = new Mock<IImageCacheService>();
            mockImageCache.SetupSequence(m => m.GetCachedImagePathAsync(identifier)).ReturnsAsync((string?)null).ReturnsAsync(relativePath);
            mockImageCache.Setup(m => m.GetCachedImagePathAsync("B00KIMLEE1")).ReturnsAsync(otherAuthorCachedPath);
            mockImageCache.Setup(m => m.DownloadAndCacheImageAsync(imageUrl, identifier, It.IsAny<bool>())).ReturnsAsync(relativePath);

            var options = new DbContextOptionsBuilder<ListenArrDbContext>()
                .UseInMemoryDatabase(Guid.NewGuid().ToString())
                .Options;
            await using var db = new ListenArrDbContext(options);
            db.Audiobooks.Add(new AudiobookBuilder()
                .WithTitle("A Book With Three Authors")
                .WithAuthor("Jane Doe")
                .WithAuthor("John Smith")
                .WithAuthor("Kim Lee")
                .WithAuthorAsin("B00JANEDOE")
                .WithAuthorAsin("B00KIMLEE1")
                .Build());
            await db.SaveChangesAsync();
            var repository = new AudiobookRepository(db);

            var tempRoot = Path.Join(Path.GetTempPath(), $"listenarr_test_contentroot_author_fallback_{Guid.NewGuid():N}");
            Directory.CreateDirectory(Path.Join(tempRoot, "config", "cache", "images", "temp"));
            var fullPath = Path.Join(tempRoot, relativePath);
            File.WriteAllText(fullPath, "fake author image");
            // The neighbouring author's portrait really exists, so reusing their ASIN would
            // serve it instead of a placeholder.
            File.WriteAllText(Path.Join(tempRoot, otherAuthorCachedPath), "fake other author image");

            var mockPathService = new Mock<IApplicationPathService>();
            mockPathService.SetupGet(p => p.ContentRootPath).Returns(tempRoot);

            var controller = new ImagesController(
                mockImageCache.Object,
                _provider.GetRequiredService<IAudiobookMetadataService>(),
                _provider.GetRequiredService<AudibleService>(),
                _provider.GetRequiredService<IAudnexusService>(),
                repository,
                Mock.Of<ILogger<ImagesController>>(),
                mockPathService.Object,
                new LocalFileSystem());
            controller.ControllerContext = new Microsoft.AspNetCore.Mvc.ControllerContext
            {
                HttpContext = new Microsoft.AspNetCore.Http.DefaultHttpContext()
            };

            // When
            var result = await controller.GetImage(identifier);

            // Then: the misaligned list yields no stored ASIN, so the endpoint must look the
            // author up by name and serve the portrait downloaded for that name.
            mockImageCache.Verify(m => m.DownloadAndCacheImageAsync(imageUrl, identifier, It.IsAny<bool>()), Times.Once);
            mockImageCache.Verify(m => m.GetCachedImagePathAsync("B00KIMLEE1"), Times.Never);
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
