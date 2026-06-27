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

using System.Globalization;
using System.Security.Cryptography;
using System.Text.RegularExpressions;
using HtmlAgilityPack;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;

namespace Listenarr.Infrastructure.Search.Providers.AudioBookBay;

/// <summary>
/// Search provider for AudioBookBay (audiobookbay.lu and mirrors).
/// Scrapes the public search pages, then reads each result's detail page to
/// build a magnet link from the listed info hash + trackers. Ported from the
/// audiobookbay-automated project (Flask) to Listenarr's indexer model.
/// </summary>
public sealed class AudioBookBaySearchProvider : IIndexerSearchProvider
{
    private readonly HttpClient _httpClient;
    private readonly ILogger<AudioBookBaySearchProvider> _logger;
    private readonly TimeSpan _searchTimeout;
    private readonly TimeProvider _timeProvider;

    private const int MaxDetailRequests = 15;
    private const int MaxTrackers = 10;
    private const int MaxTrackerLength = 512;
    private const int MaxRedirects = 5;
    private const int MaxPageBytes = 4 * 1024 * 1024;
    // Reading the parsed tree recurses once per level. Real pages stay far below this, but unclosed tags do not.
    private const int MaxPageDepth = 256;
    // Even incomplete markup and long whitespace runs must take linear time to match.
    private const RegexOptions PageRegexOptions = RegexOptions.IgnoreCase | RegexOptions.NonBacktracking;
    private const string DefaultMirror = "https://audiobookbay.lu";
    private const string BrowserUserAgent =
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/115.0.0.0 Safari/537.36";

    private static readonly string[] FallbackTrackers =
    {
        "udp://tracker.openbittorrent.com:80",
        "udp://opentor.org:2710",
        "udp://tracker.ccc.de:80",
        "udp://tracker.blackunicorn.xyz:6969",
        "udp://tracker.coppersurfer.tk:6969",
        "udp://tracker.leechers-paradise.org:6969",
    };

    public string IndexerType => "AudioBookBay";

    public AudioBookBaySearchProvider(
        [FromKeyedServices(nameof(AudioBookBaySearchProvider))] HttpClient httpClient,
        ILogger<AudioBookBaySearchProvider> logger,
        IOptions<ExternalRequestOptions> options,
        TimeProvider timeProvider)
    {
        _httpClient = httpClient;
        _logger = logger;
        _searchTimeout = TimeSpan.FromSeconds(options.Value.TimeoutSeconds);
        _timeProvider = timeProvider;
    }

