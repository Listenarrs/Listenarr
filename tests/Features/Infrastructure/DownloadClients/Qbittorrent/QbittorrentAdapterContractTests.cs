using Listenarr.Tests.Common;

namespace Listenarr.Tests.Features.Infrastructure.DownloadClients.Qbittorrent;

[Trait("Name", "QbittorrentAdapterContractTests")]
[Trait("Category", "DownloadClientAdapter")]
public sealed class QbittorrentAdapterContractTests : TorrentDownloadClientAdapterContract
{
    private readonly DownloadClientContractHarness _harness = new("qbittorrent");
    protected override IDownloadClientAdapter Adapter => _harness.Adapter;
    protected override DownloadClientConfiguration Client => _harness.Client;
    protected override PreparedDownloadSubmission Submission => _harness.Submission;
    protected override string ExternalId => _harness.ExternalId;
    protected override void ArrangePollingFailure() => _harness.Protocol.FailPolling = true;
    protected override void ArrangeIncompletePolling() => _harness.Protocol.IncompletePolling = true;
    protected override void ArrangeTrackedItem(string category) => _harness.Protocol.Category = category;
    public override async Task DisposeAsync()
    {
        _harness.Dispose();
        await base.DisposeAsync();
    }
}
