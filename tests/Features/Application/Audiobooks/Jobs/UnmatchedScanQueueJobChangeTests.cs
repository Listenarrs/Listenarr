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
using Listenarr.Tests.Common;
using Microsoft.Extensions.Logging.Abstractions;

namespace Listenarr.Tests.Features.Application.Audiobooks.Jobs
{
    // The pages follow a finished scan until the server drops it, so each drop (a newer scan of the
    // folder, the hour of retention, the cap) is handed over once, as the record is written
    [Trait("Area", "Jobs")]
    [Trait("Name", "UnmatchedScanQueueJobChangeTests")]
    [Trait("Category", "Application")]
    public sealed class UnmatchedScanQueueJobChangeTests : BaseTests
    {
        private const string RootFolderPath = "/library/import";
        private const string OtherFolderPath = "/library/other";
        private static readonly TimeSpan Retention = TimeSpan.FromHours(1);
        private static readonly TimeSpan WaitLimit = TimeSpan.FromSeconds(5);

        [Theory]
        [InlineData(UnmatchedScanStatus.Completed)]
        [InlineData(UnmatchedScanStatus.Failed)]
        [InlineData(UnmatchedScanStatus.Canceled)]
        public async Task EnqueueAsync_ANewScanOfTheFolder_HandsOverOneReplacedChangeNamingTheNewJob(string ending)
        {
            var queue = CreateQueue(new MovableClock());
            var older = await EndedAsync(queue, RootFolderPath, ending);

            var newer = (await queue.EnqueueAsync(RootFolderPath, Guid.NewGuid())).JobExternalId;

            var change = Assert.Single(DrainDropped(queue));
            Assert.Equal(new UnmatchedScanJobChange(older, UnmatchedScanStatus.Replaced, newer), change);
            // The record is written in the same step: whoever reads the change finds it
            Assert.True(queue.TryFindRecord(older, out var record));
            Assert.Equal(UnmatchedScanStatus.Replaced, record!.Status);
        }

        [Fact]
        public async Task EnqueueAsync_AJoinAndAResend_ReplaceNothing_SoHandOverNothing()
        {
            var queue = CreateQueue(new MovableClock());
            await EndedAsync(queue, RootFolderPath, UnmatchedScanStatus.Completed);
            var running = Guid.NewGuid();
            await queue.EnqueueAsync(RootFolderPath, running);
            Assert.Single(DrainDropped(queue));

            await queue.EnqueueAsync(RootFolderPath, Guid.NewGuid());
            await queue.EnqueueAsync(RootFolderPath, running);

            Assert.Empty(DrainDropped(queue));
        }

        [Fact]
        public async Task EnqueueAsync_ANewScanOfAnotherFolder_LeavesTheFolderJobsAloneAndSilent()
        {
            var queue = CreateQueue(new MovableClock());
            await EndedAsync(queue, RootFolderPath, UnmatchedScanStatus.Completed);

            await queue.EnqueueAsync(OtherFolderPath, Guid.NewGuid());

            Assert.Empty(DrainDropped(queue));
        }

        // Purged on access here: the timer is not needed to see what the purge hands over
        [Fact]
        public async Task TryFindJob_ACompletedJobPastItsHour_HandsOverOneExpiredChange_WithNoReplacedBy()
        {
            var clock = new MovableClock();
            var queue = CreateQueue(clock);
            var completed = await EndedAsync(queue, RootFolderPath, UnmatchedScanStatus.Completed);
            clock.Advance(Retention + TimeSpan.FromSeconds(1));

            Assert.False(queue.TryFindJob(completed, out _));
            Assert.False(queue.TryFindJob(completed, out _));

            var change = Assert.Single(DrainDropped(queue));
            Assert.Equal(new UnmatchedScanJobChange(completed, UnmatchedScanStatus.Expired, null), change);
        }

        // Its end was announced when it happened and its record keeps that state: nothing to tell
        [Theory]
        [InlineData(UnmatchedScanStatus.Failed)]
        [InlineData(UnmatchedScanStatus.Canceled)]
        public async Task TryFindJob_AFailedOrCanceledJobPastItsHour_IsDroppedWithItsOwnRecord_AndHandsOverNothing(string ending)
        {
            var clock = new MovableClock();
            var queue = CreateQueue(clock);
            var ended = await EndedAsync(queue, RootFolderPath, ending);
            clock.Advance(Retention + TimeSpan.FromSeconds(1));

            Assert.False(queue.TryFindJob(ended, out _));

            Assert.True(queue.TryFindRecord(ended, out var record));
            Assert.Equal(ending, record!.Status);
            Assert.Empty(DrainDropped(queue));
        }

        [Fact]
        public async Task EnqueueAsync_PastTheCapOfEndedJobs_HandsOverAnExpiredChangeForTheOldestOnly()
        {
            var queue = CreateQueue(new MovableClock());
            var oldest = await EndedAsync(queue, "/library/ended-0", UnmatchedScanStatus.Completed);
            for (var ended = 1; ended <= UnmatchedScanQueueService.MaxEndedJobs; ended++)
                await EndedAsync(queue, $"/library/ended-{ended}", UnmatchedScanStatus.Completed);
            Assert.Empty(DrainDropped(queue));

            await queue.EnqueueAsync("/library/one-more", Guid.NewGuid());

            var change = Assert.Single(DrainDropped(queue));
            Assert.Equal(new UnmatchedScanJobChange(oldest, UnmatchedScanStatus.Expired, null), change);
        }

