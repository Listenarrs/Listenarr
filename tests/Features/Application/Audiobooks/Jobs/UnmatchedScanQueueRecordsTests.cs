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
    // The server answers for every job it ever had: one it no longer holds leaves a record of what
    // became of it (replaced by a newer scan, expired, or ended as it was)
    [Trait("Area", "Jobs")]
    [Trait("Name", "UnmatchedScanQueueRecordsTests")]
    [Trait("Category", "Application")]
    public sealed class UnmatchedScanQueueRecordsTests : BaseTests
    {
        private const string RootFolderPath = "/library/import";
        private const string OtherFolderPath = "/library/other";

        [Fact]
        public async Task EnqueueAsync_ANewerScanOfTheFolder_RecordsTheOlderIdReplacedByTheNewerOne()
        {
            var queue = CreateQueue(new MovableClock());
            var older = await CompleteAsync(queue, RootFolderPath);
            var newer = await CompleteAsync(queue, RootFolderPath);

            Assert.False(queue.TryFindJob(older, out _));
            Assert.True(queue.TryFindRecord(older, out var record));
            Assert.Equal(UnmatchedScanStatus.Replaced, record!.Status);
            Assert.Equal(newer, record.ReplacedBy);
            Assert.Null(record.ErrorReason);
        }

        [Fact]
        public async Task EnqueueAsync_TheIdOfAReplacedJob_IsRefusedWithItsRecord()
        {
            var queue = CreateQueue(new MovableClock());
            var older = await CompleteAsync(queue, RootFolderPath);
            var newer = await CompleteAsync(queue, RootFolderPath);

            var refusal = await Assert.ThrowsAsync<UnmatchedScanJobEndedException>(
                () => queue.EnqueueAsync(RootFolderPath, older));

            Assert.Equal(older, refusal.JobExternalId);
            Assert.Equal(UnmatchedScanStatus.Replaced, refusal.Record.Status);
            Assert.Equal(newer, refusal.Record.ReplacedBy);
        }

        [Fact]
        public async Task EnqueueAsync_ANewerScanOfAnotherFolder_RecordsNothingForTheFirst()
        {
            var queue = CreateQueue(new MovableClock());
            var first = await CompleteAsync(queue, RootFolderPath);
            await CompleteAsync(queue, OtherFolderPath);

            Assert.True(queue.TryFindJob(first, out _));
            Assert.False(queue.TryFindRecord(first, out _));
        }

        [Fact]
        public async Task PurgeExpired_ACompletedJob_IsRecordedExpired()
        {
            var clock = new MovableClock();
            var queue = CreateQueue(clock);
            var jobExternalId = await CompleteAsync(queue, RootFolderPath);
            clock.Advance(UnmatchedScanJob.RetainedFor + TimeSpan.FromMinutes(1));

            Assert.False(queue.TryFindJob(jobExternalId, out _));

            Assert.True(queue.TryFindRecord(jobExternalId, out var record));
            Assert.Equal(UnmatchedScanStatus.Expired, record!.Status);
            Assert.Null(record.ReplacedBy);
        }

        [Fact]
        public async Task PurgeExpired_AFailedJob_IsRecordedFailedWithItsReason()
        {
            var clock = new MovableClock();
            var queue = CreateQueue(clock);
            var jobExternalId = (await queue.EnqueueAsync(RootFolderPath, Guid.NewGuid())).JobExternalId;
            Assert.True(queue.TryFindJob(jobExternalId, out var job));
            queue.UpdateJob(job!.Id, UnmatchedScanStatus.Failed, error: "boom", errorReason: UnmatchedScanFailureReason.FolderChanged);
            clock.Advance(UnmatchedScanJob.RetainedFor + TimeSpan.FromMinutes(1));

            Assert.False(queue.TryFindJob(jobExternalId, out _));

            Assert.True(queue.TryFindRecord(jobExternalId, out var record));
            Assert.Equal(UnmatchedScanStatus.Failed, record!.Status);
            Assert.Equal(UnmatchedScanFailureReason.FolderChanged, record.ErrorReason);
        }

        [Fact]
        public async Task PurgeExpired_ACanceledJob_IsRecordedCanceled()
        {
            var clock = new MovableClock();
            var queue = CreateQueue(clock);
            var jobExternalId = (await queue.EnqueueAsync(RootFolderPath, Guid.NewGuid())).JobExternalId;
            queue.Cancel(jobExternalId);
            clock.Advance(UnmatchedScanJob.RetainedFor + TimeSpan.FromMinutes(1));

            Assert.False(queue.TryFindJob(jobExternalId, out _));

            Assert.True(queue.TryFindRecord(jobExternalId, out var record));
            Assert.Equal(UnmatchedScanStatus.Canceled, record!.Status);
        }

        [Fact]
        public async Task Cancel_AnIdWithARecord_AnswersTheRecordsStatusAndChangesNothing()
        {
            var clock = new MovableClock();
            var queue = CreateQueue(clock);
            var older = await CompleteAsync(queue, RootFolderPath);
            await CompleteAsync(queue, RootFolderPath);
            Assert.True(queue.TryFindRecord(older, out var before));
            clock.Advance(TimeSpan.FromMinutes(5));

            Assert.Equal(UnmatchedScanStatus.Replaced, queue.Cancel(older));

            Assert.True(queue.TryFindRecord(older, out var after));
            Assert.Equal(before, after);
            Assert.False(queue.TryReadStopped(out _));
        }

        [Fact]
        public async Task TryFindRecord_ARecordIsKeptADay_ThenForgotten()
        {
            var clock = new MovableClock();
            var queue = CreateQueue(clock);
            var older = await CompleteAsync(queue, RootFolderPath);
            await CompleteAsync(queue, RootFolderPath);

            clock.Advance(UnmatchedScanJobRecords.RetainedFor - TimeSpan.FromMinutes(1));
            Assert.True(queue.TryFindRecord(older, out _));

            clock.Advance(TimeSpan.FromMinutes(2));
            Assert.False(queue.TryFindRecord(older, out _));
        }

        [Fact]
        public async Task TryFindRecord_PastTheCapOfPreStartRecords_ForgetsTheOldestRecordFirst()
        {
            var clock = new MovableClock();
            var queue = CreateQueue(clock);
            var ids = Enumerable.Range(0, UnmatchedScanJobRecords.MaxPreStartRecords + 1).Select(_ => Guid.NewGuid()).ToList();
            foreach (var id in ids)
            {
                queue.Cancel(id);
                clock.Advance(TimeSpan.FromMilliseconds(1));
            }

            Assert.False(queue.TryFindRecord(ids[0], out _));
            Assert.True(queue.TryFindRecord(ids[1], out _));
            Assert.True(queue.TryFindRecord(ids[^1], out _));
            // The dropped id has no trace left, so its start runs; a kept one is still refused
            Assert.Equal(ids[0], (await queue.EnqueueAsync("/library/dropped", ids[0])).JobExternalId);
            await Assert.ThrowsAsync<UnmatchedScanJobEndedException>(() => queue.EnqueueAsync("/library/kept", ids[1]));
        }

        private static async Task<Guid> CompleteAsync(UnmatchedScanQueueService queue, string path)
        {
            var jobExternalId = (await queue.EnqueueAsync(path, Guid.NewGuid())).JobExternalId;
            Assert.True(queue.TryFindJob(jobExternalId, out var job));
            queue.UpdateJob(job!.Id, UnmatchedScanStatus.Completed, new List<UnmatchedFileResult>());
            return jobExternalId;
        }

        private static UnmatchedScanQueueService CreateQueue(TimeProvider clock) =>
            UnmatchedScanQueueEvents.CreateObserved(
                NullLogger<UnmatchedScanQueueService>.Instance,
                new Mock<IFileSystemSemanticsResolver>().Object,
                clock);
    }
}
