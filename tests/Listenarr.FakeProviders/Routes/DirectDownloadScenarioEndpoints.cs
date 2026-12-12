using Listenarr.Application.Downloads.Contracts;
using Listenarr.Application.Downloads.Submission;
using Listenarr.Application.Search.Contracts.Repositories;
using Listenarr.Domain.Downloads;
using Listenarr.Domain.Search;

namespace Listenarr.FakeProviders.Routes;

internal static class DirectDownloadScenarioEndpoints
{
    public const string EnableVariable = "LISTENARR_E2E_PUBLIC_DIRECT";
    private const string Item = "psalm_of_life_1902.poem_librivox";
    private const string First = "psalmoflife_longfellow_alg_64kb.mp3";
    private const string Second = "psalmoflife_longfellow_bk_64kb.mp3";

    // Only the two public-domain fixtures may leave the stubbed test host.
    // Production source-policy and DNS/redirect validation still run.
    public static bool IsFixtureUri(Uri uri) =>
        uri.Scheme == Uri.UriSchemeHttps && uri.IsDefaultPort
        && (uri.Host == "archive.org" || uri.Host.EndsWith(".archive.org", StringComparison.Ordinal))
        && (uri.AbsolutePath.EndsWith($"/{Item}/{First}", StringComparison.Ordinal)
            || uri.AbsolutePath.EndsWith($"/{Item}/{Second}", StringComparison.Ordinal));

    public static void Map(WebApplication app)
    {
        app.MapPost("/api/v1/test/downloads/direct-reference/{count:int}", async (
            int count, IIndexerRepository indexers, IDownloadReferenceService references, CancellationToken ct) =>
        {
            if (count is not (1 or 2))
                return Results.BadRequest();
            const string indexerName = "Public direct-download E2E";
            var indexer = await indexers.GetByNameAsync(indexerName, ct)
                ?? await indexers.AddAsync(new Indexer
                {
                    Name = indexerName,
                    Implementation = "InternetArchive",
                    Type = "DDL",
                    Url = "https://archive.org",
                    IsEnabled = true,
                    EnableAutomaticSearch = false,
                    EnableRss = false
                }, ct);
            var locators = new[]
            {
                new DownloadSourceLocator(DownloadSourceLocatorKind.DirectUrl,
                    $"https://archive.org/download/{Item}/{First}", "01.mp3", 932150),
                new DownloadSourceLocator(DownloadSourceLocatorKind.DirectUrl,
                    $"https://archive.org/download/{Item}/{Second}", "02.mp3", 1163721)
            }.Take(count).ToArray();
            var source = new DownloadSourceDescriptor(indexer.Id, indexer.Implementation, DownloadProtocol.DirectDownload, locators);
            var candidate = new TrustedDownloadCandidate($"public-direct-{count}", "Public Direct E2E",
                "Henry Wadsworth Longfellow", "", "InternetArchive", null, "English",
                locators.Sum(locator => locator.ExpectedSize), null, source);
            return Results.Ok(new { downloadReference = references.Create(candidate) });
        });
    }
}
