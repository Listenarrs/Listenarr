using Listenarr.Tests.Builders;
using Listenarr.Tests.Common;
using Listenarr.Domain.Downloads.Exceptions;
using System.Net;
using System.Reflection;
using System.Text;
using System.Text.Json;

namespace Listenarr.Tests.Features.Application.Security.Redaction;

[Trait("Name", "CredentialLoggingRegressionTests")]
[Trait("Category", "Security")]
public sealed class CredentialLoggingRegressionTests : BaseTests
{
    // These sentinels are supplied only through inputs/settings. No environment values are set,
    // cleared or consulted by the tests as a prerequisite for protecting the credentials.
    private const string Key = "settings-only-key+/=";
    private const string Capability = "unregistered-capability-token";

    private static HttpClient CreateClient(Func<HttpRequestMessage, Task<HttpResponseMessage>> respond)
    {
        return new HttpClient(new Listenarr.Tests.Mocks.DownloadClients.CredentialResponseApiMock(respond));
    }

    [Theory]
    [InlineData(null, "ok")]
    [InlineData("https://listenarr.example.com", "ok")]
    [InlineData(null, "error")]
    [InlineData("https://listenarr.example.com", "disconnect")]
    public async Task Attachment_DiagnosticsOmitSignedUrlAndRawException(string? baseUrl, string outcome)
    {
        var logs = new CredentialLogRecorder<NotificationService>();
        var imageUrl = "https://" + Capability + ".covers.example.com/private/" + Capability + "?signature=" + Key;
        string? sent = null;
        using var response = new HttpResponseMessage(outcome == "error" ? HttpStatusCode.BadRequest : HttpStatusCode.OK)
        { Content = new ByteArrayContent(Encoding.UTF8.GetBytes(Capability)) };
        using var http = CreateClient(request =>
        {
            sent = request.RequestUri!.OriginalString;
            if (outcome == "disconnect") throw new HttpRequestException(imageUrl, new Exception(Key));
            return Task.FromResult(response);
        });
        var (payload, attachment) = await NotificationPayloadBuilder.CreateDiscordPayloadWithAttachmentAsync(
            "test", new { title = "audit", imageUrl }, baseUrl, http,
            logInfo: logs.Lines.Add, logDebug: (ex, message) => logs.Lines.Add(message + ex));
        Assert.Equal(imageUrl, sent);
        Assert.NotNull(payload);
        if (outcome == "ok") Assert.Equal(Capability, Encoding.UTF8.GetString(Assert.IsType<NotificationPayloadBuilder.AttachmentInfo>(attachment).ImageData));
        if (outcome == "error") Assert.Contains(logs.Lines, line => line.Contains("HTTP 400", StringComparison.Ordinal));
        if (outcome == "disconnect") Assert.Contains(logs.Lines, line => line.Contains("HttpRequestException", StringComparison.Ordinal));
        logs.AssertNoCredentials(Key, Capability);
    }

    [Fact]
    public void MyAnonamouse_ParsingAndTorrentPreparationKeepCredentialsOutOfLogs()
    {
        var logs = new CredentialLogRecorder<MyAnonamouseTorrentPreparationService>();
        var indexer = new IndexerBuilder().WithUrl("https://tracker.example.com").WithName("audit")
            .WithSetting("mam_id", Capability).Build();
        var json = JsonSerializer.Serialize(new { data = new[] { new { id = 1, title = "audit", dl = Key } } });
        var results = MyAnonamouseResponseParser.Parse(json, indexer, logs);
        Assert.Contains(Capability, Assert.Single(results).TorrentUrl);
        var announce = "https://tracker.example.com/announce?passkey=" + Uri.EscapeDataString(Key);
        var bytes = Encoding.UTF8.GetBytes("d8:announce" + announce.Length + ":" + announce + "4:infod4:name1:x6:lengthi1eee");
        var service = new MyAnonamouseTorrentPreparationService(null!, null!, null!, logs);
        var rewritten = (byte[])typeof(MyAnonamouseTorrentPreparationService).GetMethod("RewriteTrackerHosts", BindingFlags.Instance | BindingFlags.NonPublic)!
            .Invoke(service, ["audit", bytes, new Uri("https://tracker.example.com/torrent"), new Uri("https://tracker.example.com")])!;
        Assert.Equal(bytes, rewritten);
        var prepared = (byte[])typeof(MyAnonamouseTorrentPreparationService).GetMethod("AppendMamIdToAnnounces", BindingFlags.Instance | BindingFlags.NonPublic)!
            .Invoke(service, ["audit", bytes, Capability])!;
        Assert.Contains(Capability, Encoding.UTF8.GetString(prepared));
        logs.AssertNoCredentials(Key, Capability);
    }

    [Theory]
    [InlineData("valid")]
    [InlineData("malformed")]
    [InlineData("status-error")]
    public async Task Torznab_OmitsEncodedRequestKeyAndResponseContent(string outcome)
    {
        var logs = new CredentialLogRecorder<TorznabNewznabSearchProvider>();
        var content = outcome == "valid"
            ? "<rss><channel><item><title>audit</title><guid>1</guid><enclosure url=\"https://tracker.example.com/get?passkey=" + Capability + "\" length=\"1\" type=\"application/x-bittorrent\"/></item></channel></rss>"
            : "<rss><channel><private>" + Capability + "</private><";
        string? requestUrl = null;
        using var response = new HttpResponseMessage(outcome == "status-error" ? HttpStatusCode.BadRequest : HttpStatusCode.OK)
        { Content = new StringContent(content) };
        using var http = CreateClient(request =>
        {
            requestUrl = request.RequestUri!.AbsoluteUri;
            return Task.FromResult(response);
        });
        var indexer = new IndexerBuilder().WithName("audit").WithType("Torrent").WithImplementation("Torznab")
            .WithUrl("https://indexer.example.com").WithApiKey(Key).Build();
        var results = await new TorznabNewznabSearchProvider(http, logs).SearchAsync(indexer, "audit");
        Assert.Contains(Uri.EscapeDataString(Key), requestUrl);
        if (outcome == "valid") Assert.Contains(Capability, Assert.Single(results).TorrentUrl);
        else Assert.Empty(results);
        logs.AssertNoCredentials(Key, Capability);
    }