    /// <inheritdoc />
    public async Task<List<IndexerSearchResult>> SearchAsync(
        Indexer indexer,
        string query,
        string? category = null,
        SearchRequest? request = null)
    {
        var results = new List<IndexerSearchResult>();
        var mirror = ResolveMirror(indexer.Url);
        if (mirror == null || string.IsNullOrWhiteSpace(query))
        {
            return results;
        }

        using var timeout = new CancellationTokenSource(_searchTimeout, _timeProvider);
        HttpRequestException? requestFailure = null;
        try
        {
            var session = new MirrorSession(mirror, _httpClient, timeout.Token);
            var slug = Uri.EscapeDataString(query.Trim().ToLowerInvariant()).Replace("%20", "+");
            // Treat a reverse proxy's mount path as a directory, even when the final slash was omitted.
            var searchUri = new UriBuilder(mirror)
            {
                Path = mirror.AbsolutePath.EndsWith('/') ? mirror.AbsolutePath : mirror.AbsolutePath + "/",
                Query = $"s={slug}",
                Fragment = string.Empty
            }.Uri;
            var search = await session.GetPageAsync(searchUri);
            if (search == null)
            {
                return results;
            }

            var doc = ParsePage(search.Html, timeout.Token);
            var posts = doc.DocumentNode.SelectNodes(
                "//div[contains(concat(' ', normalize-space(@class), ' '), ' post ')]");

            timeout.Token.ThrowIfCancellationRequested();
            if (posts == null || posts.Count == 0)
            {
                return results;
            }

            var hashes = new HashSet<string>(StringComparer.Ordinal);
            foreach (var post in posts)
            {
                timeout.Token.ThrowIfCancellationRequested();
                if (session.DetailRequests >= MaxDetailRequests ||
                    (request?.Cap is > 0 && results.Count >= request.Cap))
                {
                    break;
                }

                var parsed = ParsePost(post, search.Uri, indexer);
                if (parsed == null)
                {
                    continue;
                }

                try
                {
                    var detail = await session.GetPageAsync(parsed.DetailUrl, isDetail: true);
                    if (detail == null || ParseMagnet(detail.Html, timeout.Token) is not { } magnet ||
                        !hashes.Add(magnet.Hash))
                    {
                        continue;
                    }

                    // Manual search keys results by Id. Keep that public identifier stable and opaque.
                    parsed.Result.Id = "abb-" + Convert.ToHexString(SHA256.HashData(Convert.FromHexString(magnet.Hash)));
                    parsed.Result.MagnetLink = magnet.Link;
                    results.Add(parsed.Result);
                }
                catch (HttpRequestException ex)
                {
                    // A later post may still be usable. Report the failure only if none are.
                    requestFailure ??= ex;
                }
                catch (Exception ex) when (WorkerExceptionClassifier.IsNonFatal(ex))
                {
                    _logger.LogWarning("Failed to read AudioBookBay detail page: {Failure}", ExceptionLogDiagnostics.Describe(ex));
                }
            }
        }
        catch (OperationCanceledException) when (timeout.IsCancellationRequested)
        {
            if (results.Count == 0)
            {
                throw new TimeoutException("AudioBookBay search timed out.");
            }
        }
        catch (HttpRequestException ex)
        {
            requestFailure = ex;
        }
        catch (Exception ex) when (WorkerExceptionClassifier.IsNonFatal(ex))
        {
            _logger.LogWarning("Error searching AudioBookBay indexer {IndexerId}: {Failure}",
                indexer.Id, ExceptionLogDiagnostics.Describe(ex));
        }

        if (results.Count == 0 && requestFailure != null)
        {
            throw new HttpRequestException("AudioBookBay request failed.", null, requestFailure.StatusCode);
        }

        _logger.LogInformation("AudioBookBay indexer {IndexerId} returned {Count} results", indexer.Id, results.Count);
        return results;
    }

    private static HtmlDocument ParsePage(string html, CancellationToken cancellationToken)
    {
        // A buffered body can complete normally after the deadline. Bracket the synchronous HTML parse.
        cancellationToken.ThrowIfCancellationRequested();
        var document = new HtmlDocument { OptionMaxNestedChildNodes = MaxPageDepth };
        document.LoadHtml(html);
        cancellationToken.ThrowIfCancellationRequested();
        return document;
    }

    private sealed record ParsedPost(IndexerSearchResult Result, Uri DetailUrl);

    private static ParsedPost? ParsePost(HtmlNode post, Uri searchUri, Indexer indexer)
    {
        var titleAnchor = post.SelectSingleNode(".//*[contains(@class,'postTitle')]//h2/a")
                          ?? post.SelectSingleNode(".//*[contains(@class,'postTitle')]//a");
        if (titleAnchor == null)
        {
            return null;
        }

        var title = DecodeText(titleAnchor.InnerText);
        var href = HtmlEntity.DeEntitize(titleAnchor.GetAttributeValue("href", "")).Trim();
        if (string.IsNullOrEmpty(title) || string.IsNullOrEmpty(href) ||
            !Uri.TryCreate(searchUri, href, out var detailUrl) || !IsSameMirror(searchUri, detailUrl))
        {
            return null;
        }

        // postContent details paragraph carries Format / Bitrate / File Size / Posted.
        var detailsNode = post.SelectSingleNode(".//*[contains(@class,'postContent')]//p[contains(@style,'text-align')]");
        var detailsHtml = detailsNode?.InnerHtml ?? post.InnerHtml;

        var format = MatchSpan(detailsHtml, "Format");
        var bitrate = MatchSpan(detailsHtml, "Bitrate");
        var fileSize = MatchFileSize(detailsHtml);
        var postedDate = DecodeText(Regex.Match(detailsHtml, @"Posted:\s*([^<]+)", RegexOptions.NonBacktracking).Groups[1].Value);

        var infoNode = post.SelectSingleNode(".//*[contains(@class,'postInfo')]");
        var language = string.Empty;
        if (infoNode != null)
        {
            var langMatch = Regex.Match(DecodeText(infoNode.InnerText), @"Language:\s*(.*?)(?:\s*Keywords:|$)",
                PageRegexOptions | RegexOptions.Singleline);
            if (langMatch.Success)
            {
                language = langMatch.Groups[1].Value.Trim();
            }
        }

        var qualityBits = string.Join(" ", new[] { format, bitrate }.Where(s => !string.IsNullOrEmpty(s)));

        var result = new IndexerSearchResult
        {
            Title = title,
            Artist = "Unknown",
            Album = title,
            Category = "Audiobook",
            Size = ParseSizeToBytes(fileSize),
            Seeders = 0, // ABB search page does not expose seeder counts
            Leechers = 0,
            DownloadType = "Torrent",
            Format = string.IsNullOrEmpty(format) ? string.Empty : format,
            Quality = string.IsNullOrEmpty(qualityBits) ? null : qualityBits,
            Source = $"{indexer.Name} (AudioBookBay)",
            ResultUrl = detailUrl.AbsoluteUri,
            PublishedDate = postedDate,
            Language = string.IsNullOrEmpty(language) || language == "N/A" ? null : language,
            IndexerId = indexer.Id,
            IndexerImplementation = indexer.Implementation,
        };

        return new ParsedPost(result, detailUrl);
    }

