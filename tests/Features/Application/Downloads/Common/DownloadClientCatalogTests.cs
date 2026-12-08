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

    [Theory]
    [InlineData("duplicate")]
    [InlineData("blank-key")]
    [InlineData("unsupported-type")]
    [InlineData("unsupported-location")]
    [InlineData("unsupported-configuration-key")]
    public void InvalidFieldSchemas_AreRejectedAtRegistration(string scenario)
    {
        var field = new DownloadClientSettingField("option", "Option", "Advanced");
        DownloadClientSettingField[] fields = scenario switch
        {
            "duplicate" => [field, field with { Label = "Duplicate option" }],
            "blank-key" => [field with { Key = " " }],
            "unsupported-type" => [field with { Type = "script" }],
            "unsupported-location" => [field with { Location = "environment" }],
            "unsupported-configuration-key" => [field with { Location = "configuration" }],
            _ => throw new ArgumentOutOfRangeException(nameof(scenario))
        };

        var exception = Assert.Throws<InvalidOperationException>(() => CreateFieldCatalog(fields));
        Assert.Contains("Invalid settings schema", exception.Message);
    }

    [Theory]
    [InlineData("true", true)]
    [InlineData("false", true)]
    [InlineData("TRUE", true)]
    [InlineData(" true ", true)]
    [InlineData("\tTRUE\t", true)]
    [InlineData(" false ", true)]
    [InlineData("1", false)]
    [InlineData("0", false)]
    [InlineData("enabled", false)]
    public void BooleanSettings_RejectInvalidValues(string value, bool valid)
    {
        var catalog = CreateFieldCatalog(new DownloadClientSettingField("enabled", "Enabled", "Advanced", "boolean"));
        var client = new DownloadClientConfigurationBuilder().WithType("future").WithName("Future")
            .WithSettings("enabled", value).Build();

        var errors = catalog.Validate(client);
        if (valid) Assert.Empty(errors);
        else Assert.Equal("Enabled must be a boolean.", Assert.Single(errors));
    }

    [Theory]
    [InlineData("normal", false, true)]
    [InlineData("NORMAL", false, true)]
    [InlineData("legacy", false, true)]
    [InlineData("invalid", false, false)]
    [InlineData("invalid", true, true)]
    public void SelectSettings_ValidateOptionsAliasesAndExplicitUnlistedPolicy(string value, bool allowUnlisted, bool valid)
    {
        var catalog = CreateFieldCatalog(new DownloadClientSettingField("mode", "Mode", "Advanced", "select",
            Options: [new("normal", "Normal", ["legacy"])], AllowUnlistedValues: allowUnlisted));
        var client = new DownloadClientConfigurationBuilder().WithType("future").WithName("Future")
            .WithSettings("mode", value).Build();

        var errors = catalog.Validate(client);
        if (valid) Assert.Empty(errors);
        else Assert.Equal("Mode has an invalid value.", Assert.Single(errors));
        Assert.Equal(value, client.Settings["mode"].ToString());
    }

    private static DownloadClientCatalog CreateFieldCatalog(params DownloadClientSettingField[] fields)
    {
        var adapter = new Mock<IDownloadClientAdapter>();
        adapter.SetupGet(a => a.ClientType).Returns("future");
        adapter.SetupGet(a => a.Protocols).Returns([DownloadProtocol.Torrent]);
        adapter.SetupGet(a => a.Definition).Returns(new DownloadClientDefinition("future", "Future", [DownloadProtocol.Torrent], Fields: fields));
        return new DownloadClientCatalog([adapter.Object]);
    }
}
