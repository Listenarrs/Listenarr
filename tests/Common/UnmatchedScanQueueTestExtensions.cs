namespace Listenarr.Tests.Common;

/// <summary>
/// A start of an unmatched scan with a job external id of its own, for tests where the UUID does not matter.
/// </summary>
internal static class UnmatchedScanQueueTestExtensions
{
    public static Task<Guid> EnqueueAsync(this IUnmatchedScanQueueService unmatchedScanQueue, string rootFolderPath) =>
        unmatchedScanQueue.EnqueueAsync(rootFolderPath, Guid.NewGuid());
}
