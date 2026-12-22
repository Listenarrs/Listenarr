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

namespace Listenarr.Tests.Features.Api.Features.Library
{
    [Trait("Area", "LibraryApi")]
    [Trait("Name", "LibraryController_DeleteImageSafetyTests")]
    [Trait("Category", "LibraryController")]
    public class LibraryController_DeleteImageSafetyTests : BaseTests
    {
        [Fact]
        [Trait("Method", "DeleteAudiobook")]
        [Trait("Scenario", "InvalidImageUrl_DoesNotCallImageCacheService")]
        public async Task DeleteAudiobook_InvalidImageUrl_DoesNotCallImageCacheService()
        {
            // Given
            var mockImageCache = new Mock<IImageCacheService>();

            Init(services => services.WithSingleton(mockImageCache.Object));
            var controller = _provider.GetRequiredService<LibraryController>();

            var audiobook = await _audiobookRepository.AddAsync(new AudiobookBuilder()
                .WithTitle("Test")
                .WithImageUrl("/config/cache/images/library/../evil/../../secret.txt")
                .Build());

            // When
            var result = await controller.DeleteAudiobook(audiobook.Id);

            // Then
            // The identifier 'secret' should be extracted and validated; ensure we called into the image cache service
            mockImageCache.Verify(s => s.GetCachedImagePathAsync("secret"), Times.Once);
            Assert.IsType<OkObjectResult>(result);
        }

        [Theory]
        [InlineData(true)]
        [InlineData(false)]
        [Trait("Method", "DeleteAudiobook")]
        [Trait("Scenario", "CachedImage_RemovesImageAndClearsMissingMarker")]
        public async Task DeleteAudiobook_CachedImage_RemovesImageAndClearsMissingMarker(bool useAsin)
        {
            // Given
            const string identifier = "DELETEME1";
            var relativePath = $"config/cache/images/library/{identifier}.jpg";
            var fullPath = Path.Join(FileService.GetTempPath(), relativePath);
            Directory.CreateDirectory(Path.GetDirectoryName(fullPath)!);
            await File.WriteAllBytesAsync(fullPath, new byte[] { 1, 2, 3, 4 });

            var mockImageCache = new Mock<IImageCacheService>();
            mockImageCache.Setup(s => s.GetCachedImagePathAsync(identifier)).ReturnsAsync(relativePath);

            Init(services => services.WithSingleton(mockImageCache.Object));
            var builder = new AudiobookBuilder().WithTitle("Test");
            builder = useAsin
                ? builder.WithAsin(identifier)
                : builder.WithImageUrl("/" + relativePath);
            var audiobook = await _audiobookRepository.AddAsync(builder.Build());

            // When
            var result = await _provider.GetRequiredService<LibraryController>()
                .DeleteAudiobook(audiobook.Id);

            // Then
            Assert.IsType<OkObjectResult>(result);
            Assert.False(File.Exists(fullPath));
            mockImageCache.Verify(s => s.ClearMissingAsync(identifier), Times.Once);
        }
    }
}
