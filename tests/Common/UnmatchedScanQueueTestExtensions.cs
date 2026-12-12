namespace Listenarr.Tests.Common;

/// <summary>
/// A start of an unmatched scan with a job external id of its own, for tests where the UUID does not matter.
/// </summary>
internal static class UnmatchedScanQueueTestExtensions
{
    public static Task<Guid> EnqueueAsync(this IUnmatchedScanQueueService unmatchedScanQueue, string rootFolderPath) =>
        unmatchedScanQueue.EnqueueJobIdAsync(rootFolderPath, Guid.NewGuid());

    // A start, and the server's id of the job it runs as (its own, or the scan of the folder it joined):
    // the queue answers a start with the job's external id only
    public static async Task<Guid> EnqueueJobIdAsync(
        this IUnmatchedScanQueueService unmatchedScanQueue,
        string rootFolderPath,
        Guid jobExternalId)
    {
        var runsAs = (await unmatchedScanQueue.EnqueueAsync(rootFolderPath, jobExternalId)).JobExternalId;
        Assert.True(unmatchedScanQueue.TryFindJob(runsAs, out var unmatchedScanJob));
        return unmatchedScanJob!.Id;
    }

    // A cancel of the job with this (server) id: the queue cancels a job by its external id only.
    // False when the queue has no such job (nothing was canceled)
    public static bool TryCancelById(
        this UnmatchedScanQueueService unmatchedScanQueue,
        Guid unmatchedScanJobId,
        out UnmatchedScanJob? unmatchedScanJob)
    {
        unmatchedScanJob = null;
        if (!unmatchedScanQueue.TryGetJob(unmatchedScanJobId, out var foundUnmatchedScanJob) || foundUnmatchedScanJob == null)
            return false;
        unmatchedScanQueue.Cancel(foundUnmatchedScanJob.Snapshot().JobExternalId);
        unmatchedScanJob = foundUnmatchedScanJob;
        return true;
    }
}
