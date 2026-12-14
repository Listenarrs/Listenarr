/*
 * Listenarr - Audiobook Management System
 * Copyright (C) 2024-2026 Listenarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published
 * by the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program. If not, see <https://www.gnu.org/licenses/>.
 */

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
        Guid jobExternalId,
        Listenarr.Application.Realtime.JobEvents.JobEventOrigin? origin = null)
    {
        var runsAs = (await unmatchedScanQueue.EnqueueAsync(rootFolderPath, jobExternalId, origin)).JobExternalId;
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
