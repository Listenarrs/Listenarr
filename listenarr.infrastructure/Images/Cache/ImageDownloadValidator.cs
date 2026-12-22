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
using System.Net.Sockets;
using Microsoft.Extensions.Logging;

namespace Listenarr.Infrastructure.Images.Cache
{
    internal sealed class ImageDownloadValidator
    {
        private const int MaxImageRedirects = 5;

        private readonly HttpClient _httpClient;
        private readonly ILogger _logger;

        public ImageDownloadValidator(HttpClient httpClient, ILogger logger)
        {
            _httpClient = httpClient;
            _logger = logger;
        }

        public async Task<(HttpResponseMessage Response, Uri FinalUri)> DownloadWithValidatedRedirectsAsync(string imageUrl)
        {
            if (!TryValidateExternalImageUrl(imageUrl, out var validationReason))
            {
                throw new ImageUrlBlockedException($"Blocked image URL: {validationReason}");
            }

            var currentUri = new Uri(imageUrl);
            HttpResponseMessage? response = null;

            for (var redirectCount = 0; redirectCount <= MaxImageRedirects; redirectCount++)
            {
                if (!TryValidateExternalImageUri(currentUri, out var uriValidationReason))
                {
                    response?.Dispose();
                    throw new ImageUrlBlockedException($"Blocked image URL: {uriValidationReason}");
                }

                if (!await TryValidateResolvedExternalImageUriAsync(currentUri))
                {
                    response?.Dispose();
                    throw new ImageUrlBlockedException("Blocked image URL: DNS resolved to private or loopback address");
                }

                using var request = new HttpRequestMessage(HttpMethod.Get, currentUri);
                HttpDiagnosticContext.Create(HttpDiagnosticOperation.ImageDownload, null).Apply(request);
                response = await _httpClient.SendAsync(request, HttpCompletionOption.ResponseHeadersRead);
                _logger.LogDebug("Image download response: Status={StatusCode} RedirectCount={RedirectCount}", (int)response.StatusCode, redirectCount);

                if (IsRedirectStatusCode(response.StatusCode))
                {
                    var location = response.Headers.Location;
                    response.Dispose();
                    if (location == null)
                    {
                        throw new ImageUrlBlockedException("Blocked image redirect without a Location header");
                    }

                    var nextUri = location.IsAbsoluteUri ? location : new Uri(currentUri, location);
                    if (!TryValidateExternalImageUri(nextUri, out var redirectValidationReason))
                    {
                        throw new ImageUrlBlockedException($"Blocked image redirect: {redirectValidationReason}");
                    }

                    currentUri = nextUri;
                    continue;
                }

                var finalUri = response.RequestMessage?.RequestUri ?? currentUri;
                if (!TryValidateExternalImageUri(finalUri, out var finalValidationReason))
                {
                    response.Dispose();
                    throw new ImageUrlBlockedException($"Blocked final image URL: {finalValidationReason}");
                }

                if (!await TryValidateResolvedExternalImageUriAsync(finalUri))
                {
                    response.Dispose();
                    throw new ImageUrlBlockedException("Blocked final image URL: DNS resolved to private or loopback address");
                }

                return (response, finalUri);
            }

            response?.Dispose();
            throw new HttpRequestException($"Too many redirects while downloading image (>{MaxImageRedirects}).");
        }

        public static bool TryValidateExternalImageUrl(string imageUrl, out string reason)
        {
            reason = string.Empty;
            if (!Uri.TryCreate(imageUrl, UriKind.Absolute, out var uri))
            {
                reason = "Invalid URL format";
                return false;
            }

            return TryValidateExternalImageUri(uri, out reason);
        }

        private static bool TryValidateExternalImageUri(Uri uri, out string reason)
        {
            reason = string.Empty;

            if (!uri.IsAbsoluteUri)
            {
                reason = "URL must be absolute";
                return false;
            }

            if (!string.Equals(uri.Scheme, "http", StringComparison.OrdinalIgnoreCase)
                && !string.Equals(uri.Scheme, "https", StringComparison.OrdinalIgnoreCase))
            {
                reason = "Unsupported URL scheme";
                return false;
            }

            if (!string.IsNullOrWhiteSpace(uri.UserInfo))
            {
                reason = "URLs with embedded credentials are not allowed";
                return false;
            }

            var host = uri.DnsSafeHost ?? string.Empty;
            if (string.Equals(host, "localhost", StringComparison.OrdinalIgnoreCase)
                || host.EndsWith(".local", StringComparison.OrdinalIgnoreCase)
                || host.EndsWith(".localhost", StringComparison.OrdinalIgnoreCase))
            {
                reason = "Localhost or local-network hostnames are not allowed";
                return false;
            }

            if (IPAddress.TryParse(host, out var ip) && SecurityRequestUtils.IsPrivateOrLoopback(ip))
            {
                reason = "Private or loopback IP targets are not allowed";
                return false;
            }

            return true;
        }

