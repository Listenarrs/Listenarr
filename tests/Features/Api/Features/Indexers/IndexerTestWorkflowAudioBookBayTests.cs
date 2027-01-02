using System.Net;
using Listenarr.Tests.Builders;
using Listenarr.Tests.Common;
using Listenarr.Tests.Mocks.Trackers;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Mvc;
using static Listenarr.Tests.Mocks.Trackers.AudioBookBayApiMock;

namespace Listenarr.Tests.Features.Api.Features.Indexers;

[Trait("Name", "IndexerTestWorkflowAudioBookBayTests")]
[Trait("Category", "IndexerTestWorkflow")]
public sealed class IndexerTestWorkflowAudioBookBayTests : BaseTests
{
    private readonly AudioBookBayApiMock _mirror = new();

    public IndexerTestWorkflowAudioBookBayTests()
    {
        _mirror.Register(_services);
        Init();
    }

    [Fact]
    public async Task TestDraft_NormalizesOnlyTheDraftAndDoesNotSaveIt()
    {
        // Given
        var draft = CreateInput();
        draft.Url = Mirror + "/books/";
        _mirror.AddPage(@"/books/\?s=", Post("detail"));
        _mirror.AddPage("/books/detail$", Details());
        var controller = ActivatorUtilities.CreateInstance<IndexersController>(_provider);

        // When
        var response = await controller.TestDraft(draft);

        // Then
        Assert.IsType<OkObjectResult>(response);
        AssertMirrorSettings(draft, Mirror + "/books/");
        Assert.Equal(new[] { "/books/?s=harry+potter", "/books/detail" },
            _mirror.RequestHistory.Select(call => call.RequestUri.PathAndQuery));
        Assert.Empty(await _indexerRepository.GetAllAsync());
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task Save_NormalizesAudioBookBayForBothTestAndNormalSearch(bool update)
    {
        // Given
        Init(services => services.WithSingleton<IDataProtectionProvider>(new EphemeralDataProtectionProvider()));
        var input = CreateInput();
        input.Url = update ? Mirror + "/library/books/" : Mirror + "/library/books";
        var controller = ActivatorUtilities.CreateInstance<IndexersController>(_provider);
        var search = ActivatorUtilities.CreateInstance<SearchController>(_provider);
        _mirror.AddPage(@"/library/books/\?s=", Post("detail"));
        _mirror.AddPage("/library/books/detail$", Details());

        // When
        if (update)
        {
            var existing = await _indexerRepository.AddAsync(CreateInput("Newznab"));
            Assert.IsType<OkObjectResult>(await controller.Update(existing.Id, input));
        }
        else
        {
            Assert.IsType<CreatedAtActionResult>(await controller.Create(input));
        }
        var saved = Assert.Single(await _indexerRepository.GetAllAsync());
        var test = await controller.Test(saved.Id);
        var results = await _provider.GetRequiredService<ISearchService>().SearchIndexersAsync("book");
        var manualResponse = await search.SearchByApi(saved.Id.ToString(), "book");

        // Then
        Assert.IsType<OkObjectResult>(test);
        AssertMirrorSettings(saved, input.Url);
        var result = Assert.Single(results);
        Assert.Equal(saved.Id, result.IndexerId);
        var ok = Assert.IsType<OkObjectResult>(manualResponse.Result);
        var manual = Assert.Single(Assert.IsType<List<SearchResult>>(ok.Value));
        Assert.Equal(result.Id, manual.Id);
        Assert.Empty(manual.MagnetLink);
        var candidate = _provider.GetRequiredService<IDownloadReferenceService>().Read(manual.DownloadReference!);
        Assert.Equal(ReleaseIdentity.For(Hash, null, null, null), candidate.ReleaseIdentifier);
        Assert.Equal(result.MagnetLink,
            Assert.Single(candidate.SourceDescriptor.Locators, source => source.Kind == DownloadSourceLocatorKind.Magnet).Value);
        Assert.Equal(new[]
        {
            "/library/books/?s=harry+potter", "/library/books/detail",
            "/library/books/?s=book", "/library/books/detail",
            "/library/books/?s=book", "/library/books/detail"
        }, _mirror.RequestHistory.Select(call => call.RequestUri.PathAndQuery));
    }

    [Fact]
    public async Task Save_PreservesSettingsForOtherImplementations()
    {
        // Given
        var input = CreateInput("Newznab");
        var controller = ActivatorUtilities.CreateInstance<IndexersController>(_provider);

        // When
        await controller.Create(input);
        var created = Assert.Single(await _indexerRepository.GetAllAsync());
        await controller.Update(created.Id, CreateInput("Newznab"));
        var updated = Assert.Single(await _indexerRepository.GetAllAsync());

        // Then
        Assert.All(new[] { created, updated }, indexer =>
        {
            Assert.Equal("Newznab", indexer.Implementation);
            Assert.Equal("Usenet", indexer.Type);
            Assert.True(indexer.EnableRss);
            Assert.Equal("3030", indexer.Categories);
            Assert.Equal("fixture", indexer.ApiKey);
            Assert.Equal("""{"filter":"original"}""", indexer.AdditionalSettings);
        });
    }

    private static Indexer CreateInput(string implementation = "  aUdIoBookBay  ")
    {
        var indexer = new IndexerBuilder().WithName("Test indexer").WithUrl(Mirror)
            .WithImplementation(implementation).WithType("Usenet").WithApiKey("fixture")
            .WithSetting("filter", "original").Build();
        indexer.Categories = "3030";
        return indexer;
    }

    private static void AssertMirrorSettings(Indexer indexer, string url)
    {
        Assert.Equal(url, indexer.Url);
        Assert.Equal("AudioBookBay", indexer.Implementation);
        Assert.Equal("Torrent", indexer.Type);
        Assert.False(indexer.EnableRss);
        Assert.Empty(indexer.Categories!);
        Assert.Empty(indexer.ApiKey!);
        Assert.Equal("{}", indexer.AdditionalSettings);
    }

    [Fact]
    public async Task Test_SearchesConfiguredMirrorUntilFirstUsableResultAndSavesSuccess()
    {
        // Given
        const string origin = "http://127.0.0.1:8091";
        var indexer = CreateIndexer(origin);
        indexer.LastTestError = "Previous failure";
        await _indexerRepository.AddAsync(indexer);
        _mirror.AddPage(@"\?s=", Post("/invalid") + Post("/valid") + Post("/unneeded"));
        _mirror.AddPage("/invalid$", Details("invalid"));
        _mirror.AddPage("/valid$", Details());
        var controller = ActivatorUtilities.CreateInstance<IndexersController>(_provider);

        // When
        var response = await controller.Test(indexer.Id);

        // Then
        Assert.IsType<OkObjectResult>(response);
        Assert.Equal(new[] { origin + "/?s=harry+potter", origin + "/invalid", origin + "/valid" },
            _mirror.RequestHistory.Select(r => r.RequestUri.AbsoluteUri));
        var saved = Assert.Single(await _indexerRepository.GetAllAsync());
        Assert.True(saved.LastTestSuccessful);
        Assert.NotNull(saved.LastTestedAt);
        Assert.Null(saved.LastTestError);
    }

    [Theory]
    [InlineData("<p>No results</p>")]
    [InlineData("<form method='post'>Login</form>")]
    [InlineData(null)]
    public async Task Test_SavesNoUsableResultsForEmptyPageLoginOrInvalidHash(string? searchPage)
    {
        // Given
        var indexer = await _indexerRepository.AddAsync(CreateIndexer());
        _mirror.AddPage(@"\?s=", searchPage ?? Post());
        _mirror.AddPage("/detail$", Details("invalid-hash"));
        var controller = ActivatorUtilities.CreateInstance<IndexersController>(_provider);

        // When
        var response = await controller.Test(indexer.Id);

        // Then
        Assert.IsType<BadRequestObjectResult>(response);
        Assert.Equal(searchPage == null ? 2 : 1, _mirror.GetCallCount());
        var saved = Assert.Single(await _indexerRepository.GetAllAsync());
        Assert.False(saved.LastTestSuccessful);
        Assert.NotNull(saved.LastTestedAt);
        Assert.Contains("no usable results", saved.LastTestError);
    }

    [Fact]
    public async Task TestDraft_UsesSuppliedMirrorWithoutUpdatingStoredStatus()
    {
        // Given
        var stored = await _indexerRepository.AddAsync(CreateIndexer());
        var draft = CreateIndexer("ftp://unsupported.example.test");
        draft.Id = stored.Id;
        var controller = ActivatorUtilities.CreateInstance<IndexersController>(_provider);

        // When
        var response = await controller.TestDraft(draft);

        // Then
        Assert.IsType<BadRequestObjectResult>(response);
        Assert.False(draft.LastTestSuccessful);
        Assert.Empty(_mirror.RequestHistory);
        var saved = Assert.Single(await _indexerRepository.GetAllAsync());
        Assert.Null(saved.LastTestedAt);
        Assert.Null(saved.LastTestSuccessful);
        Assert.Equal(Mirror, saved.Url);
    }

    [Fact]
    public async Task TestAudioBookBayAsync_ReportsProviderTimeoutWithoutEchoingRemoteData()
    {
        // Given
        var clock = new SearchClock();
        Init(services => services.WithSingleton<TimeProvider>(clock));
        _mirror.AddRoute(@"\?s=", (_, token) =>
        {
            clock.Expire();
            throw new OperationCanceledException("private-response", token);
        });
        var indexer = await _indexerRepository.AddAsync(CreateIndexer());
        var workflow = _provider.GetRequiredService<IndexerTestWorkflow>();

        // When
        var result = await workflow.TestAudioBookBayAsync(indexer, persist: true);

        // Then
        Assert.False(result.Succeeded);
        Assert.Contains("timed out", result.Message);
        var saved = Assert.Single(await _indexerRepository.GetAllAsync());
        Assert.False(saved.LastTestSuccessful);
        Assert.DoesNotContain("private-response", saved.LastTestError);
    }

    [Theory]
    [InlineData(true, true)]
    [InlineData(false, true)]
    [InlineData(true, false)]
    [InlineData(false, false)]
    public async Task TestAudioBookBayAsync_SavesSanitizedRequestFailures(bool search, bool hasStatus)
    {
        // Given
        var indexer = await _indexerRepository.AddAsync(CreateIndexer());
        if (!search)
            _mirror.AddPage(@"\?s=", Post());
        _mirror.AddRoute(search ? @"\?s=" : "/detail$", (_, _) =>
            hasStatus
                ? Task.FromResult(new HttpResponseMessage(HttpStatusCode.ServiceUnavailable)
                {
                    ReasonPhrase = "private-response",
                    Content = new StringContent("private-response")
                })
                : throw new HttpRequestException("private-response"));
        var workflow = _provider.GetRequiredService<IndexerTestWorkflow>();

        // When
        var result = await workflow.TestAudioBookBayAsync(indexer, persist: true);

        // Then
        Assert.False(result.Succeeded);
        Assert.Contains("request failed", result.Message);
        if (hasStatus)
            Assert.Contains("HTTP 503", result.Message);
        Assert.DoesNotContain("private-response", result.Message);
        var saved = Assert.Single(await _indexerRepository.GetAllAsync());
        Assert.False(saved.LastTestSuccessful);
        Assert.Equal(result.Message, saved.LastTestError);
        Assert.Equal(search ? 1 : 2, _mirror.GetCallCount());
    }

    [Fact]
    public async Task TestAudioBookBayAsync_PropagatesUnrelatedCancellationWithoutSavingATimeout()
    {
        // Given
        var indexer = await _indexerRepository.AddAsync(CreateIndexer());
        _mirror.AddRoute(@"\?s=", (_, _) => throw new OperationCanceledException());
        var workflow = _provider.GetRequiredService<IndexerTestWorkflow>();

        // When
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => workflow.TestAudioBookBayAsync(indexer, persist: true));

        // Then
        Assert.Null(Assert.Single(await _indexerRepository.GetAllAsync()).LastTestedAt);
    }

