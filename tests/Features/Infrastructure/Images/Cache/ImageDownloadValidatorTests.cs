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

namespace Listenarr.Tests.Features.Infrastructure.Images.Cache
{
    [Trait("Name", "ImageDownloadValidatorTests")]
    [Trait("Category", "Images")]
    public class ImageDownloadValidatorTests : BaseTests
    {
        [Theory]
        [InlineData("http://127.0.0.1:1/cover.jpg")]
        [InlineData("http://[::1]:1/cover.jpg")]
        [InlineData("http://[64:ff9b:1::1]:1/cover.jpg")]
        [InlineData("http://localhost:1/cover.jpg")]
        public async Task ConnectToValidatedAddressAsync_BlocksPrivateOrLoopbackTargetsBeforeConnecting(string url)
        {
            // Given
            using var handler = new SocketsHttpHandler
            {
                AllowAutoRedirect = false,
                UseProxy = false,
                ConnectCallback = ImageDownloadValidator.ConnectToValidatedAddressAsync
            };
            using var client = new HttpClient(handler)
            {
                Timeout = TimeSpan.FromSeconds(10)
            };

            // When
            var exception = await Assert.ThrowsAsync<HttpRequestException>(() => client.GetAsync(url));

            // Then
            Assert.Contains("Blocked image connection", exception.ToString(), StringComparison.Ordinal);
        }
    }
}
