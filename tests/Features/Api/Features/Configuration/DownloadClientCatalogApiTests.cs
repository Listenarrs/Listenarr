using System.Net;
using System.Text.Json;
using Listenarr.Tests.Builders;
using Listenarr.Tests.Common;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Logging.Abstractions;

namespace Listenarr.Tests.Features.Api.Features.Configuration;

[Trait("Name", "DownloadClientCatalogApiTests")]
[Trait("Category", "Api")]
public sealed class DownloadClientCatalogApiTests : BaseTests
{
    private DownloadClientController CreateController(Mock<IDownloadClientGateway>? gateway = null)
    {
        return new DownloadClientController(_provider.GetRequiredService<IConfigurationService>(),
            (gateway ?? new Mock<IDownloadClientGateway>()).Object, NullLogger<DownloadClientController>.Instance,
            _provider.GetRequiredService<IDownloadClientCatalog>())
        {
            ControllerContext = new ControllerContext
            {
                HttpContext = new DefaultHttpContext { RequestServices = _provider, Connection = { RemoteIpAddress = IPAddress.Parse("8.8.8.8") } }
            }
        };
    }

    private void RegisterFutureClient(params DownloadClientSettingField[] additionalFields)
    {
        var adapter = new Mock<IDownloadClientAdapter>();
        adapter.SetupGet(a => a.ClientType).Returns("future-client");
        adapter.SetupGet(a => a.Protocols).Returns([DownloadProtocol.Torrent]);
        adapter.SetupGet(a => a.Definition).Returns(new DownloadClientDefinition("future-client", "Future", [DownloadProtocol.Torrent],
            Fields: [new("providerCode", "Provider code", "Authentication", "password", Required: true), .. additionalFields]));
        Init(builder => builder.WithSingleton(adapter.Object));
    }

    [Fact]
    public async Task SchemaSecret_IsValidatedMaskedAndPreservedAcrossSaveAndTest()
    {
        RegisterFutureClient();
        var controller = CreateController();
        var client = new DownloadClientConfigurationBuilder().WithId("future-1").WithType("future-client")
            .WithName("Future").WithPassword("saved-password").WithSettings("providerCode", "saved-code").Build();
        client.Username = "saved-user";
        client.DownloadPath = "/downloads/custom";
        Assert.IsType<OkObjectResult>((await controller.SaveDownloadClientConfiguration(client)).Result);

        var detail = Assert.IsType<OkObjectResult>((await controller.GetDownloadClientConfiguration(client.Id)).Result);
        var redacted = JsonSerializer.SerializeToElement(detail.Value);
        Assert.Equal(ApiResponseRedactor.RedactedValue, redacted.GetProperty("Settings").GetProperty("providerCode").GetString());
        Assert.Equal(client.DownloadPath, redacted.GetProperty("DownloadPath").GetString());
        Assert.Equal("saved-code", (await _downloadClientConfigurationRepository.GetByIdAsync(client.Id))?.Settings["providerCode"].ToString());

        // Model a new HTTP request rather than mutating the EF-tracked entity saved above.
        client = JsonSerializer.Deserialize<DownloadClientConfiguration>(JsonSerializer.Serialize(client))!;
        client.Username = ApiResponseRedactor.RedactedValue;
        client.Password = "";
        client.Settings = new Dictionary<string, object> { ["providerCode"] = ApiResponseRedactor.RedactedValue, ["category"] = "changed" };
        Assert.IsType<OkObjectResult>((await controller.SaveDownloadClientConfiguration(client)).Result);
        var saved = await _downloadClientConfigurationRepository.GetByIdAsync(client.Id);
        Assert.Equal("saved-password", saved?.Password);
        Assert.Equal("saved-user", saved?.Username);
        Assert.Equal("saved-code", saved?.Settings["providerCode"].ToString());
        Assert.Equal("changed", saved?.Settings["category"].ToString());

        client = JsonSerializer.Deserialize<DownloadClientConfiguration>(JsonSerializer.Serialize(client))!;
        client.Password = "";
        client.Name = ""; // Testing a connection does not require choosing a display name first.
        client.Settings = new Dictionary<string, object>();
        Assert.IsType<OkObjectResult>((await controller.TestDownloadClientConfiguration(client)).Result);
        Assert.Equal("saved-password", client.Password);
        Assert.Equal("saved-code", client.Settings["providerCode"].ToString());
    }

