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
using Listenarr.Application.Realtime.JobEvents;
using Listenarr.Tests.Common;
using Microsoft.Extensions.Logging.Abstractions;

namespace Listenarr.Tests.Features.Application.Audiobooks.Jobs
{
    // A start, by what the server knows of its id and by whether it is the tab's first send or its resend
    // (spec revision 25). A joining start is kept under its own id as long as the scan it joined, so its
    // resend never starts a second scan
    [Trait("Area", "Jobs")]
    [Trait("Name", "UnmatchedScanQueueResendTests")]
    [Trait("Category", "Application")]
    public sealed class UnmatchedScanQueueResendTests : BaseTests
    {
        private const string RootFolderPath = "/library/import";
        private const string OtherFolderPath = "/library/other";
        private const string ScanFailure = "The scan failed";
        private static readonly JobEventOrigin FirstTab = new("browser-1", "session-1");
        private static readonly JobEventOrigin OtherBrowser = new("browser-2", "session-3");

        [Theory]
        [InlineData(false)]
        [InlineData(true)]
        public async Task UnknownId_StartsTheSameOnTheFirstSendAndOnAResend(bool resend)
        {
            var queue = CreateQueue(new MovableClock());
            var scan = Guid.NewGuid();

            var start = await queue.EnqueueAsync(RootFolderPath, scan, FirstTab, resend);

            Assert.Equal(scan, start.JobExternalId);
            Assert.Equal(UnmatchedScanStartOutcome.Started, start.Outcome);
            Assert.True(queue.TryFindJob(scan, out _));
        }

        [Fact]
        public async Task UnknownId_AResendIsLoggedAsOneWhoseFirstSendNeverArrived()
        {
            var logger = new RecordingLogger();
            var queue = new UnmatchedScanQueueService(logger, new Mock<IFileSystemSemanticsResolver>().Object);

            await queue.EnqueueAsync(RootFolderPath, Guid.NewGuid(), FirstTab, resend: false);
            Assert.DoesNotContain(logger.Messages, message => message.Contains("never arrived"));
            await queue.EnqueueAsync(OtherFolderPath, Guid.NewGuid(), FirstTab, resend: true);

            Assert.Single(logger.Messages, message => message.Contains("never arrived"));
        }

        [Theory]
        [InlineData(false)]
        [InlineData(true)]
        public async Task ActiveScansOwnId_SentAgain_AnswersThatScanWithNoActionAndNoEvent(bool resend)
        {
            var queue = CreateQueue(new MovableClock());
            var scan = Guid.NewGuid();
            await queue.EnqueueAsync(RootFolderPath, scan, FirstTab);
            queue.TakeEvents();

            var again = await queue.EnqueueAsync(RootFolderPath, scan, FirstTab, resend);

            Assert.Equal(scan, again.JobExternalId);
            Assert.Equal(UnmatchedScanStartOutcome.Started, again.Outcome);
            Assert.Empty(queue.TakeEvents());
            Assert.Single(queue.ListJobs());
        }

        [Theory]
        [InlineData(false)]
        [InlineData(true)]
        public async Task ActiveScansJoinedId_SentAgain_AnswersThatScanAsJoinedWithNoActionAndNoEvent(bool resend)
        {
            var queue = CreateQueue(new MovableClock());
            var (scan, joiner) = await StartAndJoinAsync(queue);
            queue.TakeEvents();

            var again = await queue.EnqueueAsync(RootFolderPath, joiner, OtherBrowser, resend);

            Assert.Equal(scan, again.JobExternalId);
            Assert.Equal(UnmatchedScanStartOutcome.Joined, again.Outcome);
            Assert.Empty(queue.TakeEvents());
            Assert.Single(queue.ListJobs());
        }

