using Listenarr.Tests.Common;

namespace Listenarr.Tests.Features.Infrastructure.DownloadClients.Nzbget;

[Trait("Name", "NzbgetAdapterContractTests")]
[Trait("Category", "DownloadClientAdapter")]
public sealed class NzbgetAdapterContractTests : DownloadClientAdapterContract
{
    private readonly DownloadClientContractHarness _harness = new("nzbget");
    protected override IDownloadClientAdapter Adapter => _harness.Adapter;
    protected override DownloadClientConfiguration Client => _harness.Client;
    protected override PreparedDownloadSubmission Submission => _harness.Submission;
    protected override string ExternalId => _harness.ExternalId;
    protected override void ArrangePollingFailure() => _harness.Protocol.FailPolling = true;
    protected override void ArrangeIncompletePolling() => _harness.Protocol.IncompletePolling = true;
    protected override void ArrangeTrackedItem(string category) => _harness.Protocol.Category = category;
    [Fact]
    public async Task Submission_CancellationReachesInFlightAppend()
    {
        _harness.Protocol.HoldSubmission = true;
        using var cancellation = new CancellationTokenSource();
        var submission = Adapter.AddAsync(Client, Submission, cancellation.Token);
        try
        {
            await _harness.Protocol.SubmissionStarted.Task.WaitAsync(TimeSpan.FromSeconds(5));
            cancellation.Cancel();
            await Assert.ThrowsAnyAsync<OperationCanceledException>(() => submission.WaitAsync(TimeSpan.FromSeconds(5)));
        }
        finally
        {
            cancellation.Cancel();
        }
    }

    public override async Task DisposeAsync()
    {
        _harness.Dispose();
        await base.DisposeAsync();
    }
}