    private static (string Hash, string Link)? ParseMagnet(string html, CancellationToken cancellationToken)
    {
        var doc = ParsePage(html, cancellationToken);
        string? hash = null;
        var trackers = new List<Uri>();

        foreach (var row in doc.DocumentNode.Descendants("tr"))
        {
            cancellationToken.ThrowIfCancellationRequested();
            var cells = row.Elements("td").Take(2).ToArray();
            if (cells.Length != 2)
            {
                continue;
            }

            var label = HtmlEntity.DeEntitize(cells[0].InnerText).Trim();
            var value = HtmlEntity.DeEntitize(cells[1].InnerText).Trim();
            if (hash == null && Regex.IsMatch(label, @"^info\s*hash\s*:?$", PageRegexOptions | RegexOptions.CultureInvariant))
            {
                hash = TorrentInfoHash.ToHex(value);
            }
            else if (trackers.Count < MaxTrackers &&
                Regex.IsMatch(label, @"^trackers?(?:\s*\d+)?\s*:?$", PageRegexOptions | RegexOptions.CultureInvariant) &&
                ParseTracker(value) is { } tracker && !trackers.Contains(tracker))
            {
                trackers.Add(tracker);
            }
        }

        if (hash == null)
        {
            return null;
        }

        var values = trackers.Count == 0 ? FallbackTrackers : trackers.Select(t => t.OriginalString);
        var trackerQuery = string.Join("&", values.Select(t => "tr=" + Uri.EscapeDataString(t)));
        return (hash, $"magnet:?xt=urn:btih:{hash}&{trackerQuery}");
    }

    private static Uri? ParseTracker(string value)
    {
        if (value.Length > MaxTrackerLength || !Uri.TryCreate(value, UriKind.Absolute, out var tracker) ||
            !tracker.IsWellFormedOriginalString() || tracker.Scheme is not ("http" or "https" or "udp") ||
            tracker.Host.Length == 0 || tracker.Port <= 0 || tracker.Fragment.Length != 0)
        {
            return null;
        }

        // Apply the same credential and private-host checks to UDP without resolving or contacting trackers.
        var target = tracker.Scheme == "udp" ? new UriBuilder(tracker) { Scheme = Uri.UriSchemeHttp }.Uri : tracker;
        return OutboundRequestSecurity.TryValidateExternalHttpUri(target, out _) ? tracker : null;
    }

    private static Uri? ResolveMirror(string? url)
    {
        var value = string.IsNullOrWhiteSpace(url) ? DefaultMirror : url.Trim();
        // Accept bare host[:port] mirrors, but never turn a mistyped scheme like https:/ into a host.
        if (!value.Contains(":/", StringComparison.Ordinal))
        {
            value = "https://" + value;
        }

        // A user may explicitly configure a private mirror. Page content cannot choose another origin.
        return Uri.TryCreate(value, UriKind.Absolute, out var mirror) &&
            mirror.IsWellFormedOriginalString() &&
            OutboundRequestSecurity.TryValidateExternalHttpUri(mirror, out _, allowPrivateTargets: true)
            ? mirror
            : null;
    }

