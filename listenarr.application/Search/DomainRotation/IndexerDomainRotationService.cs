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
using Microsoft.Extensions.Logging;

namespace Listenarr.Application.Search.DomainRotation;

public sealed class IndexerDomainRotationService(
    IApplicationSettingsRepository settingsRepo,
    IIndexerRotationWriter writer,
    IDomainReachabilityChecker checker,
    ILogger<IndexerDomainRotationService> logger) : IIndexerDomainRotationService
{
    public async Task<RotationResult> EnsureReachableAsync(Indexer indexer, CancellationToken ct)
    {
        ct.ThrowIfCancellationRequested();
        if (!indexer.IsEnabled || !IndexerMirrorCatalog.IsKnown(indexer.Implementation))
            return new(false, null, "inactive or unsupported indexer");

        var settings = await settingsRepo.GetAsync(ct);
        if (settings is not { EnableIndexerDomainRotation: true })
            return new(false, null, "rotation disabled");

        // Only anonymous HTTPS origins that the operator has explicitly
        // included or the provider ships. Preserve custom URLs and credentials.
        if (!string.IsNullOrEmpty(indexer.ApiKey) ||
            (!string.IsNullOrWhiteSpace(indexer.AdditionalSettings) && indexer.AdditionalSettings.Trim() != "{}") ||
            !Uri.TryCreate(indexer.Url, UriKind.Absolute, out var current) ||
            current.Scheme != Uri.UriSchemeHttps || !current.IsDefaultPort || current.UserInfo.Length != 0 ||
            !IndexerMirrorCatalog.IsMirrorHost(current.Host) ||
            !(indexer.Url.Equals(current.GetLeftPart(UriPartial.Authority), StringComparison.OrdinalIgnoreCase) ||
              indexer.Url.Equals(current.GetLeftPart(UriPartial.Authority) + "/", StringComparison.OrdinalIgnoreCase)))
            return new(false, null, "custom or authenticated endpoint");

        var hosts = CandidateHosts(indexer.Implementation, settings.IndexerMirrorOverridesJson);
        if (hosts.RemoveAll(host => host.Equals(current.Host, StringComparison.OrdinalIgnoreCase)) == 0)
            return new(false, null, "custom mirror");

        if (await checker.IsReachableAsync(current.Scheme, current.Host, ct))
            return new(false, null, "current host reachable");

        foreach (var host in hosts)
        {
            ct.ThrowIfCancellationRequested();
            if (!await checker.IsReachableAsync(current.Scheme, host, ct))
                continue;

            ct.ThrowIfCancellationRequested();
            var next = new UriBuilder(Uri.UriSchemeHttps, host).Uri.AbsoluteUri;
            if (!await writer.TryRotateAsync(indexer, settings.Version, next, ct))
                return new(false, null, "configuration changed during probe");

            return new(true, host, $"rotated from {current.Host} to {host}");
        }

        return new(false, null, "no working mirror found");
    }

    private List<string> CandidateHosts(string implementation, string? json)
    {
        var hosts = new List<string>(IndexerMirrorCatalog.Seeds[implementation]);
        if (string.IsNullOrWhiteSpace(json))
            return hosts;

        // Mirror settings are optional. A corrupt record must not disable
        // built-in candidates or generate an unbounded number of requests.
        if (json.Length > 16384)
        {
            logger.LogWarning("Ignoring oversized indexer mirror settings");
            return hosts;
        }

        try
        {
            var configured = JsonSerializer.Deserialize<Dictionary<string, string?[]?>>(json);
            if (configured != null)
            {
                foreach (var (key, values) in configured)
                {
                    if (!key.Equals(implementation, StringComparison.OrdinalIgnoreCase) || values == null)
                        continue;

                    foreach (var value in values)
                    {
                        if (IndexerMirrorCatalog.IsMirrorHost(value) && !hosts.Contains(value!, StringComparer.OrdinalIgnoreCase))
                            hosts.Add(value!.ToLowerInvariant());
                        if (hosts.Count >= IndexerMirrorCatalog.Seeds[implementation].Count + 16)
                            return hosts;
                    }
                }
            }
        }
        catch (JsonException)
        {
            logger.LogWarning("Ignoring invalid indexer mirror settings");
        }
        return hosts;
    }
}
