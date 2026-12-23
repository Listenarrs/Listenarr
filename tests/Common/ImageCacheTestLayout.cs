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
using System.Net;
using System.Net.Http.Headers;

namespace Listenarr.Tests.Common
{
    internal sealed class ImageCacheTestLayout : IDisposable
    {
        private readonly Mock<IApplicationPathService> _applicationPathService;

        public ImageCacheTestLayout(Func<HttpRequestMessage, HttpResponseMessage>? respond = null)
        {
            TempRoot = Path.Join(Path.GetTempPath(), $"listenarr_test_imagecache_{Guid.NewGuid():N}");
            RepoApiRoot = Path.Join(TempRoot, "listenarr.api");
            TempCachePath = Path.Join(RepoApiRoot, "config", "cache", "images", "temp");
            LibraryCachePath = Path.Join(RepoApiRoot, "config", "cache", "images", "library");
            AuthorCachePath = Path.Join(RepoApiRoot, "config", "cache", "images", "authors");
            SeriesCachePath = Path.Join(RepoApiRoot, "config", "cache", "images", "series");
            NegativeCachePath = Path.Join(RepoApiRoot, "config", "cache", "images", "negative");

            Handler = new StubImageHttpMessageHandler(
                respond ?? (_ => new HttpResponseMessage(HttpStatusCode.NotFound)));

            _applicationPathService = new Mock<IApplicationPathService>();
            _applicationPathService.SetupGet(service => service.ContentRootPath).Returns(RepoApiRoot);
            _applicationPathService.Setup(service => service.ResolveFromConfig("cache", "images", "temp")).Returns(TempCachePath);
            _applicationPathService.Setup(service => service.ResolveFromConfig("cache", "images", "library")).Returns(LibraryCachePath);
            _applicationPathService.Setup(service => service.ResolveFromConfig("cache", "images", "authors")).Returns(AuthorCachePath);
            _applicationPathService.Setup(service => service.ResolveFromConfig("cache", "images", "series")).Returns(SeriesCachePath);
            _applicationPathService.Setup(service => service.ResolveFromConfig("cache", "images", "negative")).Returns(NegativeCachePath);

            Service = CreateService(Handler);
        }

        public ImageCacheService CreateService(
            HttpMessageHandler handler,
            ILogger<ImageCacheService>? logger = null)
        {
            return new ImageCacheService(
                logger ?? Mock.Of<ILogger<ImageCacheService>>(),
                new HttpClient(handler, disposeHandler: false),
                _applicationPathService.Object);
        }

        public ImageCacheService Service { get; }
        public StubImageHttpMessageHandler Handler { get; }
        public int HttpRequestCount => Handler.RequestCount;
        public string TempRoot { get; }
        public string RepoApiRoot { get; }
        public string TempCachePath { get; }
        public string LibraryCachePath { get; }
        public string AuthorCachePath { get; }
        public string SeriesCachePath { get; }
        public string NegativeCachePath { get; }

        public static HttpResponseMessage CreateImageResponse(
            HttpStatusCode statusCode = HttpStatusCode.OK,
            string mediaType = "image/jpeg",
            byte[]? bytes = null)
        {
            var response = new HttpResponseMessage(statusCode);
            if (statusCode == HttpStatusCode.OK)
            {
                var content = new ByteArrayContent(bytes ?? new byte[] { 1, 2, 3, 4 });
                content.Headers.ContentType = new MediaTypeHeaderValue(mediaType);
                response.Content = content;
            }

            return response;
        }

        public void Dispose()
        {
            Service.Dispose();
            try
            {
                if (Directory.Exists(TempRoot))
                {
                    Directory.Delete(TempRoot, recursive: true);
                }
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
            {
                // Best-effort cleanup: a still-open handle must not fail a passing test.
                System.Diagnostics.Debug.WriteLine(
                    $"Failed to delete test image cache directory '{TempRoot}': {ex.Message}");
            }
        }
    }

    internal sealed class StubImageHttpMessageHandler : HttpMessageHandler
    {
        private readonly Func<HttpRequestMessage, HttpResponseMessage> _respond;

        public StubImageHttpMessageHandler(Func<HttpRequestMessage, HttpResponseMessage> respond)
        {
            _respond = respond;
        }

        public int RequestCount { get; private set; }

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            RequestCount++;
            return Task.FromResult(_respond(request));
        }
    }
}