    [Fact]
    public async Task TestAudioBookBayAsync_MissingProviderFailsWithoutFallingBackToGenericTest()
    {
        // Given
        Init(services => services.Without<IIndexerSearchProvider>());
        var workflow = _provider.GetRequiredService<IndexerTestWorkflow>();

        // When
        var result = await workflow.TestAudioBookBayAsync(CreateIndexer(), persist: false);

        // Then
        Assert.False(result.Succeeded);
        Assert.Contains("unavailable", result.Message);
        Assert.Empty(_mirror.RequestHistory);
    }

    [Theory]
    [InlineData("https://mirror.example.test/?xt=urn:btih:" + Hash)]
    [InlineData("magnet:?xt=urn:btih:invalid")]
    public async Task TestAudioBookBayAsync_RejectsUnusableMagnetEvenIfProviderReturnsAResult(string magnet)
    {
        // Given
        var indexer = CreateIndexer();
        var provider = new Mock<IIndexerSearchProvider>();
        provider.SetupGet(p => p.IndexerType).Returns("AudioBookBay");
        provider.Setup(p => p.SearchAsync(indexer, It.IsAny<string>(), null, It.IsAny<SearchRequest>()))
            .ReturnsAsync([new IndexerSearchResult { Title = "Fixture book", MagnetLink = magnet }]);
        Init(services => services.WithSingleton(provider.Object));
        var workflow = _provider.GetRequiredService<IndexerTestWorkflow>();

        // When
        var result = await workflow.TestAudioBookBayAsync(indexer, persist: false);

        // Then
        Assert.False(result.Succeeded);
        Assert.Contains("no usable results", result.Message);
        Assert.False(indexer.LastTestSuccessful);
    }
}