        [Theory]
        [InlineData(UnmatchedScanStatus.Completed)]
        [InlineData(UnmatchedScanStatus.Failed)]
        [InlineData(UnmatchedScanStatus.Canceled)]
        public async Task HeldEndedScansOwnId_FirstSendIsAnIdConflict_AResendIsToldHowItEnded(string status)
        {
            var queue = CreateQueue(new MovableClock());
            var scan = Guid.NewGuid();
            await queue.EnqueueAsync(RootFolderPath, scan, FirstTab);
            End(queue, scan, status);
            queue.TakeEvents();

            await Assert.ThrowsAsync<UnmatchedScanJobIdReusedException>(
                () => queue.EnqueueAsync(RootFolderPath, scan, FirstTab, resend: false));
            var ended = await Assert.ThrowsAsync<UnmatchedScanJobEndedException>(
                () => queue.EnqueueAsync(RootFolderPath, scan, FirstTab, resend: true));

            Assert.Equal(status, ended.Record.Status);
            Assert.Equal(status == UnmatchedScanStatus.Failed ? ScanFailure : null, ended.Record.ErrorReason);
            Assert.Null(ended.Record.ScanJobExternalId);
            Assert.Empty(queue.TakeEvents());
            Assert.Single(queue.ListJobs());
        }

        [Theory]
        [InlineData(UnmatchedScanStatus.Completed)]
        [InlineData(UnmatchedScanStatus.Failed)]
        [InlineData(UnmatchedScanStatus.Canceled)]
        public async Task HeldEndedScansJoinedId_FirstSendIsAnIdConflict_AResendIsToldHowTheJoinedScanEnded(string status)
        {
            var queue = CreateQueue(new MovableClock());
            var (scan, joiner) = await StartAndJoinAsync(queue);
            End(queue, scan, status);
            queue.TakeEvents();

            await Assert.ThrowsAsync<UnmatchedScanJobIdReusedException>(
                () => queue.EnqueueAsync(RootFolderPath, joiner, OtherBrowser, resend: false));
            var ended = await Assert.ThrowsAsync<UnmatchedScanJobEndedException>(
                () => queue.EnqueueAsync(RootFolderPath, joiner, OtherBrowser, resend: true));

            Assert.Equal(status, ended.Record.Status);
            Assert.Equal(status == UnmatchedScanStatus.Failed ? ScanFailure : null, ended.Record.ErrorReason);
            Assert.Equal(scan, ended.Record.ScanJobExternalId);
            Assert.Empty(queue.TakeEvents());
            Assert.Single(queue.ListJobs());
        }

        [Theory]
        [InlineData(false)]
        [InlineData(true)]
        public async Task ADroppedScansJoinedId_IsRecordedLikeTheScan_AndRefusedOnBothSends(bool resend)
        {
            var clock = new MovableClock();
            var queue = CreateQueue(clock);
            var (scan, joiner) = await StartAndJoinAsync(queue);
            End(queue, scan, UnmatchedScanStatus.Completed);

            clock.Advance(UnmatchedScanJob.RetainedFor + TimeSpan.FromMinutes(1));

            Assert.False(queue.TryFindJob(scan, out _));
            Assert.False(queue.TryFindJob(joiner, out _));
            Assert.True(queue.TryFindRecord(scan, out var ownRecord));
            Assert.True(queue.TryFindRecord(joiner, out var joinedRecord));
            Assert.Equal(UnmatchedScanStatus.Expired, joinedRecord!.Status);
            Assert.Equal(ownRecord!.RecordedAt, joinedRecord.RecordedAt);
            Assert.Equal(scan, joinedRecord.ScanJobExternalId);
            var ended = await Assert.ThrowsAsync<UnmatchedScanJobEndedException>(
                () => queue.EnqueueAsync(RootFolderPath, joiner, OtherBrowser, resend));
            Assert.Equal(scan, ended.Record.ScanJobExternalId);
        }

        [Fact]
        public async Task AJoinedId_OfAScanANewerScanReplaced_IsRecordedReplacedByThatScan()
        {
            var queue = CreateQueue(new MovableClock());
            var (scan, joiner) = await StartAndJoinAsync(queue);
            End(queue, scan, UnmatchedScanStatus.Completed);
            var newer = Guid.NewGuid();
            await queue.EnqueueAsync(RootFolderPath, newer, FirstTab);

            Assert.True(queue.TryFindRecord(joiner, out var record));
            Assert.Equal(UnmatchedScanStatus.Replaced, record!.Status);
            Assert.Equal(newer, record.ReplacedBy);
            Assert.Equal(scan, record.ScanJobExternalId);
        }

        [Fact]
        public async Task AJoinedId_IsFoundLikeTheScansOwnId_WhileTheScanIsHeld()
        {
            var queue = CreateQueue(new MovableClock());
            var (scan, joiner) = await StartAndJoinAsync(queue);

            Assert.True(queue.TryFindJob(joiner, out var found));
            Assert.Equal(scan, found!.JobExternalId);
            Assert.False(queue.TryFindRecord(joiner, out _));
        }