        private async Task<bool> TryValidateResolvedExternalImageUriAsync(Uri uri)
        {
            try
            {
                var host = uri.DnsSafeHost;
                if (string.IsNullOrWhiteSpace(host))
                {
                    return false;
                }

                if (IPAddress.TryParse(host, out var ip))
                {
                    return !SecurityRequestUtils.IsPrivateOrLoopback(ip);
                }

                var addresses = await Dns.GetHostAddressesAsync(host);
                if (addresses == null || addresses.Length == 0)
                {
                    _logger.LogWarning("Blocked image URL because DNS resolution returned no addresses");
                    return false;
                }

                var privateOrLoopback = addresses.FirstOrDefault(SecurityRequestUtils.IsPrivateOrLoopback);
                if (privateOrLoopback != null)
                {
                    _logger.LogWarning(
                        "Blocked image URL because DNS resolved to private/loopback address");
                    return false;
                }

                return true;
            }
            catch (SocketException ex)
            {
                _logger.LogWarning("Image URL DNS resolution failed: SocketError={SocketError}", ex.SocketErrorCode);
                throw new HttpRequestException($"DNS resolution failed while validating image URL for host {uri.Host}.", ex);
            }
            catch (Exception ex) when (ex is not OperationCanceledException && ex is not OutOfMemoryException && ex is not StackOverflowException)
            {
                _logger.LogWarning("Image URL DNS validation failed ({ExceptionType})", ex.GetType().Name);
                throw new HttpRequestException($"DNS validation failed for image host {uri.Host}.", ex);
            }
        }

        private static bool IsRedirectStatusCode(HttpStatusCode statusCode)
        {
            return statusCode == HttpStatusCode.Moved
                || statusCode == HttpStatusCode.Redirect
                || statusCode == HttpStatusCode.RedirectMethod
                || statusCode == HttpStatusCode.TemporaryRedirect
                || (int)statusCode == 308;
        }

        /// <summary>
        /// Resolves the target host again at connect time, rejects private or loopback results,
        /// and connects to a validated address so DNS rebinding cannot reach a blocked network.
        /// </summary>
        public static async ValueTask<Stream> ConnectToValidatedAddressAsync(
            SocketsHttpConnectionContext context,
            CancellationToken cancellationToken)
        {
            var host = context.DnsEndPoint.Host;
            var port = context.DnsEndPoint.Port;
            if (host.StartsWith('[') && host.EndsWith(']'))
            {
                host = host[1..^1];
            }

            var addresses = IPAddress.TryParse(host, out var literal)
                ? [literal]
                : await Dns.GetHostAddressesAsync(host, cancellationToken);

            if (addresses.Length == 0)
            {
                throw new HttpRequestException($"DNS resolution returned no addresses while connecting to image host {host}.");
            }

            var blocked = addresses.FirstOrDefault(SecurityRequestUtils.IsPrivateOrLoopback);
            if (blocked != null)
            {
                throw new HttpRequestException(
                    $"Blocked image connection to {host}: DNS resolved to private or loopback address {blocked}.");
            }

            Exception? lastError = null;
            foreach (var address in addresses)
            {
                var socket = new Socket(address.AddressFamily, SocketType.Stream, ProtocolType.Tcp)
                {
                    NoDelay = true
                };

                try
                {
                    await socket.ConnectAsync(new IPEndPoint(address, port), cancellationToken);
                    return new NetworkStream(socket, ownsSocket: true);
                }
                catch (OperationCanceledException)
                {
                    socket.Dispose();
                    throw;
                }
                catch (Exception ex) when (ex is not OutOfMemoryException && ex is not StackOverflowException)
                {
                    socket.Dispose();
                    lastError = ex;
                }
            }

            throw new HttpRequestException(
                $"Failed to connect to image host {host} on port {port}.",
                lastError);
        }
    }

    internal sealed class ImageUrlBlockedException : InvalidOperationException
    {
        public ImageUrlBlockedException(string message) : base(message)
        {
        }
    }
}
