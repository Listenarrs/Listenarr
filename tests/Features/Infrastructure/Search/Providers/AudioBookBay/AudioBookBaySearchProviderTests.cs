using System.Net;
using Listenarr.Infrastructure.Search.Providers.AudioBookBay;
using Listenarr.Tests.Common;
using Listenarr.Tests.Mocks.Trackers;
using static Listenarr.Tests.Mocks.Trackers.AudioBookBayApiMock;

namespace Listenarr.Tests.Features.Infrastructure.Search.Providers.AudioBookBay;

[Trait("Name", "AudioBookBaySearchProviderTests")]
[Trait("Category", "Search")]
public sealed class AudioBookBaySearchProviderTests : BaseTests
{
    private readonly AudioBookBayApiMock _mirror = new();

    public AudioBookBaySearchProviderTests()
    {
        _mirror.Register(_services);
        Init();
    }

    private IIndexerSearchProvider Provider =>
        Assert.Single(_provider.GetServices<IIndexerSearchProvider>().OfType<AudioBookBaySearchProvider>());

    [Fact]
    public async Task SearchIndexersAsync_UsesRegisteredProviderAndCanonicalizesBase32Hash()
    {
        // Given
        var indexer = await _indexerRepository.AddAsync(CreateIndexer("mirror.example.test:8443"));
        _mirror.AddPage(@"\?s=", Post());
        _mirror.AddPage("/detail$", Details("vpg66erukz4jbk6n54jdivtyscv433ys"));
        var workflow = _provider.GetRequiredService<IndexerSearchWorkflow>();

        // When
        var result = Assert.Single(await workflow.SearchIndexersAsync("Test-Book"));

        // Then
        Assert.Equal(indexer.Id, result.IndexerId);
        Assert.Equal(Mirror + ":8443/?s=test+book", _mirror.RequestHistory[0].RequestUri.AbsoluteUri);
        Assert.Equal("abcdef1234567890abcdef1234567890abcdef12", ReleaseIdentity.TorrentHashFrom(result.MagnetLink));
    }

