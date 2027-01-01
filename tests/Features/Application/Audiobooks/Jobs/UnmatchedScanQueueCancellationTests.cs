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
    [Trait("Area", "Jobs")]
    [Trait("Name", "UnmatchedScanQueueCancellationTests")]
    [Trait("Category", "Application")]
    public sealed class UnmatchedScanQueueCancellationTests : BaseTests
    {
        private const string RootFolderPath = "/library/import";

        [Fact]
        public async Task Cancel_QueuedJob_IsCanceledAndSignalsItsToken()
        {
            var queue = CreateQueue();
            var jobId = await queue.EnqueueAsync(RootFolderPath);

            var found = queue.TryCancelById(jobId, out var job);

            Assert.True(found);
            Assert.NotNull(job);
            Assert.Equal(UnmatchedScanStatus.Canceled, job.Status);
            Assert.NotNull(job.CompletedAt);
            Assert.True(job.CancellationToken.IsCancellationRequested);
        }

        [Fact]
        public async Task Cancel_RunningJob_LateResultsDoNotReplaceTheCancellation()
        {
            var queue = CreateQueue();
            var jobId = await queue.EnqueueAsync(RootFolderPath);
            queue.UpdateJob(jobId, UnmatchedScanStatus.Processing);

            queue.TryCancelById(jobId, out _);
            queue.UpdateJob(jobId, UnmatchedScanStatus.Completed, new List<UnmatchedFileResult> { new() { FullPath = "/library/import/book.m4b" } });

            Assert.True(queue.TryGetJob(jobId, out var job));
            Assert.Equal(UnmatchedScanStatus.Canceled, job!.Status);
            Assert.Null(job.Results);
            Assert.False(queue.TryGetLastJobForPath(RootFolderPath, out _));
        }

        // An ended job answers its real status, whatever it is: a cancel never rewrites it
        [Theory]
        [InlineData(UnmatchedScanStatus.Completed)]
        [InlineData(UnmatchedScanStatus.Failed)]
        public async Task Cancel_AnEndedJob_AnswersItsRealStatus(string status)
        {
            var queue = CreateQueue();
            var jobExternalId = Guid.NewGuid();
            var jobId = await queue.EnqueueJobIdAsync(RootFolderPath, jobExternalId);
            queue.UpdateJob(jobId, status, new List<UnmatchedFileResult>());

            Assert.Equal(status, queue.Cancel(jobExternalId));
            Assert.True(queue.TryGetJob(jobId, out var job));
            Assert.False(job!.CancellationToken.IsCancellationRequested);
            Assert.False(queue.TryReadStopped(out _));
            // A completed scan stays its folder's results
            if (status == UnmatchedScanStatus.Completed)
                Assert.True(queue.TryGetLastJobForPath(RootFolderPath, out _));

            // The cancel changed nothing: a resent start is told how the job ended
            var ended = await Assert.ThrowsAsync<UnmatchedScanJobEndedException>(
                () => queue.EnqueueAsync(RootFolderPath, jobExternalId, resend: true));
            Assert.Equal(status, ended.Record.Status);
        }

        [Fact]
        public async Task Cancel_AKnownActiveJob_AnswersCanceled()
        {
            var queue = CreateQueue();
            var jobExternalId = Guid.NewGuid();
            await queue.EnqueueAsync(RootFolderPath, jobExternalId);

            Assert.Equal(UnmatchedScanStatus.Canceled, queue.Cancel(jobExternalId));
            Assert.True(queue.TryReadStopped(out _));
        }

        [Fact]
        public async Task EnqueueAsync_ACanceledJobsExternalIdAgain_IsToldItWasCanceled_OnAResend()
        {
            var queue = CreateQueue();
            var jobExternalId = Guid.NewGuid();
            await queue.EnqueueAsync(RootFolderPath, jobExternalId);
            queue.Cancel(jobExternalId);

            // The job is known under that id: the resend is told how it ended, not answered as a start
            var ended = await Assert.ThrowsAsync<UnmatchedScanJobEndedException>(
                () => queue.EnqueueAsync(RootFolderPath, jobExternalId, resend: true));
            Assert.Equal(UnmatchedScanStatus.Canceled, ended.Record.Status);
        }

        [Fact]
        public async Task EnqueueAsync_AfterCancellation_StartsANewJobForTheSameFolder()
        {
            var queue = CreateQueue();
            var canceledJobId = await queue.EnqueueAsync(RootFolderPath);
            queue.TryCancelById(canceledJobId, out _);

            var nextJobId = await queue.EnqueueAsync(RootFolderPath);

            Assert.NotEqual(canceledJobId, nextJobId);
        }

        private static UnmatchedScanQueueService CreateQueue() =>
            UnmatchedScanQueueEvents.CreateObserved(
                NullLogger<UnmatchedScanQueueService>.Instance,
                new Mock<IFileSystemSemanticsResolver>().Object);

        // Every job it cancels, waiting or running, is handed to the worker at once, to announce it,
        // and only that once: a job already ended (or already canceled) is handed over by no cancel
        [Theory]
        [InlineData(UnmatchedScanStatus.Queued, true)]
        [InlineData(UnmatchedScanStatus.Processing, true)]
        [InlineData(UnmatchedScanStatus.Completed, false)]
        [InlineData(UnmatchedScanStatus.Failed, false)]
        [InlineData(UnmatchedScanStatus.Canceled, false)]
        public async Task Cancel_IsHandedOverToBeAnnouncedOnlyForAJobItCancels(string status, bool handedOver)
        {
            var queue = UnmatchedScanQueueEvents.CreateObserved(
                NullLogger<UnmatchedScanQueueService>.Instance,
                new Mock<IFileSystemSemanticsResolver>().Object);
            var jobId = await queue.EnqueueAsync(RootFolderPath);
            if (status == UnmatchedScanStatus.Canceled) queue.TryCancelById(jobId, out _);
            else if (status != UnmatchedScanStatus.Queued) queue.UpdateJob(jobId, status);
            // What canceling it first handed over is not under test
            while (queue.TryReadStopped(out _)) { }

            Assert.True(queue.TryCancelById(jobId, out var canceledJob));

            Assert.Equal(handedOver, queue.TryReadStopped(out var announced));
            if (handedOver) Assert.Same(canceledJob, announced);
            Assert.False(queue.TryReadStopped(out _));
        }
    }
}
