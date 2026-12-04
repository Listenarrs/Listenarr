using System.Text.Json;
using Listenarr.Tests.Builders;
using Listenarr.Tests.Common;
using Listenarr.Tests.Mocks.DownloadClients;

namespace Listenarr.Tests.Features.Infrastructure.DownloadClients.Deluge;

[Trait("Name", "DelugeAdapterContractTests")]
[Trait("Category", "DownloadClientAdapter")]
public sealed class DelugeAdapterContractTests : TorrentDownloadClientAdapterContract
{
    protected override IDownloadClientAdapter Adapter => MockUtils.CreateDelugeAdapter(_provider);
    protected override DownloadClientConfiguration Client { get; } = new DownloadClientConfigurationBuilder()
        .WithType("deluge").WithPassword("deluge").Build();
    protected override string ExternalId => "ABCDEF1234567890";
    protected override PreparedDownloadSubmission Submission => new PreparedTorrentSubmission(
        "Book", "Author", "Book", "test", null, "en", 3, "fixture", "ABCDEF1234567890",
        [1, 2, 3], null, "Book.torrent", []);

    [Fact]
    public async Task ImportResolution_PreservesSeedingSource()
    {
        ArrangeTrackedItem("listenarr");
        var queue = Assert.Single(await Adapter.GetQueueAsync(Client, [ExternalId]));
        var download = new DownloadBuilder().WithDownloadClientConfiguration(Client).Build();
        download.SetExternalId(ExternalId);
        Assert.False((await Adapter.GetImportItemAsync(Client, download, queue)).CanMoveFiles);
    }

    protected override void ArrangePollingFailure() => _provider.GetRequiredService<DelugeApiMock>().FailRequests = true;
    protected override void ArrangeIncompletePolling() => _provider.GetRequiredService<DelugeApiMock>().UpdateUiResponseOverride =
        """{"result":{},"error":null}""";
    protected override void ArrangeTrackedItem(string category) => _provider.GetRequiredService<DelugeApiMock>().UpdateUiResponseOverride =
        JsonSerializer.Serialize(new
        {
            result = new
            {
                torrents = new Dictionary<string, object>
                {
                    [ExternalId] = new { name = "Book.m4b", total_size = 100, total_done = 100, progress = 100.0, state = "Seeding", save_path = "/downloads", label = category }
                }
            },
            error = (object?)null
        });
}