    [Theory]
    [InlineData("")]
    [InlineData("REDACTED")]
    [InlineData("unsaved-secret")]
    public async Task Test_UsesSubmittedValuesAndOnlyRestoresMissingSecretsWithoutSaving(string secret)
    {
        RegisterFutureClient();
        var saved = new DownloadClientConfigurationBuilder().WithId("existing").WithType("future-client")
            .WithName("Saved").WithPassword("saved-secret").WithSettings("providerCode", "saved-secret").Build();
        saved.Username = "saved-secret";
        saved.Host = "saved.local";
        saved.Port = 1234;
        saved.Settings = new Dictionary<string, object> { ["providerCode"] = "saved-secret", ["category"] = "saved-category", ["urlBase"] = "/saved" };
        Assert.IsType<OkObjectResult>((await CreateController().SaveDownloadClientConfiguration(saved)).Result);
        var submitted = JsonSerializer.Deserialize<DownloadClientConfiguration>(JsonSerializer.Serialize(saved))!;
        submitted.Host = "unsaved.local";
        submitted.Port = 4321;
        submitted.DownloadPath = "/unsaved";
        submitted.Username = submitted.Password = secret == "REDACTED" ? ApiResponseRedactor.RedactedValue : secret;
        submitted.Settings = new Dictionary<string, object> { ["providerCode"] = submitted.Password, ["urlBase"] = "/unsaved" };
        DownloadClientConfiguration? tested = null;
        var gateway = new Mock<IDownloadClientGateway>(MockBehavior.Strict);
        gateway.Setup(g => g.TestConnectionAsync(It.IsAny<DownloadClientConfiguration>(), It.IsAny<CancellationToken>()))
            .Callback<DownloadClientConfiguration, CancellationToken>((config, _) => tested = config)
            .ReturnsAsync((true, "Connected"));

        Assert.IsType<OkObjectResult>((await CreateController(gateway).TestDownloadClientConfiguration(submitted)).Result);
        Assert.NotNull(tested);
        Assert.Equal("unsaved.local", tested.Host);
        Assert.Equal(4321, tested.Port);
        Assert.Equal("/unsaved", tested.DownloadPath);
        Assert.Equal("/unsaved", tested.Settings["urlBase"].ToString());
        Assert.False(tested.Settings.ContainsKey("category"));
        var expectedSecret = secret == "unsaved-secret" ? secret : "saved-secret";
        Assert.Equal(secret == "" ? "" : expectedSecret, tested.Username);
        Assert.Equal(expectedSecret, tested.Password);
        Assert.Equal(expectedSecret, tested.Settings["providerCode"].ToString());
        gateway.VerifyAll();
        var persisted = await _downloadClientConfigurationRepository.GetByIdAsync(saved.Id);
        Assert.NotNull(persisted);
        Assert.Equal("saved.local", persisted.Host);
        Assert.Equal(1234, persisted.Port);
        Assert.Equal("saved-secret", persisted.Password);
        Assert.Equal("saved-category", persisted.Settings["category"].ToString());
        Assert.Equal("/saved", persisted.Settings["urlBase"].ToString());
    }

