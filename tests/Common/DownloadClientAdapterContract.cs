using Listenarr.Domain.Downloads.Exceptions;

namespace Listenarr.Tests.Common;

/// <summary>Inherit and supply a real adapter plus its protocol fixture, rather than mocking the adapter.</summary>
public abstract class DownloadClientAdapterContract : BaseTests
{
    protected abstract IDownloadClientAdapter Adapter { get; }
    protected abstract DownloadClientConfiguration Client { get; }
    protected abstract PreparedDownloadSubmission Submission { get; }
    protected abstract string ExternalId { get; }
    protected abstract void ArrangePollingFailure();
    protected abstract void ArrangeIncompletePolling();
    protected abstract void ArrangeTrackedItem(string category);

    [Fact]
    public async Task Contract_SubmissionReturnsVerifiedExternalId()
    {
        var result = await Adapter.AddAsync(Client, Submission);
        Assert.False(string.IsNullOrWhiteSpace(result.ExternalId));
        Assert.Equal(ExternalId, result.ExternalId, ignoreCase: true);
    }

    [Fact]
    public async Task Contract_CancellationPropagates()
    {
        using var cancellation = new CancellationTokenSource();
        cancellation.Cancel();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => Adapter.AddAsync(Client, Submission, cancellation.Token));
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => Adapter.GetQueueAsync(Client, cancellation.Token));
    }

    [Fact]
    public async Task Contract_FailedPollingNeverBecomesEmptySuccess()
    {
        ArrangePollingFailure();
        await Assert.ThrowsAsync<DownloadClientAdapterPollingException>(() => Adapter.GetQueueSnapshotAsync(Client));
        await Assert.ThrowsAsync<DownloadClientAdapterPollingException>(() => Adapter.GetTrackedQueueAsync(Client, [ExternalId]));
    }

    [Fact]
    public async Task Contract_IncompletePollingCannotAuthorizeAbsence()
    {
        ArrangeIncompletePolling();
        try
        {
            var snapshot = await Adapter.GetQueueSnapshotAsync(Client);
            Assert.False(snapshot.IsComplete);
        }
        catch (DownloadClientAdapterPollingException)
        {
            // Rejecting the entire snapshot is also safe; a successful empty snapshot is not.
        }
    }

    [Fact]
    public async Task Contract_TrackedIdentitySurvivesCategoryChangesWithoutMovementAuthority()
    {
        var settings = Client.Settings;
        settings["category"] = "listenarr";
        Client.Settings = settings;
        ArrangeTrackedItem("another-category");
        Assert.Empty(await Adapter.GetQueueAsync(Client));
        var tracked = Assert.Single(await Adapter.GetTrackedQueueAsync(Client, [ExternalId]));
        Assert.Equal(ExternalId, tracked.Id, ignoreCase: true);
        Assert.Null(tracked.SourceFiles);
        Assert.NotEqual(true, tracked.CanMoveFiles);
    }
}

/// <summary>Additional source protections for clients that seed torrents.</summary>
public abstract class TorrentDownloadClientAdapterContract : DownloadClientAdapterContract
{
    [Fact]
    public async Task Contract_SeedingSourceCannotBeMoved()
    {
        Client.RemoveCompletedDownloads = "remove_and_delete";
        ArrangeTrackedItem("listenarr");
        var queue = Assert.Single(await Adapter.GetQueueAsync(Client, [ExternalId]));
        Assert.NotEqual(true, queue.CanMoveFiles);
        var current = Assert.Single(await Adapter.GetItemsAsync(Client));
        Assert.Equal(ExternalId, current.DownloadId, ignoreCase: true);
        Assert.Equal(DownloadItemStatus.Completed, current.Status);
        Assert.False(current.CanMoveFiles);
    }
}