    [Fact]
    public async Task SearchAsync_DecodesEntitiesInPostMetadata()
    {
        // Given
        _mirror.AddPage(@"\?s=", """
            <div class="post">
              <div class="postTitle"><h2><a href="/detail">A &amp; B</a></h2></div>
              <div class="postInfo">Language:&nbsp;Engl&#105;sh&nbsp;Keywords: Fiction</div>
              <div class="postContent"><p style="text-align:left">
                Format: <span>M&#80;3</span><br />
                Bitrate: <span>64&nbsp;kbps</span><br />
                File Size: <span>1&#46;5</span>&nbsp;MBs<br />
                Posted: &nbsp;25&nbsp;Dec&#32;2010&nbsp;<br />
              </p></div>
            </div>
            """);
        _mirror.AddPage("/detail$", Details());

        // When
        var result = Assert.Single(await Provider.SearchAsync(CreateIndexer(), "book"));

        // Then
        Assert.Equal("A & B", result.Title);
        Assert.Equal("English", result.Language);
        Assert.Equal(1_572_864, result.Size);
        Assert.Equal("25 Dec 2010", result.PublishedDate);
        Assert.Equal("MP3 64 kbps", result.Quality);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task SearchAsync_DiscardsOnlyThePageExceedingTheNestingLimit(bool searchPage)
    {
        // Given
        static string Nested(string html) => string.Concat(Enumerable.Repeat("<div>", 257)) +
            html + string.Concat(Enumerable.Repeat("</div>", 257));
        _mirror.AddPage(@"\?s=", searchPage ? Nested(Post()) : Post("/nested") + Post());
        _mirror.AddPage("/nested$", Nested(Details()));
        _mirror.AddPage("/detail$", Details());

        // When
        var results = await Provider.SearchAsync(CreateIndexer(), "book");

        // Then
        if (searchPage)
            Assert.Empty(results);
        else
            Assert.Equal(Mirror + "/detail", Assert.Single(results).ResultUrl);
        Assert.Equal(searchPage ? 1 : 3, _mirror.GetCallCount());
    }

    [Fact]
    public async Task SearchAsync_HandlesLongSpacingAndIncompleteMetadataWithoutLosingTheResult()
    {
        // Given
        var language = "English" + new string(' ', 8192) + "edition";
        var unfinished = string.Concat(Enumerable.Repeat("Format:<span", 64));
        _mirror.AddPage(@"\?s=", $"""
            <div class="post">
              <div class="postTitle"><h2><a href="/detail">Fixture book</a></h2></div>
              <div class="postInfo">Language: {language} Keywords: Fiction</div>
              <div class="postContent"><p style="text-align:left">
                Bitrate: <span>64 kbps</span><br />
                File Size: <span>1.5</span> MB<br />
                Posted: January 1<br />
                {unfinished}
              </p></div>
            </div>
            """);
        _mirror.AddPage("/detail$", Details());

        // When
        var result = Assert.Single(await Provider.SearchAsync(CreateIndexer(), "book"));

        // Then
        Assert.Equal("English edition", result.Language);
        Assert.Empty(result.Format);
        Assert.Equal("64 kbps", result.Quality);
        Assert.Equal(1_572_864, result.Size);
        Assert.Equal("January 1", result.PublishedDate);
        Assert.Equal(2, _mirror.GetCallCount());
    }

    [Fact]
    public async Task SearchAsync_DeduplicatesEquivalentHashesAndKeepsStableIdsAcrossMirrors()
    {
        // Given
        const string hex = "abcdef1234567890abcdef1234567890abcdef12";
        _mirror.AddPage(@"\?s=first$", Post("/hex") + Post("/base32") + Post("/distinct"));
        _mirror.AddPage(@"\?s=second$", Post("/base32"));
        _mirror.AddPage("/hex$", Details(hex.ToUpperInvariant()));
        _mirror.AddPage("/base32$", Details("vpg66erukz4jbk6n54jdivtyscv433ys"));
        _mirror.AddPage("/distinct$", Details());

        // When
        var results = await Provider.SearchAsync(CreateIndexer(), "first");
        var repeated = Assert.Single(await Provider.SearchAsync(CreateIndexer("https://second.example.test"), "second"));

        // Then
        Assert.Equal(2, results.Count);
        var first = SearchResultConverters.ToSearchResult(results[0]);
        Assert.False(string.IsNullOrWhiteSpace(first.Id));
        Assert.DoesNotContain(hex, first.Id, StringComparison.OrdinalIgnoreCase);
        Assert.Equal(first.Id, SearchResultConverters.ToSearchResult(repeated).Id);
        Assert.NotEqual(first.Id, results[1].Id);
    }

    [Fact]
    public async Task SearchAsync_OnlyIncludesValidLabeledTrackersInDownloadCandidate()
    {
        // Given
        _mirror.AddPage(@"\?s=", Post());
        _mirror.AddPage("/detail$", Details(rows: """
            <tr><td>Website:</td><td>https://unrelated.example.test/</td></tr>
            <tr><td>Other Tracker:</td><td>https://other.example.test/</td></tr>
            <tr><td>Tracker:</td><td>https://broken.example.test/a bad path</td></tr>
            <tr><td>Tracker:</td><td>https://user@tracker.example.test/announce</td></tr>
            <tr><td>Tracker:</td><td>https://tracker.example.test/announce#fragment</td></tr>
            <tr><td>Tracker:</td><td>udp://tracker.example.test</td></tr>
            <tr><td>Tracker:</td><td>udp://127.0.0.1:6969</td></tr>
            <tr><td>Tracker:</td><td>http://localhost/announce</td></tr>
            <tr><td>Tracker:</td><td>https://tracker.example.test/announce?a=1&amp;b=2</td></tr>
            <tr><td>Tracker:</td><td>https://TRACKER.example.test/announce?a=1&amp;b=2</td></tr>
            <tr><td>Tracker 2:</td><td>udp://tracker.example.test:6969/announce</td></tr>
            """));

        // When
        var result = Assert.Single(await Provider.SearchAsync(CreateIndexer(), "book"));
        var candidate = TrustedDownloadCandidateFactory.Create(SearchResultConverters.ToSearchResult(result));

        // Then
        var magnet = Assert.Single(candidate.SourceDescriptor.Locators, source => source.Kind == DownloadSourceLocatorKind.Magnet);
        Assert.Equal($"magnet:?xt=urn:btih:{Hash}" +
            "&tr=" + Uri.EscapeDataString("https://tracker.example.test/announce?a=1&b=2") +
            "&tr=" + Uri.EscapeDataString("udp://tracker.example.test:6969/announce"), magnet.Value);
        Assert.Equal(2, _mirror.GetCallCount());
    }

    [Fact]
    public async Task SearchAsync_BoundsTheNumberAndLengthOfTrackerValues()
    {
        // Given
        var rows = $"<tr><td>Tracker:</td><td>https://oversized.example.test/{new string('a', 1024)}</td></tr>" +
            string.Concat(Enumerable.Range(1, 25).Select(i =>
                $"<tr><td>Tracker:</td><td>http://tracker{i}.example.test/announce</td></tr>"));
        _mirror.AddPage(@"\?s=", Post());
        _mirror.AddPage("/detail$", Details(rows: rows));

        // When
        var result = Assert.Single(await Provider.SearchAsync(CreateIndexer(), "book"));

        // Then
        Assert.Equal(Enumerable.Range(1, 10).Select(i => $"http://tracker{i}.example.test/announce"),
            result.MagnetLink!.Split("&tr=").Skip(1).Select(Uri.UnescapeDataString));
    }

    [Fact]
    public async Task SearchAsync_ResolvesDecodedRelativeLinksAgainstFinalPageOnConfiguredMirror()
    {
        // Given
        const string origin = "http://127.0.0.1:8181";
        var indexer = CreateIndexer(origin + "/catalog%20books");
        _mirror.AddRedirect(@"\?s=", "/catalog/search");
        _mirror.AddPage("/catalog/search$", Post("book?id=1&amp;edition=2"));
        _mirror.AddRedirect(@"/catalog/book\?", origin + "/canonical");
        _mirror.AddPage("/canonical$", Details(Hash.ToUpperInvariant()));

        // When
        var result = Assert.Single(await Provider.SearchAsync(indexer, "A Book"));

        // Then
        Assert.Equal(new[]
        {
            origin + "/catalog%20books/?s=a+book",
            origin + "/catalog/search",
            origin + "/catalog/book?id=1&edition=2",
            origin + "/canonical"
        }, _mirror.RequestHistory.Select(r => r.RequestUri.AbsoluteUri));
        Assert.Equal(origin + "/catalog/book?id=1&edition=2", result.ResultUrl);
        Assert.Equal("Fixture book", result.Title);
        Assert.Equal("Torrent", result.DownloadType);
        Assert.Equal(indexer.Id, result.IndexerId);
        Assert.Equal("AudioBookBay", result.IndexerImplementation);
        Assert.StartsWith($"magnet:?xt=urn:btih:{Hash}&", result.MagnetLink);
    }

    [Fact]
    public async Task SearchAsync_SkipsOffMirrorLinksBeforeMakingAnyDetailRequest()
    {
        // Given
        string[] blocked =
        [
            "http://127.0.0.1:8081/private",
            "//other.example.test/book",
            "&#47;&#47;other.example.test/book",
            "https://mirror.example.test.other.example.test/book",
            "https://mirror.example.test:444/book",
            "http://mirror.example.test:443/book",
            "https://user@mirror.example.test/book",
            "https://mirror.example.test@other.example.test/book",
            "file:///private"
        ];
        _mirror.AddPage(@"\?s=", string.Concat(blocked.Select(Post)) + Post("https://MIRROR.example.test:443/allowed"));
        _mirror.AddPage("/allowed$", Details());

        // When
        var result = Assert.Single(await Provider.SearchAsync(CreateIndexer("mirror.example.test"), "book"));

        // Then
        Assert.Equal(Mirror + "/allowed", result.ResultUrl);
        Assert.Equal(2, _mirror.GetCallCount());
        Assert.All(_mirror.RequestHistory, request => Assert.Equal(Mirror, request.RequestUri.GetLeftPart(UriPartial.Authority)));
    }

    [Theory]
    [InlineData("file:///private")]
    [InlineData("ftp://mirror.example.test")]
    [InlineData("https://user:secret@mirror.example.test")]
    [InlineData("https://")]
    [InlineData("https:/mirror.example.test")]
    [InlineData("bad host")]
    public async Task SearchAsync_RejectsInvalidMirrorBeforeSending(string url)
    {
        // Given
        var indexer = CreateIndexer(url);

        // When
        var results = await Provider.SearchAsync(indexer, "book");

        // Then
        Assert.Empty(results);
        Assert.Empty(_mirror.RequestHistory);
    }

    [Theory]
    [InlineData(true, "http://127.0.0.1:8181/private")]
    [InlineData(false, "//other.example.test/private")]
    [InlineData(false, "http://mirror.example.test:443/private")]
    [InlineData(false, "https://mirror.example.test:8443/private")]
    [InlineData(false, "https://user@mirror.example.test/private")]
    public async Task SearchAsync_ValidatesEveryRedirectBeforeFollowing(bool duringSearch, string destination)
    {
        // Given
        if (!duringSearch)
            _mirror.AddPage(@"\?s=", Post());
        _mirror.AddRedirect(duringSearch ? @"\?s=" : "/detail$", "/intermediate");
        _mirror.AddRedirect("/intermediate$", destination);
        _mirror.AddPage("/private$", Details());

        // When
        var results = await Provider.SearchAsync(CreateIndexer(), "book");

        // Then
        Assert.Empty(results);
        Assert.Equal(duringSearch ? 2 : 3, _mirror.GetCallCount());
        Assert.Equal(Mirror + "/intermediate", _mirror.RequestHistory.Last().RequestUri.AbsoluteUri);
    }

    [Fact]
    public async Task SearchAsync_StopsAtRedirectLimit()
    {
        // Given
        _mirror.AddRedirect(".*", "/loop");

        // When
        var results = await Provider.SearchAsync(CreateIndexer(), "book");

        // Then
        Assert.Empty(results);
        Assert.Equal(6, _mirror.GetCallCount());
    }

    [Theory]
    [InlineData(null)]
    [InlineData("no hash")]
    [InlineData("00000000000000000000000000000000")]
    [InlineData("0123456789abcdef0123456789abcdef0123456g")]
    [InlineData(Hash + "&amp;dn=untrusted")]
    public async Task SearchAsync_RejectsMalformedHashesAndLimitsThirtyPostsToFifteenAttempts(string? hash)
    {
        // Given
        _mirror.AddPage(@"\?s=", string.Concat(Enumerable.Range(1, 30).Select(i => Post($"/book/{i}"))));
        _mirror.AddPage("/book/", hash == null ? "<p>No details</p>" : Details(hash));

        // When
        var results = await Provider.SearchAsync(CreateIndexer(), "book");

        // Then
        Assert.Empty(results);
        Assert.Equal(Enumerable.Range(1, 15).Select(i => $"/book/{i}"),
            _mirror.RequestHistory.Skip(1).Select(r => r.RequestUri.AbsolutePath));
    }

    [Fact]
    public async Task SearchAsync_ChargesFailuresAndRedirectsToTheSamePerSearchDetailBudget()
    {
        // Given
        _mirror.AddPage(@"\?s=", string.Concat(Enumerable.Repeat(Post(), 30)));
        _mirror.AddRedirect("/detail$", "/unavailable");
        _mirror.AddRoute("/unavailable$", (_, _) => throw new HttpRequestException("Synthetic failure"));

        // When
        var provider = Provider;
        var first = await Assert.ThrowsAsync<HttpRequestException>(() => provider.SearchAsync(CreateIndexer(), "first"));
        var second = await Assert.ThrowsAsync<HttpRequestException>(() => provider.SearchAsync(CreateIndexer(), "second"));

        // Then
        Assert.DoesNotContain("Synthetic failure", first.Message);
        Assert.DoesNotContain("Synthetic failure", second.Message);
        Assert.Equal(32, _mirror.GetCallCount());
        Assert.Equal("/?s=second", _mirror.RequestHistory[16].RequestUri.PathAndQuery);
    }

    [Fact]
    public async Task SearchAsync_PreservesValidResultsBetweenOversizedAndFailedDetailRequests()
    {
        // Given
        _mirror.AddPage(@"\?s=", Post("/oversized") + Post("/valid") + Post("/failed"));
        _mirror.AddRoute("/oversized$", (_, _) => Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK)
        {
            Content = new StringContent(Details()) { Headers = { ContentLength = 4 * 1024 * 1024 + 1 } }
        }));
        _mirror.AddPage("/valid$", Details());
        _mirror.AddRoute("/failed$", (_, _) => Task.FromResult(new HttpResponseMessage(HttpStatusCode.ServiceUnavailable)));

