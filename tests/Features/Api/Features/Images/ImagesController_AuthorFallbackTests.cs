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

namespace Listenarr.Tests.Features.Api.Features.Images
{
    public class ImagesController_AuthorFallbackTests
    {
        [Fact]
        public async Task GetImage_UsesAuthorLookup_WhenIdentifierIsAuthorName()
        {
            // Arrange
            var identifier = "J. R. R. Tolkien";
            var relativePath = $"config/cache/images/temp/{identifier.Replace(' ', '_')}.jpg";
            var imageUrl = "https://audible.covers/author.jpg";

            var mockImageCache = new Mock<IImageCacheService>();
            mockImageCache.SetupSequence(m => m.GetCachedImagePathAsync(identifier)).ReturnsAsync((string?)null).ReturnsAsync(relativePath);
            mockImageCache.Setup(m => m.DownloadAndCacheImageAsync(imageUrl, identifier, It.IsAny<bool>())).ReturnsAsync(relativePath);

            using var httpClientForAudible = new System.Net.Http.HttpClient();
            var audibleMock = new Mock<AudibleService>(httpClientForAudible, Mock.Of<ILogger<AudibleService>>());
            audibleMock.Setup(a => a.LookupAuthorAsync(identifier, It.IsAny<string>())).ReturnsAsync(new AuthorLookupItem { Asin = "A1", Name = "J. R. R. Tolkien", Image = imageUrl });

            var audnexusMock = new Mock<IAudnexusService>();

            var tempRoot = Path.Join(Path.GetTempPath(), "listenarr_test_contentroot_author");
            Directory.CreateDirectory(Path.Join(tempRoot, "config", "cache", "images", "temp"));
            var fullPath = Path.Join(tempRoot, relativePath);
            File.WriteAllText(fullPath, "fake author image");

            var mockPathService = new Mock<IApplicationPathService>();
            mockPathService.SetupGet(p => p.ContentRootPath).Returns(tempRoot);

            var controller = new ImagesController(mockImageCache.Object, Mock.Of<IAudiobookMetadataService>(), audibleMock.Object, audnexusMock.Object, Mock.Of<IAudiobookRepository>(), Mock.Of<ILogger<ImagesController>>(), mockPathService.Object, new LocalFileSystem());
            controller.ControllerContext = new Microsoft.AspNetCore.Mvc.ControllerContext { HttpContext = new Microsoft.AspNetCore.Http.DefaultHttpContext() };

            // Act
            var result = await controller.GetImage(identifier);

            // Assert
            mockImageCache.Verify(m => m.DownloadAndCacheImageAsync(imageUrl, identifier, It.IsAny<bool>()), Times.Once);

            if (result is PhysicalFileResult fileResult)
            {
                Assert.Equal(fullPath, fileResult.FileName);
            }
            else
            {
                Assert.IsType<NotFoundObjectResult>(result);
            }

            // Cleanup
            try
            {
                File.Delete(fullPath);
            }
            catch (Exception ex) when (ex is not OutOfMemoryException && ex is not StackOverflowException)
            {
                // Best-effort test cleanup; ignore cleanup failures.
            }

            try
            {
                Directory.Delete(Path.Join(tempRoot, "config", "cache", "images", "temp"), true);
            }
            catch (Exception ex) when (ex is not OutOfMemoryException && ex is not StackOverflowException)
            {
                // Best-effort test cleanup; ignore cleanup failures.
            }
        }

