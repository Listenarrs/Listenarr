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
    // A cancel is final whenever it arrives: one that gets there before its start (the page canceled
    // while the start was still in flight) is remembered, and the start is refused
    [Trait("Area", "Jobs")]
    [Trait("Name", "UnmatchedScanQueueCancelBeforeStartTests")]
    [Trait("Category", "Application")]
    public sealed class UnmatchedScanQueueCancelBeforeStartTests : BaseTests
    {
        private const string RootFolderPath = "/library/import";
        private const string OtherFolderPath = "/library/other";
        private const int CancelsRemembered = 1000;
        private const int RaceIterations = 300;

        [Fact]
        public void Cancel_AnIdNoJobHas_AnswersCanceledWithoutAJobOrAnEvent()
        {
            var queue = CreateQueue(new MovableClock());
            var jobExternalId = Guid.NewGuid();

            Assert.Equal(UnmatchedScanStatus.Canceled, queue.Cancel(jobExternalId));

            Assert.False(queue.TryFindJob(jobExternalId, out _));
            Assert.False(queue.Canceled.TryRead(out _));
            Assert.False(queue.Reader.TryRead(out _));
        }

        [Fact]
        public async Task EnqueueAsync_AfterItsCancel_IsRefusedAndCreatesNoJobNorJoinsAny()
        {
            var queue = CreateQueue(new MovableClock());
            // Another start of the same folder runs: the refused one must not join it
            var running = await queue.EnqueueAsync(RootFolderPath, Guid.NewGuid());
            Assert.True(queue.Reader.TryRead(out _));
            var canceledBeforeStart = Guid.NewGuid();
            queue.Cancel(canceledBeforeStart);

            var refusal = await Assert.ThrowsAsync<UnmatchedScanJobCanceledException>(
                () => queue.EnqueueAsync(RootFolderPath, canceledBeforeStart));

            Assert.Equal(canceledBeforeStart, refusal.JobExternalId);
            Assert.False(queue.TryFindJob(canceledBeforeStart, out _));
            Assert.False(queue.Reader.TryRead(out _));
            Assert.True(queue.TryFindJob(running, out var runningJob));
            Assert.Equal(UnmatchedScanStatus.Queued, runningJob!.Snapshot().Status);
        }

        // A smoke test of the real interleaving, not a proof: whichever of the two gets the gate
        // first, the cancel stands (a job that exists is canceled and its token signaled, one that
        // does not is never made). Each order is covered deterministically by the tests above
        [Fact]
        public async Task CancelAndEnqueueAsync_OfTheSameIdAtTheSameTime_NeverLeaveARunningJob()
        {
            for (var iteration = 0; iteration < RaceIterations; iteration++)
            {
                var queue = CreateQueue(new MovableClock());
                var jobExternalId = Guid.NewGuid();
                using var bothReady = new Barrier(2);

                var cancel = Task.Run(() =>
                {
                    bothReady.SignalAndWait();
                    return queue.Cancel(jobExternalId);
                });
                var start = Task.Run(async () =>
                {
                    bothReady.SignalAndWait();
                    try
                    {
                        await queue.EnqueueAsync(RootFolderPath, jobExternalId);
                        return true;
                    }
                    catch (UnmatchedScanJobCanceledException)
                    {
                        return false;
                    }
                });
                await Task.WhenAll(cancel, start);

                Assert.Equal(UnmatchedScanStatus.Canceled, await cancel);
                if (await start)
                {
                    Assert.True(queue.TryFindJob(jobExternalId, out var job));
                    var snapshot = job!.Snapshot();
                    Assert.Equal(UnmatchedScanStatus.Canceled, snapshot.Status);
                    Assert.True(job.CancellationToken.IsCancellationRequested);
                }
                else
                {
                    Assert.False(queue.TryFindJob(jobExternalId, out _));
                }
            }
        }

        [Theory]
        [InlineData(59, true)]
        [InlineData(61, false)]
        public async Task EnqueueAsync_TheCancelIsRememberedForAnHour(int minutesLater, bool refused)
        {
            var clock = new MovableClock();
            var queue = CreateQueue(clock);
            var jobExternalId = Guid.NewGuid();
            queue.Cancel(jobExternalId);
            clock.Advance(TimeSpan.FromMinutes(minutesLater));

            if (refused)
                await Assert.ThrowsAsync<UnmatchedScanJobCanceledException>(
                    () => queue.EnqueueAsync(RootFolderPath, jobExternalId));
            else
                Assert.Equal(jobExternalId, await queue.EnqueueAsync(RootFolderPath, jobExternalId));
        }

        [Fact]
        public async Task Cancel_PastTheCap_ForgetsTheOldestCancelFirst()
        {
            var clock = new MovableClock();
            var queue = CreateQueue(clock);
            var ids = Enumerable.Range(0, CancelsRemembered + 1).Select(_ => Guid.NewGuid()).ToList();
            foreach (var id in ids)
            {
                queue.Cancel(id);
                // Distinct times, so which one is the oldest is not a tie
                clock.Advance(TimeSpan.FromMilliseconds(1));
            }

            // The first one was dropped to make room for the 1001st: its start runs
            Assert.Equal(ids[0], await queue.EnqueueAsync(OtherFolderPath, ids[0]));
            await Assert.ThrowsAsync<UnmatchedScanJobCanceledException>(
                () => queue.EnqueueAsync(RootFolderPath, ids[1]));
            await Assert.ThrowsAsync<UnmatchedScanJobCanceledException>(
                () => queue.EnqueueAsync(RootFolderPath, ids[CancelsRemembered]));
        }

        [Fact]
        public async Task Cancel_OfAnEmptyId_AnswersCanceledWithoutTakingARememberedSlot()
        {
            var clock = new MovableClock();
            var queue = CreateQueue(clock);
            var ids = Enumerable.Range(0, CancelsRemembered).Select(_ => Guid.NewGuid()).ToList();
            foreach (var id in ids)
            {
                queue.Cancel(id);
                clock.Advance(TimeSpan.FromMilliseconds(1));
            }

            Assert.Equal(UnmatchedScanStatus.Canceled, queue.Cancel(Guid.Empty));

            // The cap was not reached by the empty id: the oldest cancel still stands
            await Assert.ThrowsAsync<UnmatchedScanJobCanceledException>(
                () => queue.EnqueueAsync(RootFolderPath, ids[0]));
        }

        [Fact]
        public async Task Cancel_AfterSomeCancelsExpired_ForgetsOnlyTheExpiredOnes()
        {
            var clock = new MovableClock();
            var queue = CreateQueue(clock);
            var old = Guid.NewGuid();
            var recent = Guid.NewGuid();
            queue.Cancel(old);
            clock.Advance(TimeSpan.FromMinutes(40));
            queue.Cancel(recent);
            clock.Advance(TimeSpan.FromMinutes(30));

            Assert.Equal(old, await queue.EnqueueAsync(RootFolderPath, old));
            await Assert.ThrowsAsync<UnmatchedScanJobCanceledException>(
                () => queue.EnqueueAsync(OtherFolderPath, recent));
        }

        [Fact]
        public async Task Cancel_OfAJobThatExpired_AnswersCanceledAndRefusesItsLaterStart()
        {
            var clock = new MovableClock();
            var queue = CreateQueue(clock);
            var jobExternalId = await queue.EnqueueAsync(RootFolderPath, Guid.NewGuid());
            Assert.True(queue.Reader.TryRead(out var job));
            queue.UpdateJob(job!.Id, UnmatchedScanStatus.Completed, new List<UnmatchedFileResult>());
            clock.Advance(UnmatchedScanJob.RetainedFor + TimeSpan.FromMinutes(1));

            Assert.Equal(UnmatchedScanStatus.Canceled, queue.Cancel(jobExternalId));

            await Assert.ThrowsAsync<UnmatchedScanJobCanceledException>(
                () => queue.EnqueueAsync(RootFolderPath, jobExternalId));
        }

        [Fact]
        public async Task EnqueueAsync_StampsTheJobWithTheQueuesClock()
        {
            var clock = new MovableClock();
            clock.Advance(TimeSpan.FromDays(-30));
            var queue = CreateQueue(clock);

            var jobExternalId = await queue.EnqueueAsync(RootFolderPath, Guid.NewGuid());

            Assert.True(queue.TryFindJob(jobExternalId, out var job));
            Assert.Equal(clock.GetUtcNow().UtcDateTime, job!.Snapshot().EnqueuedAt);
        }

        private static UnmatchedScanQueueService CreateQueue(TimeProvider clock) =>
            new(
                NullLogger<UnmatchedScanQueueService>.Instance,
                new Mock<IFileSystemSemanticsResolver>().Object,
                clock);

        // A clock the test moves, so an hour passes without waiting
        private sealed class MovableClock : TimeProvider
        {
            private DateTimeOffset _now = DateTimeOffset.UtcNow;

            public override DateTimeOffset GetUtcNow() => _now;

            public void Advance(TimeSpan duration) => _now += duration;
        }
    }
}
