using Listenarr.Tests.Common;
using System.Text.Json;

namespace Listenarr.Tests.Features.Api.Features.Prowlarr;

[Trait("Name", "ProwlarrCredentialLoggingTests")]
[Trait("Category", "Security")]
public sealed class ProwlarrCredentialLoggingTests : BaseTests
{
    [Theory]
    [InlineData("bulk")]
    [InlineData("single")]
    [InlineData("put")]
    public async Task Mutation_StoresCredentialsWithoutLoggingPayloadOrFallbackName(string operation)
    {
        const string key = "settings-only-prowlarr-key+/=";
        const string token = "private-prowlarr-url-token";
        var url = "https://indexer.example.com/" + token + "?passkey=" + token;
        var logs = new CredentialLogRecorder<ProwlarrCompatController>();
        var workflowLogs = new CredentialLogRecorder<ProwlarrIndexerUpsertWorkflow>();
        var controller = new ProwlarrCompatController(logs, _indexerRepository, Mock.Of<IHubBroadcaster>(),
            Mock.Of<IRealtimeClientRegistry>(r => r.GetSettingsClientIds() == Array.Empty<string>()), Mock.Of<IToastService>(),
            Mock.Of<IStartupConfigService>(s => s.GetConfig() == new StartupConfig { AuthenticationRequired = "false" }),
            Mock.Of<IApplicationVersionService>(s => s.Resolve() == "0.4.2"),
            new ProwlarrIndexerUpsertWorkflow(_indexerRepository, workflowLogs));
        var item = new { implementation = "Torznab", baseUrl = url, apiKey = key };
        var payload = JsonSerializer.SerializeToElement(item);
        if (operation == "bulk")
        {
            var bulk = JsonSerializer.SerializeToElement(new[] { item });
            await controller.PostIndexers(bulk);
            await controller.PostIndexers(bulk); // duplicate diagnostics must also be safe
        }
        else if (operation == "single") await controller.PostIndexer(payload);
        else await controller.PutIndexer(982, payload);
        var saved = Assert.Single(await _indexerRepository.GetAllAsync());
        Assert.Equal(key, saved.ApiKey);
        Assert.Contains(token, saved.Url);
        logs.Lines.AddRange(workflowLogs.Lines);
        logs.AssertNoCredentials(key, token);
    }
}
