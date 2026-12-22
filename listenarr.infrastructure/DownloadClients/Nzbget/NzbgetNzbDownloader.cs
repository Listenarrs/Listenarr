/*
 * Listenarr - Audiobook Management System
 * Copyright (C) 2024-2026 Listenarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published
 * by the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

using Microsoft.Extensions.Logging;

namespace Listenarr.Infrastructure.DownloadClients.Nzbget
{
    internal sealed class NzbgetNzbDownloader
    {
        private readonly IHttpClientFactory _httpClientFactory;
        private readonly string _clientType;
        private readonly ILogger _logger;

        public NzbgetNzbDownloader(IHttpClientFactory httpClientFactory, string clientType, ILogger logger)
        {
            _httpClientFactory = httpClientFactory;
            _clientType = clientType;
            _logger = logger;
        }

        public async Task<byte[]> DownloadAsync(string nzbUrl, string? indexerApiKey, CancellationToken ct)
        {
            if (!OutboundRequestSecurity.TryValidateExternalHttpUrl(nzbUrl, out var ssrfReason, allowPrivateTargets: true))
            {
                _logger.LogWarning("Blocked SSRF attempt in NZB download: {Reason}", ssrfReason);
                throw new InvalidOperationException($"NZB URL blocked: {ssrfReason}");
            }

            try
            {
                _logger.LogDebug("Downloading NZB content");

                var httpClient = _httpClientFactory.CreateClient(_clientType);
                using var request = new HttpRequestMessage(HttpMethod.Get, nzbUrl);
                request.Headers.Add("User-Agent", "Listenarr/1.0.0.0");
                HttpDiagnosticContext.Create(HttpDiagnosticOperation.NzbDownload, null).Apply(request);

                using var response = await httpClient.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, ct);

                _logger.LogDebug("NZB download response: StatusCode={StatusCode}, ContentTypePresent={ContentTypePresent}, ContentLength={ContentLength}",
                    (int)response.StatusCode,
                    response.Content.Headers.ContentType != null,
                    response.Content.Headers.ContentLength);

                response.EnsureSuccessStatusCode();

                var contentBytes = await response.Content.ReadAsByteArrayAsync(ct);

                _logger.LogInformation("Downloaded NZB content: {Size} bytes", contentBytes.Length);

                if (contentBytes.Length > 0 && contentBytes.Length < 500)
                {
                    _logger.LogWarning("NZB content is suspiciously small ({Size} bytes); content omitted", contentBytes.Length);
                }

                if (contentBytes.Length == 0)
                {
                    _logger.LogError("Downloaded NZB file is empty (0 bytes)");
                    throw new InvalidOperationException("Downloaded NZB file is empty.");
                }

                return contentBytes;
            }
            catch (Exception ex) when (ex is not OperationCanceledException && ex is not OutOfMemoryException && ex is not StackOverflowException)
            {
                _logger.LogError("Failed to download NZB content ({ExceptionType}) Status={StatusCode}", ex.GetType().Name, (ex as HttpRequestException)?.StatusCode);
                throw new InvalidOperationException("Unable to retrieve NZB content.");
            }
        }
    }
}
