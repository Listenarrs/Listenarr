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

using Microsoft.Extensions.Logging;
using SixLabors.ImageSharp;

namespace Listenarr.Infrastructure.Images.Validation
{
    public class ImageSharpCoverImageProbe : ICoverImageProbe
    {
        private readonly HttpClient _httpClient;
        private readonly ILogger<ImageSharpCoverImageProbe> _logger;

        public ImageSharpCoverImageProbe(HttpClient httpClient, ILogger<ImageSharpCoverImageProbe> logger)
        {
            _httpClient = httpClient;
            _logger = logger;
        }

        public async Task<ImageDimensions?> ProbeAsync(string url, CancellationToken cancellationToken = default)
        {
            try
            {
                using var request = new HttpRequestMessage(HttpMethod.Get, url);
                HttpDiagnosticContext.Create(HttpDiagnosticOperation.CoverProbe, null).Apply(request);
                using var resp = await _httpClient.SendAsync(request, cancellationToken);
                _logger.LogDebug("Cover probe response: Status={StatusCode}", (int)resp.StatusCode);
                if (!resp.IsSuccessStatusCode)
                    return null;

                using var ms = new MemoryStream(await resp.Content.ReadAsByteArrayAsync(cancellationToken));
                using var img = Image.Load(ms);
                _logger.LogDebug("Cover probe dimensions: Width={Width} Height={Height}", img.Width, img.Height);
                return img.Height == 0 ? null : new ImageDimensions(img.Width, img.Height);
            }
            catch (Exception ex) when (ex is not OperationCanceledException && ex is not OutOfMemoryException && ex is not StackOverflowException)
            {
                _logger.LogDebug("Failed to measure cover image dimensions ({ExceptionType}) Status={StatusCode}", ex.GetType().Name, (ex as HttpRequestException)?.StatusCode);
                return null;
            }
        }
    }
}
