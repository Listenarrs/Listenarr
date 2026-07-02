/*
 * Listenarr - Audiobook Management System
 * Copyright (C) 2024-2026 Listenarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published
 * by the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */
using System.Net;
using Listenarr.Application.Plugins.Contracts;
using Listenarr.Infrastructure.Plugins;
using Listenarr.Tests.Common;

namespace Listenarr.Tests.Features.Infrastructure.Plugins;

[Trait("Name", "PluginRepositoryClientTests")]
[Trait("Category", "Plugins")]
public sealed class PluginRepositoryClientTests : BaseTests
{
    private const string Repository = "https://catalog.example/index.json";

    [Theory]
    [InlineData("http://catalog.example/package.zip")]
    [InlineData("https://127.0.0.1/package.zip")]
    [InlineData("https://[::1]/package.zip")]
    [InlineData("https://example.local/package.zip")]
    public async Task CopyPackageAsync_ValidatesEveryRedirectBeforeFollowing(string target)
    {
        // Given
        var calls = 0;
        var client = CreateClient((_, _) =>
        {
            calls++;
            return Task.FromResult(new HttpResponseMessage(HttpStatusCode.Redirect)
            {
                Headers = { Location = new Uri(target) }
            });
        });

        // When / Then
        await Assert.ThrowsAsync<PluginException>(() => client.CopyPackageAsync(Repository, Stream.Null, default));
        Assert.Equal(1, calls);
    }

    [Fact]
    public async Task GetReleasesAsync_EnforcesStreamLimitWithoutContentLength()
    {
        // Given
        var client = CreateClient((_, _) =>
        {
            var body = new ByteArrayContent(new byte[1024 * 1024 + 1]);
            body.Headers.ContentLength = null;
            return Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK) { Content = body });
        });

        // When / Then
        var error = await Assert.ThrowsAsync<PluginException>(() => client.GetReleasesAsync(Repository, default));
        Assert.Contains("size limit", error.Message);
    }

    [Fact]
    public async Task GetReleasesAsync_PropagatesCallerCancellation()
    {
        // Given
        using var cts = new CancellationTokenSource();
        var client = CreateClient((_, token) =>
        {
            cts.Cancel();
            return Task.FromCanceled<HttpResponseMessage>(token);
        });

        // When / Then
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => client.GetReleasesAsync(Repository, cts.Token));
    }

    [Fact]
    public async Task GetReleasesAsync_AcceptsValidPublicIndexThroughRelativeRedirect()
    {
        // Given
        const string json = """
            {"plugins":[{"id":"demo","version":"1.0.0","package":"https://catalog.example/demo.zip"}]}
            """;
        var client = CreateClient((request, _) => Task.FromResult(request.RequestUri!.AbsolutePath == "/index.json"
            ? new HttpResponseMessage(HttpStatusCode.Redirect) { Headers = { Location = new Uri("/list", UriKind.Relative) } }
            : new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent(json) }));

        // When / Then
        var release = Assert.Single(await client.GetReleasesAsync(Repository, default));
        Assert.Equal("demo", release.Id);
    }

    private IPluginRepositoryClient CreateClient(Func<HttpRequestMessage, CancellationToken, Task<HttpResponseMessage>> respond)
    {
        var http = new Mock<IHttpClientFactory>(MockBehavior.Strict);
        http.Setup(f => f.CreateClient(nameof(PluginRepositoryClient)))
            .Returns(() => new HttpClient(new StubHandler(respond)));
        Init(s => s.WithSingleton(http.Object));
        return _provider.GetRequiredService<IPluginRepositoryClient>();
    }

    private sealed class StubHandler(
        Func<HttpRequestMessage, CancellationToken, Task<HttpResponseMessage>> respond) : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
            => respond(request, cancellationToken);
    }
}
