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

namespace Listenarr.Infrastructure.Search.DomainRotation;

public sealed class HttpDomainReachabilityChecker(
    IHttpClientFactory httpClientFactory,
    ILogger<HttpDomainReachabilityChecker> logger) : IDomainReachabilityChecker
{
    public const string ClientName = "DomainReachability";

    public static SocketsHttpHandler CreateHandler() => new()
    {
        AllowAutoRedirect = false,
        UseCookies = false,
        // A proxy would make ConnectCallback validate the proxy's address
        // instead of the mirror's. Searches do not use one either.
        UseProxy = false,
        ConnectCallback = ConnectPublicAsync
    };

    // Validate the addresses used by the connection itself. A second DNS
    // lookup after validation could return a different destination.
    private static async ValueTask<Stream> ConnectPublicAsync(SocketsHttpConnectionContext context, CancellationToken ct)
    {
        var endpoint = context.DnsEndPoint;
        var addresses = await Dns.GetHostAddressesAsync(endpoint.Host, ct);
        if (addresses.Length == 0 || addresses.Any(SecurityRequestUtils.IsBlockedOutboundAddress))
            throw new InvalidOperationException("Mirror requires a public network address.");

        var socket = new Socket(SocketType.Stream, ProtocolType.Tcp) { NoDelay = true };
        try
        {
            await socket.ConnectAsync(addresses, endpoint.Port, ct);
            return new NetworkStream(socket, ownsSocket: true);
        }
        catch
        {
            socket.Dispose();
            throw;
        }
    }

    public async Task<bool> IsReachableAsync(string scheme, string host, CancellationToken ct)
    {
        ct.ThrowIfCancellationRequested();
        if (scheme != Uri.UriSchemeHttps || !IndexerMirrorCatalog.IsMirrorHost(host))
            throw new ArgumentException("Expected an HTTPS mirror host.", nameof(host));

        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeout.CancelAfter(TimeSpan.FromSeconds(8));
        using var client = httpClientFactory.CreateClient(ClientName);
        using var request = new HttpRequestMessage(HttpMethod.Get, new UriBuilder(scheme, host).Uri);
        try
        {
            // Any HTTP response establishes reachability, including 403 and
            // redirects. Do not follow a redirect or download the body.
            using var response = await client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, timeout.Token);
            ct.ThrowIfCancellationRequested();
            return true;
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested && timeout.IsCancellationRequested)
        {
            logger.LogDebug("Reachability check timed out for {Host}", host);
            return false;
        }
        catch (HttpRequestException ex)
        {
            // DNS, connection and TLS failures, blocked addresses and dropped
            // responses all mean this mirror is unusable, so try the next one.
            ct.ThrowIfCancellationRequested();
            logger.LogDebug("Mirror {Host} is unusable: {Failure}", host, ex.HttpRequestError);
            return false;
        }
    }
}