    [Fact]
    public async Task SaveAndTest_CanClearUsernameWithoutDiscardingSavedPassword()
    {
        RegisterFutureClient();
        var saved = new DownloadClientConfigurationBuilder().WithId("username-transition").WithType("future-client")
            .WithName("Transition").WithPassword("saved-password").WithSettings("providerCode", "saved-code").Build();
        saved.Username = "legacy-user";
        var controller = CreateController();
        Assert.IsType<OkObjectResult>((await controller.SaveDownloadClientConfiguration(saved)).Result);
        var submitted = JsonSerializer.Deserialize<DownloadClientConfiguration>(JsonSerializer.Serialize(saved))!;
        submitted.Username = "";
        submitted.Password = "";
        Assert.IsType<OkObjectResult>((await controller.TestDownloadClientConfiguration(submitted)).Result);
        Assert.Equal("", submitted.Username);
        Assert.Equal("saved-password", submitted.Password);
        Assert.Equal("legacy-user", (await _downloadClientConfigurationRepository.GetByIdAsync(saved.Id))!.Username);
        Assert.IsType<OkObjectResult>((await controller.SaveDownloadClientConfiguration(submitted)).Result);
        var persisted = await _downloadClientConfigurationRepository.GetByIdAsync(saved.Id);
        Assert.Equal("", persisted!.Username);
        Assert.Equal("saved-password", persisted.Password);
    }

    [Fact]
    public async Task NewClientsWithBlankIds_GetDistinctServerGeneratedIds()
    {
        RegisterFutureClient();
        var controller = CreateController();
        var ids = new List<string>();
        foreach (var name in new[] { "First", "Second" })
        {
            var client = new DownloadClientConfigurationBuilder().WithId("").WithType("future-client")
                .WithName(name).WithSettings("providerCode", "test-code").Build();
            Assert.IsType<OkObjectResult>((await controller.SaveDownloadClientConfiguration(client)).Result);
            Assert.True(Guid.TryParse(client.Id, out _));
            ids.Add(client.Id);
        }
        Assert.NotEqual(ids[0], ids[1]);
        Assert.Equal(2, (await _downloadClientConfigurationRepository.GetAllAsync()).Count);
    }

    [Fact]
    public async Task InvalidSchemaSettings_ReturnBadRequestWithoutSaving()
    {
        RegisterFutureClient();
        var controller = CreateController();
        var client = new DownloadClientConfigurationBuilder().WithType("future-client").WithName("Future").Build();
        Assert.IsType<BadRequestObjectResult>((await controller.SaveDownloadClientConfiguration(client)).Result);
        Assert.Empty(await _downloadClientConfigurationRepository.GetAllAsync());
        Assert.IsType<BadRequestObjectResult>((await controller.TestDownloadClientConfiguration(client)).Result);
    }

    [Theory]
    [InlineData("boolean", "enabled", "Enabled must be a boolean.")]
    [InlineData("select", "unsupported", "Mode has an invalid value.")]
    public async Task InvalidFieldValues_AreRejectedBeforePersistenceOrConnectionTest(string type, string value, string expectedError)
    {
        RegisterFutureClient(new DownloadClientSettingField("mode", type == "boolean" ? "Enabled" : "Mode", "Advanced", type,
            Options: type == "select" ? [new("normal", "Normal")] : null));
        var gateway = new Mock<IDownloadClientGateway>(MockBehavior.Strict);
        var controller = CreateController(gateway);
        var client = new DownloadClientConfigurationBuilder().WithType("future-client").WithName("Future")
            .WithSettings("providerCode", "fixture-secret").WithSettings("mode", value).Build();

        var save = Assert.IsType<BadRequestObjectResult>((await controller.SaveDownloadClientConfiguration(client)).Result);
        Assert.Contains(expectedError, JsonSerializer.Serialize(save.Value));
        Assert.Empty(await _downloadClientConfigurationRepository.GetAllAsync());
        var test = Assert.IsType<BadRequestObjectResult>((await controller.TestDownloadClientConfiguration(client)).Result);
        Assert.Contains(expectedError, JsonSerializer.Serialize(test.Value));
        gateway.VerifyNoOtherCalls();
    }
}
