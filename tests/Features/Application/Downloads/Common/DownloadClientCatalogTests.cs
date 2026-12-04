using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization;
using Listenarr.Tests.Builders;
using Listenarr.Tests.Common;
using Microsoft.Extensions.Logging.Abstractions;

namespace Listenarr.Tests.Features.Application.Downloads.Common;

[Trait("Name", "DownloadClientCatalogTests")]
[Trait("Category", "DownloadClientAdapter")]
public sealed class DownloadClientCatalogTests : BaseTests
{
    [Theory]
    [InlineData(DownloadProtocol.Torrent, "qbittorrent")]
    [InlineData(DownloadProtocol.Usenet, "sabnzbd")]
    public void Select_PreservesPrecedenceAndConfigurationOrder(DownloadProtocol protocol, string expected)
    {
        var catalog = _provider.GetRequiredService<IDownloadClientCatalog>();
        var clients = new[] { "nzbget", "deluge", "transmission", "sabnzbd", "qbittorrent" }
            .Select(type => new DownloadClientConfigurationBuilder().WithId(type).WithType(type).Build()).ToList();
        clients.Add(new DownloadClientConfigurationBuilder().WithId("second").WithType(expected).Build());

        Assert.Equal(expected, catalog.Select(clients, protocol)?.Id);
        clients.Single(c => c.Id == expected).IsEnabled = false;
        Assert.Equal("second", catalog.Select(clients, protocol)?.Id);
        Assert.Null(catalog.Select(clients.Select(c => { c.IsEnabled = false; return c; }), protocol));
    }

    [Theory]
    [InlineData(DownloadProtocol.Torrent)]
    [InlineData(DownloadProtocol.Usenet)]
    public async Task NewIdentifier_IsDiscoveredConfiguredSelectedAndClassifiedWithoutSharedSwitches(DownloadProtocol protocol)
    {
        const string identifier = "future-client";
        var adapter = new Mock<IDownloadClientAdapter>();
        adapter.SetupGet(a => a.ClientType).Returns(identifier);
        adapter.SetupGet(a => a.Protocols).Returns([protocol]);
        adapter.SetupGet(a => a.Definition).Returns(new DownloadClientDefinition(identifier, "Future Client", [protocol],
            Fields: [new("credential", "Credential", "Authentication", "password", Required: true)]));
        Init(builder => builder.WithSingleton(adapter.Object));
        var catalog = _provider.GetRequiredService<IDownloadClientCatalog>();
        var client = new DownloadClientConfigurationBuilder().WithId("future-1").WithName("Future")
            .WithType(identifier.ToUpperInvariant()).Build();
        client.Settings = new Dictionary<string, object> { ["credential"] = "test-secret" };
        await _downloadClientConfigurationRepository.SaveAsync(client);

        Assert.Single(catalog.Definitions);
        Assert.Empty(catalog.Validate(client));
        Assert.True(catalog.Supports(identifier, protocol));
        var selector = _provider.GetRequiredService<DownloadClientSelector>();
        var automatic = new AutomaticSearchDownloadClientSelector(_provider.GetRequiredService<IServiceScopeFactory>(), NullLogger.Instance);
        Assert.Equal(client.Id, await selector.GetAppropriateDownloadClientAsync(protocol == DownloadProtocol.Torrent));
        Assert.Equal(client.Id, await automatic.GetAppropriateDownloadClientAsync(new SearchResult(), protocol == DownloadProtocol.Torrent));
        var download = new DownloadBuilder().Build();
        DownloadClientMetadataUpdater.ApplyClientSpecificId(download, client, "verified-id", catalog);
        Assert.Equal("verified-id", download.Metadata["ClientDownloadId"]);
        Assert.Equal(protocol == DownloadProtocol.Torrent, download.Metadata.ContainsKey("TorrentHash"));
    }

    [Fact]
    public void FrontendSchemaFixture_MatchesRegisteredProductionDefinitions()
    {
        var definitions = _provider.GetRequiredService<IDownloadClientCatalog>().Definitions.Where(d => d.Id != "mock");
        var options = new JsonSerializerOptions(JsonSerializerDefaults.Web);
        options.Converters.Add(new JsonStringEnumConverter());
        var actual = JsonSerializer.SerializeToNode(definitions, options);
        var expected = JsonNode.Parse(File.ReadAllText(Path.Join(AppContext.BaseDirectory, "Fixtures", "download-client-definitions.json")));
        Assert.True(JsonNode.DeepEquals(expected, actual), "Refresh the frontend fixture from the registered schemas when changing client definitions.");
    }

    [Fact]
    public void Validate_PreservesExistingHostPortFallback()
    {
        var catalog = _provider.GetRequiredService<IDownloadClientCatalog>();
        foreach (var port in new[] { 0, -1 })
        {
            var client = new DownloadClientConfigurationBuilder().WithName("Existing client")
                .WithType("qbittorrent").WithHost("http://client.local:8181").WithPort(port).Build();
            Assert.Empty(catalog.Validate(client));
            Assert.Equal(8181, DownloadClientUriBuilder.BuildUri(client, "/").Port);
        }
    }

    [Fact]
    public void InvalidAndDuplicateDefinitions_FailClosed()
    {
        var adapter = new Mock<IDownloadClientAdapter>();
        adapter.SetupGet(a => a.ClientType).Returns("future");
        adapter.SetupGet(a => a.Protocols).Returns([DownloadProtocol.Torrent]);
        adapter.SetupGet(a => a.Definition).Returns(new DownloadClientDefinition("different", "Future", [DownloadProtocol.Torrent]));
        Assert.Throws<InvalidOperationException>(() => new DownloadClientCatalog([adapter.Object]));
        adapter.SetupGet(a => a.Definition).Returns(new DownloadClientDefinition("future", "Future", [DownloadProtocol.Torrent]));
        Assert.Throws<ArgumentException>(() => new DownloadClientCatalog([adapter.Object, adapter.Object]));
        adapter.SetupGet(a => a.Definition).Returns(new DownloadClientDefinition("future", "Future", [DownloadProtocol.Torrent],
            Fields: [new("providerCode", "Code", "Authentication", "password", "must-never-be-exposed")]));
        Assert.Throws<InvalidOperationException>(() => new DownloadClientCatalog([adapter.Object]));
    }
}
