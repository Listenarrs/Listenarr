namespace Listenarr.Tests.Common;

/// <summary>
/// A start of an unmatched scan with a job external id of its own, for tests where the UUID does not matter.
/// </summary>
internal static class UnmatchedScanQueueTestExtensions
{
    public static Task<Guid> EnqueueAsync(this IUnmatchedScanQueueService unmatchedScanQueue, string rootFolderPath) =>
        unmatchedScanQueue.EnqueueAsync(rootFolderPath, Guid.NewGuid());

    // A cancel of the job with this (server) id: the queue cancels a job by one of its external ids
    // only, so the job's first one is used
    public static bool TryCancelById(
        this IUnmatchedScanQueueService unmatchedScanQueue,
        Guid unmatchedScanJobId,
        out UnmatchedScanJob? unmatchedScanJob)
    {
        unmatchedScanJob = null;
        return unmatchedScanQueue.TryGetJob(unmatchedScanJobId, out var foundUnmatchedScanJob)
            && foundUnmatchedScanJob != null
            && unmatchedScanQueue.TryCancel(foundUnmatchedScanJob.Snapshot().JobExternalIds[0], out unmatchedScanJob);
    }
}