    [Theory]
    [InlineData("")]
    [InlineData("upstream response includes unregistered-capability-token")]
    public async Task Nzbget_OmitsBodyAndCredentialBearingException(string content)
    {
        var logs = new CredentialLogRecorder<NotificationService>();
        string? sent = null;
        using var response = new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent(content) };
        using var http = CreateClient(request =>
        {
            sent = request.RequestUri!.OriginalString;
            return Task.FromResult(response);
        });
        var factory = new Mock<IHttpClientFactory>();
        factory.Setup(f => f.CreateClient(It.IsAny<string>())).Returns(http);
        var url = "https://indexer.example.com/" + Capability + "?apikey=" + Uri.EscapeDataString(Key);
        var downloader = new NzbgetNzbDownloader(factory.Object, "audit", logs);
        if (content.Length == 0)
        {
            var failure = await Assert.ThrowsAsync<InvalidOperationException>(() => downloader.DownloadAsync(url, Key, CancellationToken.None));
            Assert.DoesNotContain(Capability, failure.ToString());
            Assert.DoesNotContain(Uri.EscapeDataString(Key), failure.ToString());
        }
        else Assert.Equal(content, Encoding.UTF8.GetString(await downloader.DownloadAsync(url, Key, CancellationToken.None)));
        Assert.Equal(url, sent);
        logs.AssertNoCredentials(Key, Capability);
    }

    [Theory]
    [InlineData("ok")]
    [InlineData("status-error")]
    [InlineData("non-json")]
    [InlineData("malformed")]
    public async Task Transmission_OmitsRpcPayloadResponseAndErrorDetails(string outcome)
    {
        var logs = new CredentialLogRecorder<NotificationService>();
        var body = outcome == "malformed" ? "{\"" + Capability + "\":[}" : outcome == "non-json" ? Capability : JsonSerializer.Serialize(new { result = "success", arguments = new { secret = Capability } });
        string? sent = null;
        using var response = new HttpResponseMessage(outcome == "status-error" ? HttpStatusCode.BadRequest : HttpStatusCode.OK)
        { Content = new StringContent(body) };
        using var http = CreateClient(async request =>
        {
            sent = await request.Content!.ReadAsStringAsync();
            return response;
        });
        var factory = new Mock<IHttpClientFactory>(); factory.Setup(f => f.CreateClient(It.IsAny<string>())).Returns(http);
        var client = new DownloadClientConfigurationBuilder().WithHost("example.com").WithPort(80).Build();
        var rpc = new TransmissionRpcClient(factory.Object, "audit", logs);
        var payload = new { method = "torrent-add", arguments = new { filename = "magnet:?xt=urn:btih:0123456789012345678901234567890123456789&tr=" + Uri.EscapeDataString("https://tracker.example.com/announce?passkey=" + Capability) } };
        if (outcome == "ok")
        {
            var result = await rpc.InvokeAsync(client, payload, CancellationToken.None);
            Assert.Equal(Capability, result.GetProperty("arguments").GetProperty("secret").GetString());
        }
        else
        {
            var failure = await Assert.ThrowsAsync<HttpRequestException>(() => rpc.InvokeAsync(client, payload, CancellationToken.None));
            Assert.DoesNotContain(Capability, failure.ToString());
        }
        Assert.Contains(Capability, sent);
        logs.AssertNoCredentials(Capability);
    }

    [Fact]
    public void CachedAnnounces_KeepPrivateTrackerValuesOutOfLogs()
    {
        var logs = new CredentialLogRecorder<DownloadCachedTorrentStore>();
        using var cache = new Microsoft.Extensions.Caching.Memory.MemoryCache(new Microsoft.Extensions.Caching.Memory.MemoryCacheOptions());
        var store = new DownloadCachedTorrentStore(cache, logs);
        store.LogCachedAnnounces("audit", ["https://tracker.example.com/" + Capability + "?passkey=" + Key]);
        logs.AssertNoCredentials(Key, Capability);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ApplicationTorznabParser_OmitsPrivateResponseContent(bool malformed)
    {
        var logs = new CredentialLogRecorder<NotificationService>();
        using var http = new HttpClient();
        var parser = new Listenarr.Application.Search.Indexers.Torznab.TorznabResponseParser(http, logs);
        var xml = malformed ? "<rss><private>" + Capability + "</private><" :
            "<rss><channel><item><title>audit</title><guid>1</guid><enclosure url=\"https://tracker.example.com/" + Capability + "\" length=\"1\" type=\"application/x-bittorrent\"/></item></channel></rss>";
        var results = await parser.ParseAsync(xml, new IndexerBuilder().WithName("audit").Build());
        if (malformed) Assert.Empty(results);
        else Assert.Contains(Capability, Assert.Single(results).TorrentUrl);
        logs.AssertNoCredentials(Capability);
    }

    [Fact]
    public async Task SabnzbdQueue_EncodedSettingsKeyIsSentWithoutLoggingIt()
    {
        var logs = new CredentialLogRecorder<NotificationService>();
        var requests = new List<string>();
        using var queueResponse = new HttpResponseMessage(HttpStatusCode.OK)
        { Content = new StringContent("{\"queue\":{\"slots\":[]}}") };
        using var historyResponse = new HttpResponseMessage(HttpStatusCode.OK)
        { Content = new StringContent("{\"history\":{\"slots\":[]}}") };
        using var http = CreateClient(request =>
        {
            requests.Add(request.RequestUri!.AbsoluteUri);
            return Task.FromResult(request.RequestUri.Query.Contains("mode=history") ? historyResponse : queueResponse);
        });
        var factory = new Mock<IHttpClientFactory>(); factory.Setup(f => f.CreateClient(It.IsAny<string>())).Returns(http);
        var workflow = new SabnzbdQueueFetchWorkflow(factory.Object, new SabnzbdRequestBuilder(), logs, "audit");
        var results = await workflow.GetQueueAsync(new DownloadClientConfigurationBuilder().WithApiKey(Key).Build());
        Assert.Empty(results);
        Assert.NotEmpty(requests);
        Assert.All(requests, url => Assert.Contains(Uri.EscapeDataString(Key), url));
        logs.AssertNoCredentials(Key);
    }

    [Fact]
    public async Task Transmission_ChallengeRetainsSessionHeaderWithoutLoggingIt()
    {
        var logs = new CredentialLogRecorder<NotificationService>();
        var calls = 0;
        using var challenge = new HttpResponseMessage(HttpStatusCode.Conflict);
        challenge.Headers.Add("X-Transmission-Session-Id", Capability);
        using var response = new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent("{\"result\":\"success\"}") };
        using var api = new Listenarr.Tests.Mocks.DownloadClients.CredentialResponseApiMock(request =>
        {
            if (++calls == 1) return Task.FromResult(challenge);
            Assert.Equal(Capability, Assert.Single(request.Headers.GetValues("X-Transmission-Session-Id")));
            return Task.FromResult(response);
        });
        using var http = new HttpClient(api);
        var factory = new Mock<IHttpClientFactory>(); factory.Setup(f => f.CreateClient(It.IsAny<string>())).Returns(http);
        await new TransmissionRpcClient(factory.Object, "audit", logs).InvokeAsync(
            new DownloadClientConfigurationBuilder().Build(), new { method = "session-get" }, CancellationToken.None);
        Assert.Equal(2, api.GetCallCount());
        Assert.Contains("session-get", api.GetLastContent());
        Assert.Equal(Capability, Assert.Single(api.GetLastRequest().Headers.GetValues("X-Transmission-Session-Id")));
        logs.AssertNoCredentials(Capability);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task SabnzbdSubmission_OmitsRemoteErrorAndEncodedKey(bool httpFailure)
    {
        var logs = new CredentialLogRecorder<SabnzbdAdapter>();
        using var response = new HttpResponseMessage(httpFailure ? HttpStatusCode.BadRequest : HttpStatusCode.OK)
        { Content = new StringContent(JsonSerializer.Serialize(new { error = Capability })) };
        using var api = new Listenarr.Tests.Mocks.DownloadClients.CredentialResponseApiMock(_ => Task.FromResult(response));
        using var http = new HttpClient(api);
        var factory = new Mock<IHttpClientFactory>(); factory.Setup(f => f.CreateClient(It.IsAny<string>())).Returns(http);
        var submission = new PreparedUsenetSubmission("audit", "", "", "audit", null, null, 1,
            "https://indexer.example.com/" + Capability, Encoding.UTF8.GetBytes(Capability), "audit.nzb");
        var workflow = new SabnzbdAddWorkflow(factory.Object, new SabnzbdRequestBuilder(), logs, "audit");
        var failure = await Assert.ThrowsAsync<Exception>(() => workflow.AddAsync(
            new DownloadClientConfigurationBuilder().WithApiKey(Key).Build(), submission, CancellationToken.None));
        Assert.DoesNotContain(Capability, failure.ToString());
        Assert.Equal(1, api.GetCallCount());
        Assert.Contains(Uri.EscapeDataString(Key), api.GetLastRequest().RequestUri!.AbsoluteUri);
        Assert.Contains(Capability, api.GetLastContent());
        logs.AssertNoCredentials(Key, Capability);
    }

    [Fact]
    public async Task TransmissionSubmission_OmitsRpcErrorFromLogsAndException()
    {
        var logs = new CredentialLogRecorder<TransmissionAdapter>();
        using var response = new HttpResponseMessage(HttpStatusCode.OK)
        { Content = new StringContent(JsonSerializer.Serialize(new { result = Capability })) };
        using var api = new Listenarr.Tests.Mocks.DownloadClients.CredentialResponseApiMock(_ => Task.FromResult(response));
        using var http = new HttpClient(api);
        var factory = new Mock<IHttpClientFactory>(); factory.Setup(f => f.CreateClient(It.IsAny<string>())).Returns(http);
        var magnet = "magnet:?xt=urn:btih:0123456789012345678901234567890123456789&tr=https://tracker.example.com/" + Capability;
        var submission = new PreparedTorrentSubmission("audit", "", "", "audit", null, null, 1, magnet,
            "0123456789012345678901234567890123456789", null, magnet, null, []);
        var workflow = new TransmissionAddWorkflow(new TransmissionRpcClient(factory.Object, "audit", logs), logs);
        var failure = await Assert.ThrowsAsync<Exception>(() => workflow.AddAsync(
            new DownloadClientConfigurationBuilder().Build(), submission, CancellationToken.None));
        Assert.DoesNotContain(Capability, failure.ToString());
        Assert.Equal(1, api.GetCallCount());
        Assert.Contains(Capability, api.GetLastContent());
        logs.AssertNoCredentials(Capability);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task TorrentDownload_OmitsErrorBodyAndTransportException(bool disconnect)
    {
        var logs = new CredentialLogRecorder<Listenarr.Infrastructure.Torrents.TorrentFileDownloader>();
        using var response = new HttpResponseMessage(HttpStatusCode.OK)
        { Content = new StringContent("error " + Key) };
        using var api = new Listenarr.Tests.Mocks.DownloadClients.CredentialResponseApiMock(_ =>
        {
            if (disconnect) throw new HttpRequestException(Key, new Exception(Capability));
            return Task.FromResult(response);
        });
        var downloader = new Listenarr.Infrastructure.Torrents.TorrentFileDownloader(logs, () => api, (_, _) => Task.CompletedTask);
        await downloader.DownloadAsync("https://tracker.example.com/" + Capability + "?passkey=" + Uri.EscapeDataString(Key));
        Assert.Equal(1, api.GetCallCount());
        Assert.Contains(Capability, api.GetLastRequest().RequestUri!.AbsoluteUri);
        logs.AssertNoCredentials(Key, Capability);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task QbittorrentRemoval_OmitsRemoteIdentifierAndResponseBody(bool success)
    {
        var logs = new CredentialLogRecorder<NotificationService>();
        using var loginResponse = new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent("Ok.") };
        using var deleteResponse = new HttpResponseMessage(success ? HttpStatusCode.OK : HttpStatusCode.BadRequest) { Content = new StringContent(Capability) };
        using var api = new Listenarr.Tests.Mocks.DownloadClients.CredentialResponseApiMock(request =>
            Task.FromResult(request.RequestUri!.AbsolutePath.EndsWith("login") ? loginResponse : deleteResponse));
        using var http = new HttpClient(api);
        var factory = new Mock<IHttpClientFactory>(); factory.Setup(f => f.CreateClient(It.IsAny<string>())).Returns(http);
        var workflow = new Listenarr.Infrastructure.DownloadClients.Qbittorrent.QbittorrentRemovalWorkflow(factory.Object, logs, "audit");
        Assert.Equal(success, await workflow.RemoveAsync(new DownloadClientConfigurationBuilder().Build(), "https://tracker.example/announce?passkey=" + Capability));
        Assert.Equal(2, api.GetCallCount());
        logs.AssertNoCredentials(Capability);
    }

    [Fact]
    public async Task QueueRemoval_OmitsExternalIdentifierButPreservesRemovalRequest()
    {
        var externalId = "https://tracker.example/announce?passkey=" + Capability;
        var client = new DownloadClientConfigurationBuilder().Build();
        client.Type = "qbittorrent";
        client.IsEnabled = true;
        var config = new Mock<IConfigurationService>();
        config.Setup(c => c.GetDownloadClientConfigurationAsync(client.Id)).ReturnsAsync(client);
        var repository = new Mock<IDownloadRepository>();
        repository.Setup(r => r.GetAllAsync()).ReturnsAsync(new List<Download>());
        var gateway = new Mock<IDownloadClientGateway>();
        gateway.Setup(g => g.RemoveAsync(client, externalId, false, It.IsAny<CancellationToken>())).ReturnsAsync(true);
        var queue = new Mock<IDownloadQueueService>();
        queue.Setup(q => q.GetQueueAsync()).ReturnsAsync(new List<QueueItem>());
        var logs = new CredentialLogRecorder<Listenarr.Application.Downloads.Cleanup.DownloadRemovalWorkflow>();
        var workflow = new Listenarr.Application.Downloads.Cleanup.DownloadRemovalWorkflow(config.Object, repository.Object,
            gateway.Object, queue.Object, logs);

        Assert.True(await workflow.RemoveAsync(externalId, client.Id));
        gateway.Verify(g => g.RemoveAsync(client, externalId, false, It.IsAny<CancellationToken>()), Times.Once);
        logs.AssertNoCredentials(Capability);
    }


    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task TransmissionSuccessfulSubmission_OmitsReturnedIdentifier(bool duplicate)
    {
        var externalId = "https://tracker.example/announce?passkey=" + Capability;
        var logs = new CredentialLogRecorder<TransmissionAdapter>();
        var arguments = new Dictionary<string, object> { [duplicate ? "torrent-duplicate" : "torrent-added"] = new { hashString = externalId } };
        using var response = new HttpResponseMessage(HttpStatusCode.OK)
        { Content = new StringContent(JsonSerializer.Serialize(new { result = "success", arguments })) };
        using var http = CreateClient(_ => Task.FromResult(response));
        var factory = new Mock<IHttpClientFactory>();
        factory.Setup(f => f.CreateClient(It.IsAny<string>())).Returns(http);
        const string hash = "0123456789012345678901234567890123456789";
        var magnet = "magnet:?xt=urn:btih:" + hash;
        var submission = new PreparedTorrentSubmission("audit", "", "", "audit", null, null, 1, magnet, hash, null, magnet, null, []);
        var workflow = new TransmissionAddWorkflow(new TransmissionRpcClient(factory.Object, "audit", logs), logs);
        var result = await workflow.AddAsync(new DownloadClientConfigurationBuilder().Build(), submission, CancellationToken.None);
        Assert.Equal(externalId, result.ExternalId);
        Assert.Equal(duplicate, result.WasDuplicate);
        logs.AssertNoCredentials(Capability);
    }

    [Fact]
    public void SabnzbdHistoryLookup_OmitsExternalIdentifier()
    {
        var externalId = "https://indexer.example/download?apikey=" + Capability;
        var logs = new CredentialLogRecorder<SabnzbdAdapter>();
        using var document = JsonDocument.Parse(JsonSerializer.Serialize(new[] { new { nzo_id = externalId, name = "Fixture", status = "Completed", completed = 1760000000 } }));
        var lookup = SabnzbdHistoryLookupBuilder.Build(document.RootElement, logs);
        Assert.Equal(externalId, Assert.Single(lookup.CompletedItems).NzoId);
        logs.AssertNoCredentials(Capability);
    }

    [Fact]
    public async Task SabnzbdSuccessfulSubmission_OmitsReturnedIdentifier()
    {
        var externalId = "https://indexer.example/download?apikey=" + Capability;
        var logs = new CredentialLogRecorder<SabnzbdAdapter>();
        using var response = new HttpResponseMessage(HttpStatusCode.OK)
        { Content = new StringContent(JsonSerializer.Serialize(new { nzo_ids = new[] { externalId } })) };
        using var http = CreateClient(_ => Task.FromResult(response));
        var factory = new Mock<IHttpClientFactory>();
        factory.Setup(f => f.CreateClient(It.IsAny<string>())).Returns(http);
        var submission = new PreparedUsenetSubmission("audit", "", "", "audit", null, null, 1, "https://indexer.example/nzb", Encoding.UTF8.GetBytes("fixture"), "audit.nzb");
        var workflow = new SabnzbdAddWorkflow(factory.Object, new SabnzbdRequestBuilder(), logs, "audit");
        var result = await workflow.AddAsync(new DownloadClientConfigurationBuilder().WithApiKey(Key).Build(), submission, CancellationToken.None);
        Assert.Equal(externalId, result.ExternalId);
        logs.AssertNoCredentials(Capability, Key);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task TransmissionRemoval_OmitsExternalIdentifier(bool success)
    {
        var externalId = "https://tracker.example/announce?passkey=" + Capability;
        var logs = new CredentialLogRecorder<TransmissionAdapter>();
        using var http = CreateClient(async request =>
        {
            using var payload = JsonDocument.Parse(await request.Content!.ReadAsStringAsync());
            Assert.Equal(externalId, payload.RootElement.GetProperty("arguments").GetProperty("ids")[0].GetString());
            return new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent(JsonSerializer.Serialize(new { result = success ? "success" : Capability })) };
        });
        var factory = new Mock<IHttpClientFactory>();
        factory.Setup(f => f.CreateClient(It.IsAny<string>())).Returns(http);
        var workflow = new TransmissionRemovalWorkflow(new TransmissionRpcClient(factory.Object, "audit", logs), logs);
        Assert.Equal(success, await workflow.RemoveAsync(new DownloadClientConfigurationBuilder().Build(), externalId));
        logs.AssertNoCredentials(Capability);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task SabnzbdRemoval_OmitsExternalIdentifier(bool success)
    {
        var externalId = "https://indexer.example/download?apikey=" + Capability;
        var logs = new CredentialLogRecorder<SabnzbdAdapter>();
        var responseBody = JsonSerializer.Serialize(new { status = success });
        using var queueResponse = new HttpResponseMessage(HttpStatusCode.OK)
        { Content = new StringContent(responseBody) };
        using var historyResponse = new HttpResponseMessage(HttpStatusCode.OK)
        { Content = new StringContent(responseBody) };
        var calls = 0;
        using var api = new Listenarr.Tests.Mocks.DownloadClients.CredentialResponseApiMock(request =>
        {
            calls++;
            Assert.Equal(externalId, System.Web.HttpUtility.ParseQueryString(request.RequestUri!.Query)["value"]);
            return Task.FromResult(calls == 1 ? queueResponse : historyResponse);
        });
        using var http = new HttpClient(api, disposeHandler: false);
        var factory = new Mock<IHttpClientFactory>();
        factory.Setup(f => f.CreateClient(It.IsAny<string>())).Returns(http);
        var workflow = new SabnzbdRemovalWorkflow(factory.Object, new SabnzbdRequestBuilder(), logs, "audit");
        Assert.Equal(success, await workflow.RemoveAsync(new DownloadClientConfigurationBuilder().WithApiKey(Key).Build(), externalId));
        Assert.Equal(2, calls);
        logs.AssertNoCredentials(Capability, Key);
    }

    [Fact]
    public async Task NzbgetRemoval_RejectsInvalidIdentifierWithoutLoggingIt()
    {
        var logs = new CredentialLogRecorder<NzbgetAdapter>();
        var factory = new Mock<IHttpClientFactory>(MockBehavior.Strict);
        var workflow = new NzbgetRemovalWorkflow(new NzbgetXmlRpcClient(factory.Object, "audit"), logs);
        Assert.False(await workflow.RemoveAsync(new DownloadClientConfigurationBuilder().Build(), "https://indexer.example/download?apikey=" + Capability));
        factory.VerifyNoOtherCalls();
        logs.AssertNoCredentials(Capability);
    }

    [Theory]
    [InlineData("sabnzbd", true)]
    [InlineData("sabnzbd", false)]
    [InlineData("transmission", true)]
    [InlineData("transmission", false)]
    [InlineData("nzbget", true)]
    [InlineData("nzbget", false)]
    public async Task ImportResolvers_OmitExternalIdentifierOnLookup(string clientType, bool found)
    {
        var externalId = "https://indexer.example/download?apikey=" + Capability;
        var logs = new CredentialLogRecorder<NotificationService>();
        using var http = CreateClient(async request =>
        {
            string body;
            if (clientType == "transmission")
            {
                using var sent = JsonDocument.Parse(await request.Content!.ReadAsStringAsync());
                Assert.Equal(externalId, sent.RootElement.GetProperty("arguments").GetProperty("ids")[0].GetString());
                body = JsonSerializer.Serialize(new { result = "success", arguments = new { torrents = found ? new[] { new { downloadDir = "/downloads", name = "fixture" } } : [] } });
            }
            else if (clientType == "sabnzbd")
            {
                body = JsonSerializer.Serialize(new { history = new { slots = found ? new[] { new { nzo_id = externalId, storage = "/downloads/fixture" } } : [] } });
            }
            else
            {
                body = "<methodResponse><params><param><value><array><data>" + (found ? "<value><struct><member><name>ID</name><value><string>" + externalId + "</string></value></member><member><name>FinalDir</name><value><string>/downloads/fixture</string></value></member></struct></value>" : "") + "</data></array></value></param></params></methodResponse>";
            }
            return new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent(body) };
        });
        var factory = new Mock<IHttpClientFactory>();
        factory.Setup(f => f.CreateClient(It.IsAny<string>())).Returns(http);
        var client = new DownloadClientConfigurationBuilder().WithApiKey(Key).Build();
        var item = new DownloadClientItem { DownloadId = externalId };
        var result = clientType switch
        {
            "sabnzbd" => await new SabnzbdImportItemResolver(factory.Object, new SabnzbdRequestBuilder(), logs, "audit").GetImportItemAsync(client, item),
            "transmission" => await new TransmissionImportItemResolver(new TransmissionRpcClient(factory.Object, "audit", logs), logs).GetImportItemAsync(client, item),
            _ => await new NzbgetImportItemResolver(new NzbgetXmlRpcClient(factory.Object, "audit"), logs).GetImportItemAsync(client, item)
        };
        Assert.Equal(externalId, result.DownloadId);
        Assert.Equal(found, !string.IsNullOrWhiteSpace(result.OutputPath));
        logs.AssertNoCredentials(Capability, Key);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task DelugeImportMarker_OmitsExternalIdentifier(bool success)
    {
        var externalId = "https://tracker.example/announce?passkey=" + Capability;
        var logs = new CredentialLogRecorder<DelugeAdapter>();
        using var api = new Listenarr.Tests.Mocks.DownloadClients.CredentialResponseApiMock(async request =>
        {
            using var payload = JsonDocument.Parse(await request.Content!.ReadAsStringAsync());
            var method = payload.RootElement.GetProperty("method").GetString();
            if (method == "label.set_torrent")
            {
                Assert.Equal(externalId, payload.RootElement.GetProperty("params")[0].GetString());
                if (!success) throw new HttpRequestException(Capability);
            }
            object result = method switch { "core.get_enabled_plugins" => new[] { "Label" }, "label.get_labels" => new[] { "imported" }, _ => true };
            return new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent(JsonSerializer.Serialize(new { result, error = (object?)null, id = 1 })) };
        });
        var factory = new Mock<IHttpClientFactory>();
        factory.Setup(f => f.CreateClient(It.IsAny<string>())).Returns(() => new HttpClient(api, disposeHandler: false));
        var adapter = new DelugeAdapter(factory.Object, Mock.Of<Listenarr.Infrastructure.Torrents.ITorrentFileDownloader>(), logs);
        var client = new DownloadClientConfigurationBuilder().WithSettings("postImportCategory", "imported").Build();
        Assert.Equal(success, await adapter.MarkItemAsImportedAsync(client, externalId));
        logs.AssertNoCredentials(Capability);
    }

    [Fact]
    public async Task DelugeImportLookupFailure_OmitsExternalIdentifierAndException()
    {
        var externalId = "https://tracker.example/announce?passkey=" + Capability;
        var logs = new CredentialLogRecorder<DelugeAdapter>();
        using var api = new Listenarr.Tests.Mocks.DownloadClients.CredentialResponseApiMock(async request =>
        {
            using var payload = JsonDocument.Parse(await request.Content!.ReadAsStringAsync());
            if (payload.RootElement.GetProperty("method").GetString() == "web.update_ui")
                throw new HttpRequestException(Capability);
            return new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent("{\"result\":true,\"error\":null,\"id\":1}") };
        });
        var factory = new Mock<IHttpClientFactory>();
        factory.Setup(f => f.CreateClient(It.IsAny<string>())).Returns(() => new HttpClient(api, disposeHandler: false));
        var resolver = new DelugeImportItemResolver(new DelugeRpcClient(factory.Object, "deluge", logs), logs);
        await Assert.ThrowsAsync<DownloadClientAdapterPollingException>(() => resolver.GetImportItemAsync(new DownloadClientConfigurationBuilder().Build(), new DownloadClientItem { DownloadId = externalId }));
        logs.AssertNoCredentials(Capability);
    }

    [Fact]
    public async Task CoverArtDownload_OmitsCredentialBearingException()
    {
        var logs = new CredentialLogRecorder<Listenarr.Application.Metadata.Extraction.MetadataService>();
        using var http = CreateClient(request => throw new HttpRequestException(Key, new Exception(Capability)));
        var service = new Listenarr.Application.Metadata.Extraction.MetadataService(http, Mock.Of<IConfigurationService>(), logs, Mock.Of<IFfmpegService>(),
            Mock.Of<IAudioTagWriter>(), Mock.Of<IFileSystem>());
        Assert.Null(await service.DownloadCoverArtAsync("https://covers.example.com/" + Capability + "?signature=" + Key));
        logs.AssertNoCredentials(Key, Capability);
    }


    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task SabnzbdMalformedJson_DoesNotExposeCredentialPropertyNamesInExceptions(bool submit)
    {
        var logs = new CredentialLogRecorder<SabnzbdAdapter>();
        using var response = new HttpResponseMessage(HttpStatusCode.OK)
        { Content = new StringContent("{\"" + Capability + "\":[}") };
        using var http = CreateClient(_ => Task.FromResult(response));
        var factory = new Mock<IHttpClientFactory>(); factory.Setup(f => f.CreateClient(It.IsAny<string>())).Returns(http);
        var client = new DownloadClientConfigurationBuilder().WithApiKey(Key).Build();
        if (submit)
        {
            var submission = new PreparedUsenetSubmission("audit", "", "", "audit", null, null, 1, "audit", [1], "audit.nzb");
            var failure = await Assert.ThrowsAsync<DownloadClientSubmissionException>(() =>
                new SabnzbdAddWorkflow(factory.Object, new SabnzbdRequestBuilder(), logs, "audit").AddAsync(client, submission));
            Assert.DoesNotContain(Capability, failure.ToString());
        }
        else
        {
            var failure = await Assert.ThrowsAsync<DownloadClientAdapterPollingException>(() =>
                new SabnzbdQueueFetchWorkflow(factory.Object, new SabnzbdRequestBuilder(), logs, "audit").GetQueueAsync(client));
            Assert.DoesNotContain(Capability, failure.ToString());
        }
        // The submission parser may reject the response before emitting a log entry.
        Assert.DoesNotContain(logs.Lines, line => line.Contains(Capability, StringComparison.Ordinal));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Qbittorrent_ConnectionTestOmitsRemoteCredentials(bool throwOnLogin)
    {
        var logs = new CredentialLogRecorder<QbittorrentAdapter>();
        using var forbiddenResponse = new HttpResponseMessage(HttpStatusCode.Forbidden);
        using var unauthorizedResponse = new HttpResponseMessage(HttpStatusCode.Unauthorized)
        {
            Content = new StringContent(Capability + Uri.EscapeDataString(Key))
        };
        using var http = CreateClient(request =>
        {
            if (request.Method == HttpMethod.Get)
                return Task.FromResult(forbiddenResponse);
            if (throwOnLogin)
                throw new HttpRequestException(Capability + Uri.EscapeDataString(Key));
            return Task.FromResult(unauthorizedResponse);
        });
        var factory = new Mock<IHttpClientFactory>();
        factory.Setup(f => f.CreateClient(It.IsAny<string>())).Returns(http);
        var tester = new Listenarr.Infrastructure.DownloadClients.Qbittorrent.QbittorrentConnectionTester(factory.Object, logs, "qbittorrent");
        var client = new DownloadClientConfiguration { Host = "localhost", Port = 8080, Username = "admin", Password = Key };
        var result = await tester.TestConnectionAsync(client);
        Assert.False(result.Success);
        logs.AssertNoCredentials(Key, Capability);
    }

    [Fact]
    public async Task DelugeRpc_ReportsOperationAndErrorCodeWithoutRemoteText()
    {
        var logs = new CredentialLogRecorder<DelugeAdapter>();
        using var authResponse = new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent("{\"result\":true,\"error\":null}") };
        using var connectedResponse = new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent("{\"result\":true,\"error\":null}") };
        using var errorResponse = new HttpResponseMessage(HttpStatusCode.OK)
        {
            Content = new StringContent(JsonSerializer.Serialize(new { error = new { code = 42, message = Capability + Key } }))
        };
        using var api = new Listenarr.Tests.Mocks.DownloadClients.CredentialResponseApiMock(async request =>
        {
            Assert.True(request.Options.TryGetValue(HttpDiagnosticContext.Key, out var diagnostic));
            Assert.Contains("/<redacted>/json", diagnostic!.Destination);
            Assert.DoesNotContain(Capability, diagnostic.Destination);
            using var doc = JsonDocument.Parse(await request.Content!.ReadAsStringAsync());
            var method = doc.RootElement.GetProperty("method").GetString();
            Assert.Equal("Deluge." + method, diagnostic.Operation);
            if (method == "auth.login")
            {
                Assert.Equal(Key, doc.RootElement.GetProperty("params")[0].GetString());
            }
            return method switch
            {
                "auth.login" => authResponse,
                "web.connected" => connectedResponse,
                _ => errorResponse
            };
        });
        using var http = new HttpClient(api, disposeHandler: false);
        var factory = new Mock<IHttpClientFactory>();
        factory.Setup(f => f.CreateClient(It.IsAny<string>())).Returns(http);
        var client = new DownloadClientConfigurationBuilder().WithUrlBase(Capability).Build();
        client.Password = Key;
        var rpc = new Listenarr.Infrastructure.DownloadClients.Deluge.DelugeRpcClient(factory.Object, "deluge", logs);
        var failure = await Assert.ThrowsAsync<InvalidOperationException>(() => rpc.InvokeAsync(client, "web.update_ui", [], CancellationToken.None));
        Assert.Contains("code=42", failure.Message);
        Assert.DoesNotContain(Capability, failure.ToString());
        Assert.Contains(logs.Lines, line => line.Contains("ErrorCode=42", StringComparison.Ordinal));
        logs.AssertNoCredentials(Key, Capability);
    }

    [Theory]
    [InlineData("http")]
    [InlineData("fault")]
    [InlineData("xml")]
    public async Task NzbgetRpc_ProjectsOperationAndDoesNotEchoRemoteError(string mode)
    {
        var body = mode switch
        {
            "fault" => "<methodResponse><fault><value><struct><member><name>faultCode</name><value><int>42</int></value></member><member><name>faultString</name><value><string>" + Capability + "</string></value></member></struct></value></fault></methodResponse>",
            "xml" => "<" + Capability + ">",
            _ => Capability
        };
        using var response = new HttpResponseMessage(mode == "http" ? HttpStatusCode.BadRequest : HttpStatusCode.OK)
        {
            Content = new StringContent(body)
        };
        using var api = new Listenarr.Tests.Mocks.DownloadClients.CredentialResponseApiMock(request =>
        {
            Assert.True(request.Options.TryGetValue(HttpDiagnosticContext.Key, out var diagnostic));
            Assert.Equal("NZBGet.version", diagnostic!.Operation);
            Assert.EndsWith("/xmlrpc", diagnostic.Destination);
            return Task.FromResult(response);
        });
        using var http = new HttpClient(api);
        var factory = new Mock<IHttpClientFactory>();
        factory.Setup(f => f.CreateClient(It.IsAny<string>())).Returns(http);
        var rpc = new Listenarr.Infrastructure.DownloadClients.Nzbget.NzbgetXmlRpcClient(factory.Object, "nzbget");
        var failure = await Assert.ThrowsAnyAsync<Exception>(() => rpc.CallAsync(new DownloadClientConfigurationBuilder().Build(), "version"));
        Assert.DoesNotContain(Capability, failure.ToString());
        Assert.Contains(mode switch { "fault" => "code=42", "xml" => "invalid XML", _ => "BadRequest" }, failure.Message);
        Assert.Equal(1, api.GetCallCount());
    }

    [Fact]
    public async Task QbittorrentLogin_ProjectsRouteButPreservesAuthenticationPayload()
    {
        var logs = new CredentialLogRecorder<QbittorrentAdapter>();
        using var response = new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent("Ok.") };
        using var api = new Listenarr.Tests.Mocks.DownloadClients.CredentialResponseApiMock(request =>
        {
            Assert.True(request.Options.TryGetValue(HttpDiagnosticContext.Key, out var diagnostic));
            Assert.Equal("qBittorrent.Login", diagnostic!.Operation);
            Assert.EndsWith("/api/v2/auth/login", diagnostic.Destination);
            Assert.DoesNotContain(Key, diagnostic.Destination);
            return Task.FromResult(response);
        });
        using var http = new HttpClient(api);
        var client = new DownloadClientConfigurationBuilder().Build();
        client.Username = "diagnostic-user";
        client.Password = Key;
        var auth = new Listenarr.Infrastructure.DownloadClients.Qbittorrent.QbittorrentAuthSession(logs);
        Assert.True(await auth.LoginAsync(http, client));
        Assert.Contains(Uri.EscapeDataString(Key), api.GetLastContent());
        logs.AssertNoCredentials(Key);
    }

    [Fact]
    public async Task NzbgetDownload_DoesNotLogUntrustedAuthorityOrContentType()
    {
        var marker = "synthetic-nzb-capability";
        var url = "https://" + marker + ".example/download?token=" + marker;
        var logs = new CredentialLogRecorder<NzbgetAdapter>();
        using var response = new HttpResponseMessage(HttpStatusCode.OK) { Content = new ByteArrayContent([1, 2, 3]) };
        response.Content.Headers.ContentType = new System.Net.Http.Headers.MediaTypeHeaderValue("application/" + marker);
        using var http = CreateClient(request =>
        {
            Assert.Equal(url, request.RequestUri!.OriginalString);
            Assert.True(request.Options.TryGetValue(HttpDiagnosticContext.Key, out var context));
            Assert.Equal("NZB.Download", context!.Operation);
            return Task.FromResult(response);
        });
        var factory = new Mock<IHttpClientFactory>();
        factory.Setup(f => f.CreateClient(It.IsAny<string>())).Returns(http);
        var downloader = new Listenarr.Infrastructure.DownloadClients.Nzbget.NzbgetNzbDownloader(factory.Object, "nzbget", logs);
        Assert.Equal(new byte[] { 1, 2, 3 }, await downloader.DownloadAsync(url, null, CancellationToken.None));
        logs.AssertNoCredentials(marker);
        Assert.Contains(logs.Lines, line => line.Contains("ContentTypePresent=True", StringComparison.OrdinalIgnoreCase));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task AudnexusBook_DoesNotLogRawProviderPayload(bool invalid)
    {
        const string marker = "synthetic-signed-metadata-value";
        var logs = new CredentialLogRecorder<Listenarr.Infrastructure.Metadata.Providers.Audnexus.AudnexusService>();
        var body = invalid ? "{\"" + marker + "\":" : "{\"title\":\"Example\",\"image\":\"https://example.com/" + marker + "\"}";
        using var response = new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent(body) };
        using var http = CreateClient(_ => Task.FromResult(response));
        var service = new Listenarr.Infrastructure.Metadata.Providers.Audnexus.AudnexusService(http, logs);
        var result = await service.GetBookMetadataAsync("B000000001");
        if (invalid) Assert.Null(result);
        else Assert.NotNull(result);
        logs.AssertNoCredentials(marker);
        Assert.Contains(logs.Lines, line => line.Contains("Length=" + body.Length, StringComparison.Ordinal));
        if (invalid) Assert.Contains(logs.Lines, line => line.Contains("Position=", StringComparison.Ordinal));
    }

    [Fact]
    public async Task DownloadClientConnectionFailures_KeepExceptionMetadataWithoutMessages()
    {
        var client = new DownloadClientConfigurationBuilder().WithHost("example.com").WithApiKey(Key).Build();
        client.Username = "fixture";
        client.Password = Key;
        var factory = new Mock<IHttpClientFactory>();
        factory.Setup(f => f.CreateClient(It.IsAny<string>()))
            .Returns(() => CreateClient(_ => throw new HttpRequestException(Capability, new Exception(Key), HttpStatusCode.ServiceUnavailable)));
        var delugeLogs = new CredentialLogRecorder<DelugeAdapter>();
        var transmissionLogs = new CredentialLogRecorder<TransmissionAdapter>();
        var sabLogs = new CredentialLogRecorder<SabnzbdAdapter>();
        var nzbLogs = new CredentialLogRecorder<NzbgetAdapter>();

        var results = await Task.WhenAll(
            new DelugeConnectionTester(new DelugeRpcClient(factory.Object, "audit", delugeLogs), delugeLogs).TestConnectionAsync(client),
            new TransmissionConnectionTester(new TransmissionRpcClient(factory.Object, "audit", transmissionLogs), transmissionLogs).TestConnectionAsync(client),
            new SabnzbdConnectionTester(factory.Object, new SabnzbdRequestBuilder(), sabLogs, "audit").TestConnectionAsync(client),
            new NzbgetConnectionTester(new NzbgetXmlRpcClient(factory.Object, "audit"), nzbLogs).TestConnectionAsync(client, CancellationToken.None));

        Assert.All(results, result =>
        {
            Assert.False(result.Success);
            Assert.DoesNotContain(Key, result.Message);
            Assert.DoesNotContain(Capability, result.Message);
        });
        delugeLogs.AssertNoCredentials(Key, Capability);
        transmissionLogs.AssertNoCredentials(Key, Capability);
        sabLogs.AssertNoCredentials(Key, Capability);
        nzbLogs.AssertNoCredentials(Key, Capability);
        foreach (var lines in new[] { delugeLogs.Lines, transmissionLogs.Lines, sabLogs.Lines, nzbLogs.Lines })
            Assert.Contains(lines, line => line.Contains("HttpStatus = 503", StringComparison.Ordinal));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task TransmissionRemoval_OmitsRemoteResultAndPreservesRemovalRequest(bool deleteFiles)
    {
        var logs = new CredentialLogRecorder<TransmissionAdapter>();
        using var response = new HttpResponseMessage(HttpStatusCode.OK)
        { Content = new StringContent(JsonSerializer.Serialize(new { result = "denied: " + Capability })) };
        using var api = new Listenarr.Tests.Mocks.DownloadClients.CredentialResponseApiMock(_ => Task.FromResult(response));
        using var http = new HttpClient(api);
        var factory = new Mock<IHttpClientFactory>();
        factory.Setup(f => f.CreateClient(It.IsAny<string>())).Returns(http);
        var workflow = new TransmissionRemovalWorkflow(new TransmissionRpcClient(factory.Object, "audit", logs), logs);
        const string hash = "0123456789012345678901234567890123456789";

        Assert.False(await workflow.RemoveAsync(new DownloadClientConfigurationBuilder().Build(), hash, deleteFiles));
        Assert.Equal(1, api.GetCallCount());
        using var payload = JsonDocument.Parse(api.GetLastContent());
        Assert.Equal("torrent-remove", payload.RootElement.GetProperty("method").GetString());
        var arguments = payload.RootElement.GetProperty("arguments");
        Assert.Equal(hash, arguments.GetProperty("ids")[0].GetString());
        Assert.Equal(deleteFiles, arguments.GetProperty("delete-local-data").GetBoolean());
        Assert.Contains(logs.Lines, line => line.Contains("Transmission failed to remove torrent", StringComparison.Ordinal));
        logs.AssertNoCredentials(Capability);
    }

    [Fact]
    public async Task TransmissionConnectionFailure_OmitsRemoteResult()
    {
        var logs = new CredentialLogRecorder<TransmissionAdapter>();
        using var response = new HttpResponseMessage(HttpStatusCode.OK)
        {
            Content = new StringContent(JsonSerializer.Serialize(new { result = Capability }))
        };
        using var http = CreateClient(_ => Task.FromResult(response));
        var factory = new Mock<IHttpClientFactory>();
        factory.Setup(f => f.CreateClient(It.IsAny<string>())).Returns(http);
        var tester = new TransmissionConnectionTester(new TransmissionRpcClient(factory.Object, "audit", logs), logs);
        var result = await tester.TestConnectionAsync(new DownloadClientConfigurationBuilder().Build());
        Assert.False(result.Success);
        Assert.Contains("valid session response", result.Message);
        Assert.DoesNotContain(Capability, result.Message);
        logs.AssertNoCredentials(Capability);
    }

    [Fact]
    public async Task MamTorrentPreparation_DoesNotEchoUntrustedMediaType()
    {
        const string marker = "synthetic-mam-media-token";
        var indexer = new IndexerBuilder().WithId(1).WithUrl("https://example.com")
            .WithImplementation("MyAnonamouse").WithSetting("mam_id", Key).Build();
        var repository = new Mock<IIndexerRepository>();
        repository.Setup(r => r.GetByIdAsync(1, It.IsAny<CancellationToken>())).ReturnsAsync(indexer);
        var announce = "https://example.com/tracker.php/" + Capability + "/announce";
        var bytes = Encoding.ASCII.GetBytes($"d8:announce{announce.Length}:{announce}4:infod6:lengthi123e4:name6:testee");
        using var response = new HttpResponseMessage(HttpStatusCode.OK) { Content = new ByteArrayContent(bytes) };
        response.Content.Headers.ContentType = new System.Net.Http.Headers.MediaTypeHeaderValue("application/" + marker);
        using var http = CreateClient(request =>
        {
            Assert.Contains("mam_id=", request.Headers.GetValues("Cookie").Single());
            return Task.FromResult(response);
        });
        var factory = new Mock<IHttpClientFactory>();
        factory.Setup(f => f.CreateClient(It.IsAny<string>())).Returns(http);
        using var cache = new Microsoft.Extensions.Caching.Memory.MemoryCache(new Microsoft.Extensions.Caching.Memory.MemoryCacheOptions());
        var store = new DownloadCachedTorrentStore(cache, Mock.Of<ILogger<DownloadCachedTorrentStore>>());
        var logs = new CredentialLogRecorder<MyAnonamouseTorrentPreparationService>();
        var service = new MyAnonamouseTorrentPreparationService(repository.Object, factory.Object, store, logs);
        var result = new SearchResult { Title = "Fixture", IndexerId = 1, TorrentUrl = "https://example.com/tor/download.php/" + Capability };
        await service.PrepareAsync(result, "fixture");
        Assert.NotEmpty(result.TorrentFileContent!);
        Assert.Contains(logs.Lines, line => line.Contains("MediaCategory=other", StringComparison.Ordinal));
        logs.AssertNoCredentials(Key, Capability, marker);
    }

    [Fact]
    public async Task TransmissionRemoval_OmitsRemoteRpcResultAndRetainsRemovalPolicy()
    {
        var logs = new CredentialLogRecorder<TransmissionAdapter>();
        using var response = new HttpResponseMessage(HttpStatusCode.OK)
        { Content = new StringContent(JsonSerializer.Serialize(new { result = Capability })) };
        string? payload = null;
        using var http = CreateClient(async request =>
        {
            payload = await request.Content!.ReadAsStringAsync();
            return response;
        });
        var factory = new Mock<IHttpClientFactory>();
        factory.Setup(f => f.CreateClient(It.IsAny<string>())).Returns(http);
        var workflow = new TransmissionRemovalWorkflow(new TransmissionRpcClient(factory.Object, "audit", logs), logs);
        Assert.False(await workflow.RemoveAsync(new DownloadClientConfigurationBuilder().Build(), "7"));
        using var sent = JsonDocument.Parse(payload!);
        Assert.Equal("torrent-remove", sent.RootElement.GetProperty("method").GetString());
        var arguments = sent.RootElement.GetProperty("arguments");
        Assert.Equal(7, arguments.GetProperty("ids")[0].GetInt32());
        Assert.False(arguments.GetProperty("delete-local-data").GetBoolean());
        Assert.Contains(logs.Lines, line => line.Contains("RPC reported failure", StringComparison.Ordinal));
        logs.AssertNoCredentials(Capability);
    }

    [Fact]
    public void MyAnonamouseParser_DoesNotLogRawRemoteFieldValues()
    {
        var logs = new CredentialLogRecorder<NotificationService>();
        var indexer = new IndexerBuilder().WithUrl("https://tracker.example.com").WithName("audit").Build();
        var json = JsonSerializer.Serialize(new
        {
            data = new[]
            {
                new
                {
                    id = "remote-id-" + Capability,
                    title = "remote-title-" + Capability,
                    dl = Key,
                    grabs = Capability,
                    files = Capability,
                    size = Capability,
                    filetype = Capability,
                    lang_code = Capability
                }
            }
        });

        Assert.Single(MyAnonamouseResponseParser.Parse(json, indexer, logs));

        logs.AssertNoCredentials(Key, Capability);
    }

    [Fact]
    public async Task TorznabProvider_DoesNotLogRawRemoteAttributeOrCommentsValues()
    {
        var logs = new CredentialLogRecorder<TorznabNewznabSearchProvider>();
        var magnet = "magnet:?xt=urn:btih:01234567890123456789012345678901234567&tr=" + Uri.EscapeDataString("https://tracker.example/announce?passkey=" + Capability);
        var xml = "<rss xmlns:torznab=\"http://torznab.com/schemas/2015/feed\"><channel><item><title>" + Capability + "</title><guid>" + Capability + "</guid>" +
            "<comments>https://" + Capability + ".example.com/comments</comments>" +
            "<torznab:attr name=\"magneturl\" value=\"" + magnet.Replace("&", "&amp;") + "\"/>" +
            "<torznab:attr name=\"size\" value=\"" + Capability + "\"/>" +
            "<torznab:attr name=\"custom\" value=\"" + Capability + "\"/>" +
            "<enclosure url=\"https://tracker.example.com/get\" length=\"1\" type=\"application/x-bittorrent\"/>" +
            "</item></channel></rss>";
        using var xmlResponse = new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent(xml) };
        using var commentsResponse = new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent("<html><body>3 comments</body></html>") };
        using var http = CreateClient(request => Task.FromResult(
            request.RequestUri!.AbsolutePath.Contains("comments", StringComparison.Ordinal) ? commentsResponse : xmlResponse));
        var indexer = new IndexerBuilder().WithName("audit").WithType("Torrent").WithImplementation("Torznab")
            .WithUrl("https://althub.example.com").WithApiKey(Key).Build();

        var results = await new TorznabNewznabSearchProvider(http, logs).SearchAsync(indexer, "audit");

        var result = Assert.Single(results);
        Assert.Equal(magnet, result.MagnetLink);
        Assert.Equal(1, result.Size);
        Assert.Equal(Capability, result.Title);
        logs.AssertNoCredentials(Key, Capability);
    }

    [Fact]
    public async Task ApplicationTorznabParser_DoesNotLogRawRemoteAttributeValues()
    {
        var logs = new CredentialLogRecorder<Listenarr.Application.Search.Indexers.Torznab.TorznabResponseParser>();
        var magnet = "magnet:?xt=urn:btih:01234567890123456789012345678901234567&tr=" + Uri.EscapeDataString("https://tracker.example/announce?passkey=" + Capability);
        var xml = "<rss xmlns:torznab=\"http://torznab.com/schemas/2015/feed\"><channel><item><title>" + Capability + "</title><guid>" + Capability + "</guid>" +
            "<torznab:attr name=\"magneturl\" value=\"" + magnet.Replace("&", "&amp;") + "\"/>" +
            "<torznab:attr name=\"size\" value=\"" + Capability + "\"/>" +
            "<enclosure url=\"https://tracker.example.com/get\" length=\"1\" type=\"application/x-bittorrent\"/>" +
            "</item></channel></rss>";
        using var response = new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent(xml) };
        using var http = CreateClient(_ => Task.FromResult(response));
        var parser = new Listenarr.Application.Search.Indexers.Torznab.TorznabResponseParser(http, logs);

        var results = await parser.ParseAsync(xml, new IndexerBuilder().WithName("audit").WithUrl("https://tracker.example.com").Build());

        var result = Assert.Single(results);
        Assert.Equal(magnet, result.MagnetLink);
        Assert.Equal(1, result.Size);
        Assert.Equal(Capability, result.Title);
        logs.AssertNoCredentials(Key, Capability);
    }

    [Fact]
    public void MyAnonamouseTorrentPreparation_DoesNotLogTrackerHostsOrIp()
    {
        var logs = new CredentialLogRecorder<MyAnonamouseTorrentPreparationService>();
        var service = new MyAnonamouseTorrentPreparationService(null!, null!, null!, logs);
        var method = typeof(MyAnonamouseTorrentPreparationService)
            .GetMethod("RewriteTrackerHosts", BindingFlags.Instance | BindingFlags.NonPublic)!;
        static byte[] TorrentWithAnnounce(string announce) =>
            Encoding.ASCII.GetBytes($"d8:announce{announce.Length}:{announce}4:infod6:lengthi123e4:name6:testee");

        method.Invoke(service, ["audit", TorrentWithAnnounce("http://old-tracker.example/announce"),
            new Uri("https://old-tracker.example/torrent"), new Uri("https://new-tracker.example")]);
        method.Invoke(service, ["audit", TorrentWithAnnounce("http://47.39.239.96/announce"),
            new Uri("https://other-host.example/torrent"), new Uri("https://new-tracker.example")]);

        Assert.NotEmpty(logs.Lines);
        logs.AssertNoCredentials("old-tracker.example", "new-tracker.example", "47.39.239.96", "other-host.example");
    }

    [Fact]
    public async Task SabnzbdRemoval_DoesNotLogRawLocalExceptionMessage()
    {
        var logs = new CredentialLogRecorder<SabnzbdAdapter>();
        using var api = new Listenarr.Tests.Mocks.DownloadClients.CredentialResponseApiMock(_ =>
            throw new HttpRequestException(Capability + " " + Key, new Exception(Capability)));
        using var http = new HttpClient(api);
        var factory = new Mock<IHttpClientFactory>();
        factory.Setup(f => f.CreateClient(It.IsAny<string>())).Returns(http);
        var workflow = new SabnzbdRemovalWorkflow(factory.Object, new SabnzbdRequestBuilder(), logs, "audit");

        var removed = await workflow.RemoveAsync(new DownloadClientConfigurationBuilder().WithApiKey(Key).Build(), "audit-id");

        Assert.False(removed);
        Assert.Equal(2, api.GetCallCount());
        logs.AssertNoCredentials(Key, Capability);
    }

    [Fact]
    public async Task OutboundRedirectWithoutLocation_DoesNotExposeRequestUriInException()
    {
        using var redirect = new HttpResponseMessage(HttpStatusCode.Redirect);
        using var http = CreateClient(_ => Task.FromResult(redirect));
        var requestUri = new Uri("https://tracker.example.com/download?passkey=" + Capability);

        var failure = await Assert.ThrowsAsync<HttpRequestException>(async () =>
        {
            await Listenarr.Application.Security.Outbound.OutboundRequestSecurity.SendWithValidatedRedirectsAsync(
                uri => new HttpRequestMessage(HttpMethod.Get, uri),
                requestUri,
                http,
                Microsoft.Extensions.Logging.Abstractions.NullLogger.Instance,
                allowPrivateTargets: true);
        });

        Assert.Equal("Redirect response did not include a Location header.", failure.Message);
        Assert.DoesNotContain(Capability, failure.ToString());
        Assert.DoesNotContain("tracker.example.com", failure.ToString());
        Assert.DoesNotContain("passkey", failure.ToString());
    }
}