        // Dropped once: a job a newer scan replaced is gone, whatever its hour does later
        [Fact]
        public async Task TryFindJob_AReplacedJobPastItsHour_HandsOverItsReplacedChangeOnly()
        {
            var clock = new MovableClock();
            var queue = CreateQueue(clock);
            var older = await EndedAsync(queue, RootFolderPath, UnmatchedScanStatus.Completed);
            var newer = (await queue.EnqueueAsync(RootFolderPath, Guid.NewGuid())).JobExternalId;
            clock.Advance(Retention + TimeSpan.FromSeconds(1));

            queue.TryFindJob(newer, out _);
            queue.TryFindJob(older, out _);

            var change = Assert.Single(DrainDropped(queue));
            Assert.Equal(UnmatchedScanStatus.Replaced, change.Status);
        }

        // The timer: no request reaches the queue after the job ended
        [Fact]
        public async Task PurgeWhenDueAsync_WaitsForTheNextExpiresAt_ThenPurgesWithoutARequest()
        {
            var clock = new MovableClock();
            var queue = CreateQueue(clock);
            var completed = await EndedAsync(queue, RootFolderPath, UnmatchedScanStatus.Completed);
            var waiting = queue.PurgeWhenDueAsync(CancellationToken.None);
            clock.Advance(Retention);

            await waiting.WaitAsync(WaitLimit);

            var change = Assert.Single(DrainDropped(queue));
            Assert.Equal(new UnmatchedScanJobChange(completed, UnmatchedScanStatus.Expired, null), change);
        }

        // A wait begun with nothing to expire is moved by the end of a job, which sets its target
        [Theory]
        [InlineData(UnmatchedScanStatus.Completed)]
        [InlineData(UnmatchedScanStatus.Failed)]
        [InlineData(UnmatchedScanStatus.Canceled)]
        public async Task PurgeWhenDueAsync_AJobEndingDuringTheWait_SetsTheTarget(string ending)
        {
            var clock = new MovableClock();
            var queue = CreateQueue(clock);
            var waiting = queue.PurgeWhenDueAsync(CancellationToken.None);

            var ended = await EndedAsync(queue, RootFolderPath, ending);
            // The end wakes the wait on another thread, which makes its timer after reading the clock: a move
            // made before that is not seen by the timer
            await clock.WaitForPendingTimersAsync(1, CancellationToken.None).WaitAsync(WaitLimit);
            clock.Advance(Retention);
            await waiting.WaitAsync(WaitLimit);

            Assert.True(queue.TryFindRecord(ended, out var record));
            Assert.Equal(
                ending == UnmatchedScanStatus.Completed ? UnmatchedScanStatus.Expired : ending,
                record!.Status);
        }

        // The worker's last resort when the Failed write did not go through ends a job too
        [Fact]
        public async Task PurgeWhenDueAsync_AJobForceFailedDuringTheWait_SetsTheTarget()
        {
            var clock = new MovableClock();
            var queue = CreateQueue(clock);
            var waiting = queue.PurgeWhenDueAsync(CancellationToken.None);
            var jobId = await queue.EnqueueJobIdAsync(RootFolderPath, Guid.NewGuid());

            queue.ForceFailed(jobId, "boom", UnmatchedScanFailureReason.ScanFailed);
            await clock.WaitForPendingTimersAsync(1, CancellationToken.None).WaitAsync(WaitLimit);
            clock.Advance(Retention);
            await waiting.WaitAsync(WaitLimit);

            Assert.False(queue.TryGetJob(jobId, out _));
        }

        [Fact]
        public async Task PurgeWhenDueAsync_Canceled_StopsWithoutPurgingAnything()
        {
            var clock = new MovableClock();
            var queue = CreateQueue(clock);
            await EndedAsync(queue, RootFolderPath, UnmatchedScanStatus.Completed);
            using var stop = new CancellationTokenSource();
            var waiting = queue.PurgeWhenDueAsync(stop.Token);

            await stop.CancelAsync();

            await Assert.ThrowsAnyAsync<OperationCanceledException>(() => waiting.WaitAsync(WaitLimit));
            Assert.Empty(DrainDropped(queue));
        }

        private static List<UnmatchedScanJobChange> DrainDropped(UnmatchedScanQueueService queue)
        {
            var changes = new List<UnmatchedScanJobChange>();
            // Only the drops: the starts of the jobs these tests make have their own tests
            while (queue.TryReadChange(out var change))
                if (change.Status is UnmatchedScanStatus.Replaced or UnmatchedScanStatus.Expired) changes.Add(change);
            return changes;
        }

        private static async Task<Guid> EndedAsync(UnmatchedScanQueueService queue, string path, string ending)
        {
            var jobExternalId = Guid.NewGuid();
            var jobId = await queue.EnqueueJobIdAsync(path, jobExternalId);
            if (ending == UnmatchedScanStatus.Canceled) queue.Cancel(jobExternalId);
            else
                queue.UpdateJob(
                    jobId,
                    ending,
                    ending == UnmatchedScanStatus.Completed ? new List<UnmatchedFileResult>() : null,
                    error: ending == UnmatchedScanStatus.Failed ? "boom" : null);
            return jobExternalId;
        }

        private static UnmatchedScanQueueService CreateQueue(TimeProvider clock) =>
            UnmatchedScanQueueEvents.CreateObserved(
                NullLogger<UnmatchedScanQueueService>.Instance,
                new Mock<IFileSystemSemanticsResolver>().Object,
                clock);
    }
}