        // When
        var result = Assert.Single(await Provider.SearchAsync(CreateIndexer(), "book"));

        // Then
        Assert.Equal(Mirror + "/valid", result.ResultUrl);
        Assert.Equal(4, _mirror.GetCallCount());
    }

    [Theory]
    [InlineData(true, true)]
    [InlineData(false, true)]
    [InlineData(true, false)]
    [InlineData(false, false)]
    public async Task SearchWorkflow_StopsAtDeadlineAndReturnsCompletedResults(bool manual, bool hasResult)
    {
        // Given
        var clock = new SearchClock();
        Init(services => services.WithSingleton<TimeProvider>(clock));
        var indexer = await _indexerRepository.AddAsync(CreateIndexer());
        var workflow = _provider.GetRequiredService<IndexerSearchWorkflow>();
        _mirror.AddPage(@"\?s=", (hasResult ? Post() : "") + Post("/slow") + Post("/never"));
        _mirror.AddPage("/detail$", Details());
        _mirror.AddRoute("/slow$", (_, token) =>
        {
            clock.Expire();
            return Task.FromCanceled<HttpResponseMessage>(token);
        });

        // When
        var results = manual
            ? await workflow.SearchIndexerResultsAsync(indexer.Id.ToString(), "book")
            : await workflow.SearchIndexersAsync("book");

        // Then
        if (hasResult)
            Assert.Equal(Hash, ReleaseIdentity.TorrentHashFrom(Assert.Single(results).MagnetLink));
        else
            Assert.Empty(results);
        Assert.Equal(hasResult ? 3 : 2, _mirror.GetCallCount());
        Assert.Equal("/slow", _mirror.RequestHistory.Last().RequestUri.AbsolutePath);
    }

    [Fact]
    public async Task SearchAsync_PropagatesCancellationUnrelatedToProviderDeadline()
    {
        // Given
        _mirror.AddPage(@"\?s=", Post() + Post("/canceled"));
        _mirror.AddPage("/detail$", Details());
        _mirror.AddRoute("/canceled$", (_, _) => throw new OperationCanceledException());

        // When / Then
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => Provider.SearchAsync(CreateIndexer(), "book"));
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task SearchAsync_ObservesDeadlineEvenWhenTheBodyReadFinishesNormally(bool searchPage)
    {
        // Given
        var clock = new SearchClock();
        Init(services => services.WithSingleton<TimeProvider>(clock));
        if (!searchPage)
            _mirror.AddPage(@"\?s=", Post());
        _mirror.AddRoute(searchPage ? @"\?s=" : "/detail$", (_, _) =>
            Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = new ExpiringContent(_ => clock.Expire())
            }));

        // When
        await Assert.ThrowsAsync<TimeoutException>(() => Provider.SearchAsync(CreateIndexer(), "book"));

        // Then
        Assert.Equal(searchPage ? 1 : 2, _mirror.GetCallCount());
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task SearchAsync_UsesOneDeadlineForRequestsAndResponseBodies(bool expireDuringRead)
    {
        // Given
        var clock = new SearchClock();
        _services.Configure<ExternalRequestOptions>(options => options.TimeoutSeconds = 7);
        Init(services => services.WithSingleton<TimeProvider>(clock));
        _mirror.AddPage(@"\?s=", Post() + Post("/never"));
        _mirror.AddRedirect("/detail$", "/slow");
        var cancellationObserved = false;
        void Expire(CancellationToken token)
        {
            clock.Expire();
            cancellationObserved = token.IsCancellationRequested;
            token.ThrowIfCancellationRequested();
        }
        _mirror.AddRoute("/slow$", (_, token) =>
        {
            if (!expireDuringRead)
                Expire(token);
            return Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = expireDuringRead ? new ExpiringContent(Expire) : new StringContent(Details())
            });
        });

        // When
        await Assert.ThrowsAsync<TimeoutException>(() => Provider.SearchAsync(CreateIndexer(), "book"));

        // Then
        Assert.Equal(TimeSpan.FromSeconds(7), Assert.Single(clock.Deadlines));
        Assert.True(cancellationObserved);
        Assert.Equal(3, _mirror.GetCallCount());
    }

    private sealed class ExpiringContent(Action<CancellationToken> onRead) : HttpContent
    {
        protected override Task SerializeToStreamAsync(Stream stream, TransportContext? context, CancellationToken token)
        {
            onRead(token);
            return Task.CompletedTask;
        }

        protected override Task SerializeToStreamAsync(Stream stream, TransportContext? context) =>
            throw new InvalidOperationException("Missing cancellation token.");

        protected override bool TryComputeLength(out long length)
        {
            length = 0;
            return false;
        }
    }
}
