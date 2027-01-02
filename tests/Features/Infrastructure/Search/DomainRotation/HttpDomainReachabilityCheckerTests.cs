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
using System.Security.Authentication;
using Listenarr.Infrastructure.Search.DomainRotation;
using Listenarr.Tests.Common;
using Microsoft.Extensions.Logging.Abstractions;

namespace Listenarr.Tests.Features.Infrastructure.Search.DomainRotation;

[Trait("Name", "HttpDomainReachabilityCheckerTests")]
[Trait("Category", "Infrastructure")]
public class HttpDomainReachabilityCheckerTests : BaseTests
{
    private static HttpDomainReachabilityChecker CreateChecker(
        Func<HttpRequestMessage, CancellationToken, Task<HttpResponseMessage>> respond)
    {
        var factory = new Mock<IHttpClientFactory>();
        factory.Setup(f => f.CreateClient(HttpDomainReachabilityChecker.ClientName))
            .Returns(() => new HttpClient(new DelegatingHandlerMock(respond)));
        return new HttpDomainReachabilityChecker(factory.Object, NullLogger<HttpDomainReachabilityChecker>.Instance);
    }

    [Theory]
    [InlineData(HttpStatusCode.OK)]
    [InlineData(HttpStatusCode.Redirect)]
    [InlineData(HttpStatusCode.Forbidden)]
    public async Task IsReachableAsync_AnyResponse_ReturnsTrue(HttpStatusCode status)
    {
        var checker = CreateChecker((_, _) => Task.FromResult(new HttpResponseMessage(status)));

        Assert.True(await checker.IsReachableAsync("https", "mirror.example", CancellationToken.None));
    }

    [Theory]
    [InlineData(HttpRequestError.NameResolutionError)]
    [InlineData(HttpRequestError.ConnectionError)]
    [InlineData(HttpRequestError.SecureConnectionError)]
    [InlineData(HttpRequestError.ResponseEnded)]
    [InlineData(HttpRequestError.InvalidResponse)]
    public async Task IsReachableAsync_UnusableMirror_ReturnsFalse(HttpRequestError error)
    {
        var checker = CreateChecker((_, _) =>
            throw new HttpRequestException(error, "failed", new AuthenticationException("certificate")));

        Assert.False(await checker.IsReachableAsync("https", "mirror.example", CancellationToken.None));
    }

    [Fact]
    public async Task IsReachableAsync_CallerCancellation_Propagates()
    {
        using var source = new CancellationTokenSource();
        var checker = CreateChecker((_, _) =>
        {
            source.Cancel();
            throw new HttpRequestException(HttpRequestError.ConnectionError, "failed");
        });

        await Assert.ThrowsAnyAsync<OperationCanceledException>(
            () => checker.IsReachableAsync("https", "mirror.example", source.Token));
    }

    [Fact]
    public async Task CreateHandler_BlockedAddress_FailsAsAnUnusableMirror()
    {
        // Loopback is rejected before a socket is opened, so this never leaves the host.
        using var client = new HttpClient(HttpDomainReachabilityChecker.CreateHandler());

        var error = await Assert.ThrowsAsync<HttpRequestException>(() => client.GetAsync("https://127.0.0.1/"));

        Assert.IsType<InvalidOperationException>(error.InnerException);
    }

    [Fact]
    public void CreateHandler_ConnectsDirectlyWithoutRedirectsOrCookies()
    {
        using var handler = HttpDomainReachabilityChecker.CreateHandler();

        Assert.False(handler.AllowAutoRedirect);
        Assert.False(handler.UseCookies);
        Assert.False(handler.UseProxy);
        Assert.NotNull(handler.ConnectCallback);
    }
}