        [Fact]
        public async Task GetImage_FallsBackToAuthorNameLookup_WhenStoredAuthorAsinIsUnavailable()
        {
            // Arrange: John Smith is the second of three authors, but the book only has the
            // first and third authors' ASINs. The list is misaligned, so the repository must
            // not hand John the third author's ASIN (whose portrait is cached and would be
            // served instead of his own).
            var identifier = "John Smith";
            var relativePath = $"config/cache/images/temp/{identifier.Replace(' ', '_')}.jpg";
            var imageUrl = "https://audible.covers/john_smith.jpg";
            var otherAuthorCachedPath = "config/cache/images/temp/Kim_Lee.jpg";

            var mockImageCache = new Mock<IImageCacheService>();
            mockImageCache.SetupSequence(m => m.GetCachedImagePathAsync(identifier)).ReturnsAsync((string?)null).ReturnsAsync(relativePath);
            mockImageCache.Setup(m => m.GetCachedImagePathAsync("B00KIMLEE1")).ReturnsAsync(otherAuthorCachedPath);
            mockImageCache.Setup(m => m.DownloadAndCacheImageAsync(imageUrl, identifier, It.IsAny<bool>())).ReturnsAsync(relativePath);

            using var httpClientForAudible = new System.Net.Http.HttpClient();
            var audibleMock = new Mock<AudibleService>(httpClientForAudible, Mock.Of<ILogger<AudibleService>>());
            audibleMock.Setup(a => a.LookupAuthorAsync(identifier, It.IsAny<string>()))
                .ReturnsAsync(new AuthorLookupItem { Asin = "B00JOHNSMITH", Name = identifier, Image = imageUrl });

            var options = new DbContextOptionsBuilder<ListenArrDbContext>()
                .UseInMemoryDatabase(Guid.NewGuid().ToString())
                .Options;
            await using var db = new ListenArrDbContext(options);
            db.Audiobooks.Add(new Audiobook
            {
                Title = "A Book With Three Authors",
                Authors = new List<string> { "Jane Doe", "John Smith", "Kim Lee" },
                AuthorAsins = new List<string> { "B00JANEDOE", "B00KIMLEE1" }
            });
            await db.SaveChangesAsync();
            var repository = new AudiobookRepository(db);

            var audnexusMock = new Mock<IAudnexusService>();

            var tempRoot = Path.Join(Path.GetTempPath(), "listenarr_test_contentroot_author_fallback");
            Directory.CreateDirectory(Path.Join(tempRoot, "config", "cache", "images", "temp"));
            var fullPath = Path.Join(tempRoot, relativePath);
            File.WriteAllText(fullPath, "fake author image");
            // The neighbouring author's portrait really exists, so reusing their ASIN would
            // serve it instead of a placeholder.
            File.WriteAllText(Path.Join(tempRoot, otherAuthorCachedPath), "fake other author image");

            var mockPathService = new Mock<IApplicationPathService>();
            mockPathService.SetupGet(p => p.ContentRootPath).Returns(tempRoot);

            var controller = new ImagesController(mockImageCache.Object, Mock.Of<IAudiobookMetadataService>(), audibleMock.Object, audnexusMock.Object, repository, Mock.Of<ILogger<ImagesController>>(), mockPathService.Object, new LocalFileSystem());
            controller.ControllerContext = new Microsoft.AspNetCore.Mvc.ControllerContext { HttpContext = new Microsoft.AspNetCore.Http.DefaultHttpContext() };

            // Act
            var result = await controller.GetImage(identifier);

            // Assert: the misaligned list yields no stored ASIN, so the endpoint must look the
            // author up by name and serve the portrait downloaded for that name.
            audibleMock.Verify(a => a.LookupAuthorAsync(identifier, It.IsAny<string>()), Times.Once);
            mockImageCache.Verify(m => m.DownloadAndCacheImageAsync(imageUrl, identifier, It.IsAny<bool>()), Times.Once);
            mockImageCache.Verify(m => m.GetCachedImagePathAsync("B00KIMLEE1"), Times.Never);
            var fileResult = Assert.IsType<PhysicalFileResult>(result);
            Assert.Equal(fullPath, fileResult.FileName);

            // Cleanup
            try
            {
                File.Delete(fullPath);
            }
            catch (Exception ex) when (ex is not OutOfMemoryException && ex is not StackOverflowException)
            {
                // Best-effort test cleanup; ignore cleanup failures.
            }

            try
            {
                Directory.Delete(Path.Join(tempRoot, "config", "cache", "images", "temp"), true);
            }
            catch (Exception ex) when (ex is not OutOfMemoryException && ex is not StackOverflowException)
            {
                // Best-effort test cleanup; ignore cleanup failures.
            }
        }
    }
}
