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
using System.Text.Json;
using Listenarr.Tests.Builders;
using Listenarr.Tests.Common;
using Microsoft.AspNetCore.Mvc;

namespace Listenarr.Tests.Features.Api.Features.Library
{
    [Trait("Area", "Library")]
    [Trait("Category", "Library")]
    [Trait("Name", "LibraryQueryWorkflowImageVersionTests")]
    public class LibraryQueryWorkflowImageVersionTests : BaseTests
    {
        [Fact]
        public async Task GetByIdAsync_AppendsCacheVersionToCachedImageUrl()
        {
            // Given
            const string cachePath = "/config/cache/images/library/BOOK1.jpg";
            var audiobook = new AudiobookBuilder()
                .WithId(1)
                .WithTitle("Cached cover")
                .WithImageUrl(cachePath)
                .Build();
            var repository = new Mock<IAudiobookRepository>();
            repository.Setup(r => r.GetByIdAsync(1))
                .ReturnsAsync(audiobook);
            var imageCache = new Mock<IImageCacheService>();
            imageCache.Setup(s => s.GetCachedImageVersion(cachePath)).Returns("token1");
            var workflow = new LibraryQueryWorkflow(
                repository.Object,
                Mock.Of<IAudiobookFileRepository>(),
                imageCache.Object);

            // When
            var result = await workflow.GetByIdAsync(1);

            // Then
            var ok = Assert.IsType<OkObjectResult>(result.Result);
            var json = JsonSerializer.Serialize(ok.Value, new JsonSerializerOptions(JsonSerializerDefaults.Web));
            using var document = JsonDocument.Parse(json);
            Assert.Equal($"{cachePath}?v=token1", document.RootElement.GetProperty("imageUrl").GetString());
        }
    }
}
