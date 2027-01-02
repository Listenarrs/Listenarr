/*
 * Listenarr - Audiobook Management System
 * Copyright (C) 2024-2026 Listenarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published
 * by the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */
using Listenarr.Application.Plugins;
using Listenarr.Application.Plugins.Contracts;
using Microsoft.Extensions.Logging;

namespace Listenarr.Infrastructure.Plugins;

/// <summary>Reads public HTTPS indexes and packages with bounded redirects, time and body size.</summary>
internal sealed class PluginRepositoryClient(
    IHttpClientFactory httpFactory,
    ILogger<PluginRepositoryClient> logger) : IPluginRepositoryClient
{
    private const long MaxIndexBytes = 1024 * 1024;
    private const long MaxDownloadBytes = 64L * 1024 * 1024;
    private const int MaxRedirects = 5;

    private sealed record Index(PluginRelease[]? Plugins);

    public async Task<IReadOnlyList<PluginRelease>> GetReleasesAsync(string repository, CancellationToken cancellationToken)
    {
        using var buffer = new MemoryStream();
        await DownloadAsync(PluginManager.ValidateRepository(repository), buffer, MaxIndexBytes,
            TimeSpan.FromSeconds(20), cancellationToken);
        buffer.Position = 0;
        var index = await PluginData.ReadJsonAsync<Index>(buffer, cancellationToken);
        if (index.Plugins is not { Length: <= 512 } releases)
        {
            throw new PluginException("Invalid plugin index.");
        }

        var ids = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var release in releases)
        {
            if (release is null || !ids.Add(release.Id) || !PluginData.IsVersion(release.Version))
            {
                throw new PluginException("Invalid or duplicate plugin release.");
            }

            PluginManager.ValidateId(release.Id);
            ValidateUrl(release.Package);
        }

        return releases;
    }

    public Task CopyPackageAsync(string package, Stream destination, CancellationToken cancellationToken)
        => DownloadAsync(package, destination, MaxDownloadBytes, TimeSpan.FromMinutes(5), cancellationToken);

    private async Task DownloadAsync(
        string url, Stream destination, long limit, TimeSpan timeout, CancellationToken ct)
    {
        using var http = httpFactory.CreateClient(nameof(PluginRepositoryClient));
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(ct);
        deadline.CancelAfter(timeout);
        var token = deadline.Token;
        try
        {
            var uri = ValidateUrl(url);
            for (var hop = 0; hop <= MaxRedirects; hop++)
            {
                token.ThrowIfCancellationRequested();
                using var request = new HttpRequestMessage(HttpMethod.Get, uri);
                using var response = await http.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, token);
                if (OutboundRequestSecurity.IsRedirectStatusCode(response.StatusCode))
                {
                    if (response.Headers.Location is not { } location ||
                        !Uri.TryCreate(uri, location, out var next))
                    {
                        throw new PluginException("Invalid plugin redirect.");
                    }

                    uri = ValidateUrl(next.AbsoluteUri);
                    continue;
                }

                response.EnsureSuccessStatusCode();
                if (response.Content.Headers.ContentLength > limit)
                {
                    throw new PluginException("Plugin download exceeds the size limit.");
                }

                await using var source = await response.Content.ReadAsStreamAsync(token);
                await PluginData.CopyBoundedAsync(source, destination, limit, token);
                return;
            }

            throw new PluginException("Too many plugin redirects.");
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested)
        {
            throw new PluginException("Plugin download timed out.");
        }
        catch (Exception ex) when (ex is HttpRequestException or IOException or UriFormatException)
        {
            ct.ThrowIfCancellationRequested();
            // Neither the remote response body nor release URLs (possibly signed) belong in logs.
            logger.LogWarning("Plugin download failed ({ExceptionType})", ex.GetType().Name);
            throw new PluginException("Plugin download failed.");
        }
    }

    private static Uri ValidateUrl(string url)
    {
        if (url is not { Length: > 0 and <= 8192 }
            || !Uri.TryCreate(url, UriKind.Absolute, out var uri)
            || uri.Scheme != Uri.UriSchemeHttps || uri.Fragment.Length != 0
            || !OutboundRequestSecurity.TryValidateExternalHttpUri(uri, out _))
        {
            throw new PluginException("Plugin downloads require public HTTPS URLs.");
        }

        return uri;
    }
}
