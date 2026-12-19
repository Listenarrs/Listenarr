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
    // The page gives up on a start the server never answered and says so: the job ends Failed, not
    // Canceled, even if the start reaches the server later
    [Trait("Area", "Jobs")]
    [Trait("Name", "UnmatchedScanQueueFailTests")]
    [Trait("Category", "Application")]
    public sealed class UnmatchedScanQueueFailTests : BaseTests
    {
        private const string RootFolderPath = "/library/import";
        private const string Reason = UnmatchedScanFailureReason.StartUnanswered;

        [Theory]
        [InlineData(UnmatchedScanStatus.Queued)]
        [InlineData(UnmatchedScanStatus.Processing)]
        public async Task Fail_AnActiveJob_EndsItFailedWithTheReasonAndStopsItsWork(string status)
        {
            var queue = CreateQueue();
            var jobExternalId = Guid.NewGuid();
            var jobId = await queue.EnqueueJobIdAsync(RootFolderPath, jobExternalId);
            if (status == UnmatchedScanStatus.Processing) queue.UpdateJob(jobId, UnmatchedScanStatus.Processing);

            Assert.Equal(UnmatchedScanStatus.Failed, queue.Fail(jobExternalId, Reason));

            Assert.True(queue.TryFindJob(jobExternalId, out var job));
            var snapshot = job!.Snapshot();
            Assert.Equal(UnmatchedScanStatus.Failed, snapshot.Status);
            Assert.Equal(Reason, snapshot.ErrorReason);
            Assert.False(string.IsNullOrWhiteSpace(snapshot.Error));
            Assert.NotNull(snapshot.CompletedAt);
            Assert.NotNull(snapshot.ExpiresAt);
            Assert.True(job.CancellationToken.IsCancellationRequested);
        }

        [Fact]
        public async Task Fail_AnActiveJob_HandsItOverOnce_ForTheWorkersAnnouncer()
        {
            var queue = CreateQueue();
            var jobExternalId = (await queue.EnqueueAsync(RootFolderPath, Guid.NewGuid())).JobExternalId;

            queue.Fail(jobExternalId, Reason);
            queue.Fail(jobExternalId, Reason);
            queue.Cancel(jobExternalId);

            Assert.True(queue.TryReadStopped(out var announced));
            Assert.Equal(jobExternalId, announced!.JobExternalId);
            Assert.Equal(UnmatchedScanStatus.Failed, announced.Snapshot().Status);
            Assert.False(queue.TryReadStopped(out _));
        }

        [Fact]
        public async Task Fail_AJobTheWorkerStillReportsOn_StaysFailedWhateverItWritesLater()
        {
            var queue = CreateQueue();
            var jobExternalId = Guid.NewGuid();
            var jobId = await queue.EnqueueJobIdAsync(RootFolderPath, jobExternalId);
            queue.Fail(jobExternalId, Reason);

            queue.UpdateJob(jobId, UnmatchedScanStatus.Processing);
            queue.UpdateJob(jobId, UnmatchedScanStatus.Completed, new List<UnmatchedFileResult> { new() { FullPath = "/library/import/book.m4b" } });
            queue.UpdateJob(jobId, UnmatchedScanStatus.Failed, error: "the scan's own", errorReason: UnmatchedScanFailureReason.ScanFailed);

            Assert.True(queue.TryFindJob(jobExternalId, out var job));
            var snapshot = job!.Snapshot();
            Assert.Equal(UnmatchedScanStatus.Failed, snapshot.Status);
            Assert.Equal(Reason, snapshot.ErrorReason);
            Assert.Null(snapshot.Results);
            Assert.False(queue.TryGetLastJobForPath(RootFolderPath, out _));
        }

        [Theory]
        [InlineData(UnmatchedScanStatus.Completed)]
        [InlineData(UnmatchedScanStatus.Failed)]
        [InlineData(UnmatchedScanStatus.Canceled)]
        public async Task Fail_AnEndedJob_AnswersItsStatusAndChangesNothing(string ending)
        {
            var queue = CreateQueue();
            var jobExternalId = Guid.NewGuid();
            var jobId = await queue.EnqueueJobIdAsync(RootFolderPath, jobExternalId);
            if (ending == UnmatchedScanStatus.Canceled) queue.Cancel(jobExternalId);
            else
                queue.UpdateJob(
                    jobId,
                    ending,
                    ending == UnmatchedScanStatus.Completed ? new List<UnmatchedFileResult>() : null,
                    error: ending == UnmatchedScanStatus.Failed ? "boom" : null,
                    errorReason: ending == UnmatchedScanStatus.Failed ? UnmatchedScanFailureReason.FolderChanged : null);
            while (queue.TryReadStopped(out _)) { }
            Assert.True(queue.TryFindJob(jobExternalId, out var job));
            var before = job!.Snapshot();

            Assert.Equal(ending, queue.Fail(jobExternalId, Reason));

            Assert.Equal(before, job.Snapshot());
            Assert.False(queue.TryReadStopped(out _));
        }

        [Fact]
        public async Task Fail_AnIdWithARecord_AnswersTheRecordsStatusAndChangesNothing()
        {
            var queue = CreateQueue();
            var older = (await queue.EnqueueAsync(RootFolderPath, Guid.NewGuid())).JobExternalId;
            queue.UpdateJob(queue.TryFindJob(older, out var olderJob) ? olderJob!.Id : Guid.Empty, UnmatchedScanStatus.Completed, new List<UnmatchedFileResult>());
            var newer = (await queue.EnqueueAsync(RootFolderPath, Guid.NewGuid())).JobExternalId;
            Assert.True(queue.TryFindJob(newer, out var newerJob));
            queue.UpdateJob(newerJob!.Id, UnmatchedScanStatus.Completed, new List<UnmatchedFileResult>());
            Assert.True(queue.TryFindRecord(older, out var before));

            Assert.Equal(UnmatchedScanStatus.Replaced, queue.Fail(older, Reason));

            Assert.True(queue.TryFindRecord(older, out var after));
            Assert.Equal(before, after);
            Assert.False(queue.TryReadStopped(out _));
        }

        [Fact]
        public async Task Fail_AnIdNoJobHas_IsRecordedFailed_AndItsLaterStartIsRefused()
        {
            var queue = CreateQueue();
            var jobExternalId = Guid.NewGuid();

            Assert.Equal(UnmatchedScanStatus.Failed, queue.Fail(jobExternalId, Reason));

            Assert.False(queue.TryFindJob(jobExternalId, out _));
            Assert.True(queue.TryFindRecord(jobExternalId, out var record));
            Assert.Equal(UnmatchedScanStatus.Failed, record!.Status);
            Assert.Equal(Reason, record.ErrorReason);
            Assert.False(queue.TryReadStopped(out _));
            var refusal = await Assert.ThrowsAsync<UnmatchedScanJobEndedException>(
                () => queue.EnqueueAsync(RootFolderPath, jobExternalId));
            Assert.Equal(UnmatchedScanStatus.Failed, refusal.Record.Status);
            Assert.Equal(Reason, refusal.Record.ErrorReason);
            Assert.False(queue.Reader.TryRead(out _));
        }

        // A cancel of an id the server knows nothing of is final too, and a fail after it changes nothing
        [Fact]
        public void Fail_AfterACancelBeforeStart_AnswersCanceled()
        {
            var queue = CreateQueue();
            var jobExternalId = Guid.NewGuid();
            queue.Cancel(jobExternalId);

            Assert.Equal(UnmatchedScanStatus.Canceled, queue.Fail(jobExternalId, Reason));

            Assert.True(queue.TryFindRecord(jobExternalId, out var record));
            Assert.Equal(UnmatchedScanStatus.Canceled, record!.Status);
        }

        [Fact]
        public void Fail_TheEmptyId_AnswersFailedWithoutARecord()
        {
            var queue = CreateQueue();

            Assert.Equal(UnmatchedScanStatus.Failed, queue.Fail(Guid.Empty, Reason));

            Assert.False(queue.TryFindRecord(Guid.Empty, out _));
        }

        [Fact]
        public async Task PurgeExpired_AJobFailedByThePage_IsRecordedFailedWithItsReason()
        {
            var clock = new MovableClock();
            var queue = CreateQueue(clock);
            var jobExternalId = (await queue.EnqueueAsync(RootFolderPath, Guid.NewGuid())).JobExternalId;
            queue.Fail(jobExternalId, Reason);
            clock.Advance(UnmatchedScanJob.RetainedFor + TimeSpan.FromMinutes(1));

            Assert.False(queue.TryFindJob(jobExternalId, out _));

            Assert.True(queue.TryFindRecord(jobExternalId, out var record));
            Assert.Equal(UnmatchedScanStatus.Failed, record!.Status);
            Assert.Equal(Reason, record.ErrorReason);
        }

        [Theory]
        [InlineData(Reason, true)]
        [InlineData("scan-failed", false)]
        [InlineData("", false)]
        [InlineData(null, false)]
        public void IsReportedByPage_OnlyTheCodesAPageMaySend(string? reason, bool known)
        {
            Assert.Equal(known, UnmatchedScanFailureReason.IsReportedByPage(reason));
        }

        private static UnmatchedScanQueueService CreateQueue(TimeProvider? clock = null) =>
            UnmatchedScanQueueEvents.CreateObserved(
                NullLogger<UnmatchedScanQueueService>.Instance,
                new Mock<IFileSystemSemanticsResolver>().Object,
                clock);
    }
}
