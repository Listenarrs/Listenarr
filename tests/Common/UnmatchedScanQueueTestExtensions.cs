namespace Listenarr.Tests.Common;

/// <summary>
/// A start of an unmatched scan with a job external id of its own, for tests where the UUID does not matter.
/// </summary>
internal static class UnmatchedScanQueueTestExtensions
{
    public static Task<Guid> EnqueueAsync(this IUnmatchedScanQueueService unmatchedScanQueue, string rootFolderPath) =>
        unmatchedScanQueue.EnqueueAsync(rootFolderPath, Guid.NewGuid());

    // A cancel of the job with this (server) id: the queue cancels a job by its external id only
    public static bool TryCancelById(
        this IUnmatchedScanQueueService unmatchedScanQueue,
        Guid unmatchedScanJobId,
        out UnmatchedScanJob? unmatchedScanJob)
    {
        unmatchedScanJob = null;
        return unmatchedScanQueue.TryGetJob(unmatchedScanJobId, out var foundUnmatchedScanJob)
            && foundUnmatchedScanJob != null
            && unmatchedScanQueue.TryCancel(foundUnmatchedScanJob.Snapshot().JobExternalId, out unmatchedScanJob);
    }
}