    private static bool IsSameMirror(Uri mirror, Uri target) =>
        OutboundRequestSecurity.TryValidateExternalHttpUri(target, out _, allowPrivateTargets: true) &&
        target.Scheme == mirror.Scheme &&
        target.Port == mirror.Port &&
        string.Equals(target.IdnHost, mirror.IdnHost, StringComparison.OrdinalIgnoreCase);

    private sealed record Page(Uri Uri, string Html);

    // One instance per search. Concurrent mirrors must never share an origin or a request budget.
    private sealed class MirrorSession(Uri mirror, HttpClient client, CancellationToken cancellationToken)
    {
        public int DetailRequests { get; private set; }

        public async Task<Page?> GetPageAsync(Uri uri, bool isDetail = false)
        {
            for (var redirects = 0; redirects <= MaxRedirects; redirects++)
            {
                cancellationToken.ThrowIfCancellationRequested();
                if (!IsSameMirror(mirror, uri))
                {
                    return null;
                }

                // Charge each actual detail request, including failed attempts and redirect hops.
                if (isDetail)
                {
                    if (DetailRequests >= MaxDetailRequests)
                    {
                        return null;
                    }

                    DetailRequests++;
                }

                using var request = new HttpRequestMessage(HttpMethod.Get, uri);
                request.Headers.UserAgent.ParseAdd(BrowserUserAgent);
                using var response = await client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, cancellationToken);
                if (OutboundRequestSecurity.IsRedirectStatusCode(response.StatusCode))
                {
                    if (response.Headers.Location is not { } location || !Uri.TryCreate(uri, location, out var next))
                    {
                        return null;
                    }

                    uri = next;
                    continue;
                }

                response.EnsureSuccessStatusCode();
                await response.Content.LoadIntoBufferAsync(MaxPageBytes, cancellationToken);
                var html = await response.Content.ReadAsStringAsync(cancellationToken);
                return new Page(uri, html);
            }

            return null;
        }
    }

    /// <summary>Decodes entities and collapses whitespace, including the non-breaking spaces WordPress inserts.</summary>
    private static string DecodeText(string html) =>
        Regex.Replace(HtmlEntity.DeEntitize(html), @"\s+", " ", RegexOptions.NonBacktracking).Trim();

    private static string MatchSpan(string html, string label)
    {
        var m = Regex.Match(html, label + @":\s*<span[^>]*>([^<]+)</span>", PageRegexOptions);
        return m.Success ? DecodeText(m.Groups[1].Value) : string.Empty;
    }

    private static string MatchFileSize(string html)
    {
        var m = Regex.Match(html, @"File Size:\s*<span[^>]*>([^<]+)</span>\s*([^<]+)", PageRegexOptions);
        return m.Success ? DecodeText($"{m.Groups[1].Value} {m.Groups[2].Value}") : string.Empty;
    }

    /// <summary>Parses human sizes like "359.13 MB" / "1.2 GB" into bytes.</summary>
    private static long ParseSizeToBytes(string size)
    {
        if (string.IsNullOrWhiteSpace(size))
        {
            return 0;
        }

        var m = Regex.Match(size, @"([\d.,]+)\s*(KB|MB|GB|TB|B)", PageRegexOptions);
        if (!m.Success)
        {
            return 0;
        }

        if (!double.TryParse(m.Groups[1].Value.Replace(",", ""), NumberStyles.Any, CultureInfo.InvariantCulture, out var value))
        {
            return 0;
        }

        var multiplier = m.Groups[2].Value.ToUpperInvariant() switch
        {
            "B" => 1L,
            "KB" => 1024L,
            "MB" => 1024L * 1024,
            "GB" => 1024L * 1024 * 1024,
            "TB" => 1024L * 1024 * 1024 * 1024,
            _ => 1L,
        };

        return (long)(value * multiplier);
    }
}