        [Theory]
        [InlineData(false)]
        [InlineData(true)]
        public async Task AnIdOfAnotherFoldersScan_OwnOrJoined_IsAnIdConflictOnBothSends(bool resend)
        {
            var queue = CreateQueue(new MovableClock());
            var (scan, joiner) = await StartAndJoinAsync(queue);

            await Assert.ThrowsAsync<UnmatchedScanJobExternalIdConflictException>(
                () => queue.EnqueueAsync(OtherFolderPath, scan, FirstTab, resend));
            await Assert.ThrowsAsync<UnmatchedScanJobExternalIdConflictException>(
                () => queue.EnqueueAsync(OtherFolderPath, joiner, OtherBrowser, resend));
        }

        [Theory]
        [InlineData(false)]
        [InlineData(true)]
        public async Task ARecordedId_IsRefusedAsEndedOnBothSends(bool resend)
        {
            var queue = CreateQueue(new MovableClock());
            var canceledBeforeItsStart = Guid.NewGuid();
            queue.Cancel(canceledBeforeItsStart, FirstTab);

            var ended = await Assert.ThrowsAsync<UnmatchedScanJobEndedException>(
                () => queue.EnqueueAsync(RootFolderPath, canceledBeforeItsStart, FirstTab, resend));

            Assert.Equal(UnmatchedScanStatus.Canceled, ended.Record.Status);
            Assert.Null(ended.Record.ScanJobExternalId);
        }

        [Fact]
        public async Task JoinedIds_AreBoundedPerScan_AJoinPastTheCapIsAnsweredButItsIdIsNotKept()
        {
            var queue = CreateQueue(new MovableClock());
            var scan = Guid.NewGuid();
            await queue.EnqueueAsync(RootFolderPath, scan, FirstTab);
            var joiners = Enumerable.Range(0, UnmatchedScanJob.MaxJoinedIds + 1).Select(_ => Guid.NewGuid()).ToList();
            foreach (var joiner in joiners)
                Assert.Equal(UnmatchedScanStartOutcome.Joined, (await queue.EnqueueAsync(RootFolderPath, joiner, OtherBrowser)).Outcome);

            Assert.True(queue.TryFindJob(joiners[0], out _));
            Assert.True(queue.TryFindJob(joiners[UnmatchedScanJob.MaxJoinedIds - 1], out _));
            Assert.False(queue.TryFindJob(joiners[UnmatchedScanJob.MaxJoinedIds], out _));
        }

        private static async Task<(Guid Scan, Guid Joiner)> StartAndJoinAsync(UnmatchedScanQueueService queue)
        {
            var scan = Guid.NewGuid();
            var joiner = Guid.NewGuid();
            await queue.EnqueueAsync(RootFolderPath, scan, FirstTab);
            var joined = await queue.EnqueueAsync(RootFolderPath, joiner, OtherBrowser);
            Assert.Equal(UnmatchedScanStartOutcome.Joined, joined.Outcome);
            Assert.Equal(scan, joined.JobExternalId);
            return (scan, joiner);
        }

        private static void End(UnmatchedScanQueueService queue, Guid scan, string status)
        {
            Assert.True(queue.TryFindJob(scan, out var job));
            switch (status)
            {
                case UnmatchedScanStatus.Canceled:
                    queue.Cancel(scan, FirstTab);
                    break;
                case UnmatchedScanStatus.Failed:
                    queue.UpdateJob(job!.Id, UnmatchedScanStatus.Failed, error: "boom", errorReason: ScanFailure);
                    break;
                default:
                    queue.UpdateJob(job!.Id, UnmatchedScanStatus.Completed, new List<UnmatchedFileResult>());
                    break;
            }
        }

        private static UnmatchedScanQueueService CreateQueue(TimeProvider clock) =>
            UnmatchedScanQueueEvents.CreateObserved(
                NullLogger<UnmatchedScanQueueService>.Instance,
                new Mock<IFileSystemSemanticsResolver>().Object,
                clock);

        private sealed class RecordingLogger : ILogger<UnmatchedScanQueueService>
        {
            public List<string> Messages { get; } = [];

            public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;

            public bool IsEnabled(LogLevel logLevel) => true;

            public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter) =>
                Messages.Add(formatter(state, exception));
        }
    }
}
