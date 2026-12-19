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
    // The queue is the producer of every unmatched scan event: each change is queued as a job event at the
    // point where it happens, with the id that fixes its place, who triggered it, and who acted on the scan
    [Trait("Name", "UnmatchedScanQueueJobEventTests")]
    [Trait("Category", "Application")]
    public sealed class UnmatchedScanQueueJobEventTests : BaseTests
    {
        private const string RootFolderPath = "/library/import";
        private const string OtherFolderPath = "/library/other";
        private static readonly JobEventOrigin FirstTab = new("browser-1", "session-1");
        private static readonly JobEventOrigin SecondTab = new("browser-1", "session-2");
        private static readonly JobEventOrigin OtherBrowser = new("browser-2", "session-3");

        [Fact]
        public async Task EveryChange_IsQueuedWithAnIdInTheOrderOfTheChanges()
        {
            var queue = CreateQueue();
            var jobExternalId = Guid.NewGuid();
            var jobId = await queue.EnqueueJobIdAsync(RootFolderPath, jobExternalId);
            queue.UpdateJob(jobId, UnmatchedScanStatus.Processing);
            queue.UpdateJob(jobId, UnmatchedScanStatus.Completed, new List<UnmatchedFileResult>());

            var events = queue.TakeEvents();

            Assert.Equal(
                [UnmatchedScanEventNames.JobChanged, UnmatchedScanEventNames.JobChanged, UnmatchedScanEventNames.Complete],
                events.Select(queuedEvent => queuedEvent.EventName));
            Assert.Equal([0L, 1L, 2L], events.Select(queuedEvent => queuedEvent.EventId.Count));
            Assert.All(events, queuedEvent =>
            {
                Assert.Equal(JobEventTypes.UnmatchedScan, queuedEvent.JobType);
                Assert.Equal(jobExternalId, queuedEvent.JobExternalId);
            });
        }

        [Fact]
        public async Task UpdateJob_Completed_QueuesOneCompleteEventWithTheCounts_AndARepeatQueuesNone()
        {
            var queue = CreateQueue();
            var jobId = await queue.EnqueueJobIdAsync(RootFolderPath, Guid.NewGuid());
            queue.TakeEvents();

            queue.UpdateJob(
                jobId,
                UnmatchedScanStatus.Completed,
                [new UnmatchedFileResult(), new UnmatchedFileResult()],
                warnings: ["one path was skipped"]);
            queue.UpdateJob(jobId, UnmatchedScanStatus.Completed, [new UnmatchedFileResult()]);

            var complete = Assert.Single(queue.TakeEvents());
            Assert.Equal(UnmatchedScanEventNames.Complete, complete.EventName);
            Assert.Equal(2, complete.Payload["count"]);
            Assert.Equal(1, complete.Payload["warningCount"]);
            Assert.Null(complete.TriggeredBy);
        }

        [Fact]
        public async Task UpdateJob_FailedAfterCompleted_QueuesNothing()
        {
            var queue = CreateQueue();
            var jobId = await queue.EnqueueJobIdAsync(RootFolderPath, Guid.NewGuid());
            queue.UpdateJob(jobId, UnmatchedScanStatus.Completed, []);
            queue.TakeEvents();

            queue.UpdateJob(jobId, UnmatchedScanStatus.Failed, error: "late", errorReason: UnmatchedScanFailureReason.ScanFailed);

            Assert.Empty(queue.TakeEvents());
        }

        [Fact]
        public async Task UpdateJob_Failed_QueuesOneCompleteEventWithTheReasonAndNeverThePrivateText()
        {
            var queue = CreateQueue();
            var jobId = await queue.EnqueueJobIdAsync(RootFolderPath, Guid.NewGuid());
            queue.TakeEvents();

            queue.UpdateJob(
                jobId,
                UnmatchedScanStatus.Failed,
                error: "/library/import became unavailable: worker secret",
                errorReason: UnmatchedScanFailureReason.FolderUnavailable);

            var complete = Assert.Single(queue.TakeEvents());
            Assert.Equal(UnmatchedScanFailureReason.FolderUnavailable, complete.Payload["errorReason"]);
            Assert.Equal(0, complete.Payload["count"]);
            Assert.DoesNotContain("worker secret", (string)complete.Payload["error"]!, StringComparison.Ordinal);
            Assert.Null(complete.TriggeredBy);
        }

        [Fact]
        public async Task ForceFailed_QueuesOneCompleteEvent_AndAnEndedJobQueuesNone()
        {
            var queue = CreateQueue();
            var jobId = await queue.EnqueueJobIdAsync(RootFolderPath, Guid.NewGuid());
            queue.TakeEvents();

            queue.ForceFailed(jobId, "boom", UnmatchedScanFailureReason.ScanFailed);
            queue.ForceFailed(jobId, "boom again", UnmatchedScanFailureReason.ScanFailed);

            var complete = Assert.Single(queue.TakeEvents());
            Assert.Equal(UnmatchedScanFailureReason.ScanFailed, complete.Payload["errorReason"]);
        }

        [Fact]
        public async Task Cancel_QueuesOneCompleteEventAtOnce_NamingTheCommandsIds_AndARepeatQueuesNone()
        {
            var queue = CreateQueue();
            var jobExternalId = (await queue.EnqueueAsync(RootFolderPath, Guid.NewGuid())).JobExternalId;
            queue.TakeEvents();

            var first = queue.Cancel(jobExternalId, FirstTab);
            var secondTabAnswer = queue.Cancel(jobExternalId, SecondTab);
            var otherBrowserAnswer = queue.Cancel(jobExternalId, OtherBrowser);

            Assert.Equal([UnmatchedScanStatus.Canceled, UnmatchedScanStatus.Canceled, UnmatchedScanStatus.Canceled], [first, secondTabAnswer, otherBrowserAnswer]);
            var complete = Assert.Single(queue.TakeEvents());
            Assert.Equal(true, complete.Payload["canceled"]);
            Assert.Equal(FirstTab, complete.TriggeredBy);
            Assert.Equal(FirstTab, complete.LastChangeBy);
        }

        [Fact]
        public async Task Fail_QueuesOneCompleteEventWithTheReasonThePageGave_NamingTheCommandsIds()
        {
            var queue = CreateQueue();
            var jobExternalId = (await queue.EnqueueAsync(RootFolderPath, Guid.NewGuid())).JobExternalId;
            queue.TakeEvents();

            queue.Fail(jobExternalId, UnmatchedScanFailureReason.StartUnanswered, FirstTab);
            queue.Fail(jobExternalId, UnmatchedScanFailureReason.StartUnanswered, SecondTab);

            var complete = Assert.Single(queue.TakeEvents());
            Assert.Equal(UnmatchedScanFailureReason.StartUnanswered, complete.Payload["errorReason"]);
            Assert.Equal(UnmatchedScanPublicError.StartUnansweredMessage, complete.Payload["error"]);
            Assert.Equal(FirstTab, complete.TriggeredBy);
        }

        [Fact]
        public async Task EnqueueAsync_RecordsTheStartsOriginAsTheJobsOrigin_AndNamesItInTheQueuedEvent()
        {
            var queue = CreateQueue();

            var jobExternalId = (await queue.EnqueueAsync(RootFolderPath, Guid.NewGuid(), FirstTab)).JobExternalId;

            Assert.True(queue.TryFindJob(jobExternalId, out var job));
            var actors = job!.Snapshot().Actors;
            Assert.Equal(FirstTab, actors.Origin);
            Assert.Empty(actors.JoinedBy);
            Assert.Null(actors.AcknowledgedBy);
            var queued = Assert.Single(queue.TakeEvents());
            Assert.Equal(FirstTab, queued.TriggeredBy);
            Assert.Equal(FirstTab, queued.Origin);
            Assert.Equal(FirstTab, queued.LastChangeBy);
        }

        [Fact]
        public async Task EnqueueAsync_AStartThatJoinsTheScan_AddsItsOriginToJoinedByOnce_AndQueuesOneChangedEventNamingTheJoiner()
        {
            var queue = CreateQueue();
            var scan = (await queue.EnqueueAsync(RootFolderPath, Guid.NewGuid(), FirstTab)).JobExternalId;
            queue.TakeEvents();

            var joined = await queue.EnqueueAsync(RootFolderPath, Guid.NewGuid(), OtherBrowser);
            // The same joiner again is no new join: nothing changes, no event
            await queue.EnqueueAsync(RootFolderPath, Guid.NewGuid(), OtherBrowser);
            var firstJoin = Assert.Single(queue.TakeEvents());
            await queue.EnqueueAsync(RootFolderPath, Guid.NewGuid(), SecondTab);
            var secondJoin = Assert.Single(queue.TakeEvents());

            Assert.Equal(UnmatchedScanStartOutcome.Joined, joined.Outcome);
            Assert.True(queue.TryFindJob(scan, out var job));
            Assert.Equal([OtherBrowser, SecondTab], job!.Snapshot().Actors.JoinedBy);
            Assert.Equal(FirstTab, job.Snapshot().Actors.Origin);
            Assert.Equal(UnmatchedScanEventNames.JobChanged, firstJoin.EventName);
            Assert.Equal(scan, firstJoin.JobExternalId);
            Assert.Equal(OtherBrowser, firstJoin.TriggeredBy);
            Assert.Equal(OtherBrowser, firstJoin.LastChangeBy);
            Assert.Equal(FirstTab, firstJoin.Origin);
            Assert.Equal(UnmatchedScanStatus.Queued, firstJoin.Payload["status"]);
            Assert.Equal(new[] { OtherBrowser }, Assert.IsAssignableFrom<IEnumerable<JobEventOrigin>>(firstJoin.Payload["joinedBy"]));
            Assert.Equal(new[] { OtherBrowser, SecondTab }, Assert.IsAssignableFrom<IEnumerable<JobEventOrigin>>(secondJoin.Payload["joinedBy"]));
            Assert.Equal(firstJoin.EventId.Count + 1, secondJoin.EventId.Count);
        }

        // The joining start's id is recorded nowhere: sent again once the joined scan ended, it starts a new scan
        [Fact]
        public async Task EnqueueAsync_AJoiningStartSentAgainAfterTheJoinedScanEnded_StartsANewScan()
        {
            var queue = CreateQueue();
            var scan = (await queue.EnqueueAsync(RootFolderPath, Guid.NewGuid(), FirstTab)).JobExternalId;
            var joiningId = Guid.NewGuid();
            var joined = await queue.EnqueueAsync(RootFolderPath, joiningId, OtherBrowser);
            queue.Cancel(scan, FirstTab);

            var again = await queue.EnqueueAsync(RootFolderPath, joiningId, OtherBrowser);

            Assert.Equal(scan, joined.JobExternalId);
            Assert.Equal(joiningId, again.JobExternalId);
            Assert.NotEqual(scan, again.JobExternalId);
            Assert.Equal(UnmatchedScanStartOutcome.Started, again.Outcome);
        }

        [Fact]
        public async Task EnqueueAsync_TheSameStartSentAgainByAnotherTab_ChangesNothing()
        {
            var queue = CreateQueue();
            var startId = Guid.NewGuid();
            var scan = (await queue.EnqueueAsync(RootFolderPath, startId, FirstTab)).JobExternalId;
            queue.TakeEvents();

            var again = await queue.EnqueueAsync(RootFolderPath, startId, SecondTab);

            Assert.Equal(scan, again.JobExternalId);
            Assert.True(queue.TryFindJob(scan, out var job));
            Assert.Empty(job!.Snapshot().Actors.JoinedBy);
            Assert.Empty(queue.TakeEvents());
        }

        [Fact]
        public async Task EventsAboutTheScan_CarryOriginJoinedByAcknowledgedByAndLastChangeBy()
        {
            var queue = CreateQueue();
            await queue.EnqueueAsync(OtherFolderPath, Guid.NewGuid());
            var waiting = (await queue.EnqueueAsync(RootFolderPath, Guid.NewGuid(), FirstTab)).JobExternalId;
            await queue.EnqueueAsync(RootFolderPath, Guid.NewGuid(), OtherBrowser);
            queue.Acknowledge(waiting, SecondTab);
            queue.TakeEvents();

            queue.Cancel(waiting, OtherBrowser);

            var complete = Assert.Single(queue.TakeEvents());
            Assert.Equal(FirstTab, complete.Origin);
            Assert.Equal(new[] { OtherBrowser }, Assert.IsAssignableFrom<IEnumerable<JobEventOrigin>>(complete.Payload["joinedBy"]));
            Assert.Equal(SecondTab, complete.Payload["acknowledgedBy"]);
            Assert.Equal(OtherBrowser, complete.LastChangeBy);
        }

        [Fact]
        public async Task Acknowledge_RecordsWhoAnsweredOnce_AndQueuesOneEventNamingThem()
        {
            var queue = CreateQueue();
            await queue.EnqueueAsync(OtherFolderPath, Guid.NewGuid());
            var waiting = (await queue.EnqueueAsync(RootFolderPath, Guid.NewGuid(), FirstTab)).JobExternalId;
            queue.TakeEvents();

            var first = queue.Acknowledge(waiting, SecondTab);
            var repeat = queue.Acknowledge(waiting, OtherBrowser);

            Assert.Equal(UnmatchedScanAcknowledgement.Recorded, first);
            Assert.Equal(UnmatchedScanAcknowledgement.AlreadyRecorded, repeat);
            Assert.True(queue.TryFindJob(waiting, out var job));
            Assert.Equal(SecondTab, job!.Snapshot().Actors.AcknowledgedBy);
            var changed = Assert.Single(queue.TakeEvents());
            Assert.Equal(UnmatchedScanEventNames.JobChanged, changed.EventName);
            Assert.Equal(UnmatchedScanStatus.Queued, changed.Payload["status"]);
            Assert.Equal(SecondTab, changed.TriggeredBy);
            Assert.Equal(SecondTab, changed.Payload["acknowledgedBy"]);
        }

        [Fact]
        public async Task Acknowledge_AnIdNothingIsKnownOf_IsUnknown_AndAnEndedScan_IsNotWaiting_WithoutEvents()
        {
            var queue = CreateQueue();
            var ended = (await queue.EnqueueAsync(RootFolderPath, Guid.NewGuid())).JobExternalId;
            queue.Cancel(ended);
            queue.TakeEvents();

            Assert.Equal(UnmatchedScanAcknowledgement.UnknownJob, queue.Acknowledge(Guid.NewGuid(), FirstTab));
            Assert.Equal(UnmatchedScanAcknowledgement.NotWaiting, queue.Acknowledge(ended, FirstTab));
            Assert.Empty(queue.TakeEvents());
        }

        [Theory]
        [InlineData(false, true)]
        [InlineData(true, false)]
        public async Task UpdateJob_ProcessingAScanThatWaited_IsSettledAutomaticallyOnlyIfNobodyAnswered(bool acknowledged, bool settledAutomatically)
        {
            var queue = CreateQueue();
            await queue.EnqueueAsync(OtherFolderPath, Guid.NewGuid());
            var waitingId = Guid.NewGuid();
            var waitingJobId = await queue.EnqueueJobIdAsync(RootFolderPath, waitingId, FirstTab);
            if (acknowledged) queue.Acknowledge(waitingId, SecondTab);
            queue.TakeEvents();

            queue.UpdateJob(waitingJobId, UnmatchedScanStatus.Processing);

            var processing = Assert.Single(queue.TakeEvents());
            Assert.Equal(UnmatchedScanStatus.Processing, processing.Payload["status"]);
            Assert.Equal(settledAutomatically, processing.Payload["settledAutomatically"]);
            // The server settled it itself: no browser's command caused this change
            Assert.Null(processing.TriggeredBy);
            Assert.Null(processing.LastChangeBy);
        }

        [Fact]
        public async Task UpdateJob_ProcessingAScanThatNeverWaited_IsNotSettledAutomatically()
        {
            var queue = CreateQueue();
            var jobId = await queue.EnqueueJobIdAsync(RootFolderPath, Guid.NewGuid(), FirstTab);
            queue.TakeEvents();

            queue.UpdateJob(jobId, UnmatchedScanStatus.Processing);

            Assert.Equal(false, Assert.Single(queue.TakeEvents()).Payload["settledAutomatically"]);
        }

        [Fact]
        public async Task ADropTheServerMakesItself_HasNoTriggeredBy()
        {
            var queue = CreateQueue();
            var older = (await queue.EnqueueAsync(RootFolderPath, Guid.NewGuid(), FirstTab)).JobExternalId;
            queue.Cancel(older, FirstTab);
            queue.TakeEvents();

            await queue.EnqueueAsync(RootFolderPath, Guid.NewGuid(), SecondTab);

            var events = queue.TakeEvents();
            var replaced = Assert.Single(events, queuedEvent => queuedEvent.JobExternalId == older);
            Assert.Equal(UnmatchedScanStatus.Replaced, replaced.Payload["status"]);
            Assert.Null(replaced.TriggeredBy);
            // The older scan's record keeps who acted on it
            Assert.True(queue.TryFindRecord(older, out var record));
            Assert.Equal(FirstTab, record!.Actors!.Origin);
        }

        [Fact]
        public async Task OnSent_RecordsTheEventAsTheScansLatestId_OnlyForward()
        {
            var queue = CreateQueue();
            var jobExternalId = (await queue.EnqueueAsync(RootFolderPath, Guid.NewGuid())).JobExternalId;
            var queued = queue.TakeEvents().Single();
            var later = queued with { EventId = new JobEventId(queued.EventId.BootTimestamp, queued.EventId.Count + 5) };

            queue.OnSent(later);
            queue.OnSent(queued);

            Assert.True(queue.TryFindJob(jobExternalId, out var job));
            Assert.Equal(later.EventId, job!.Snapshot().LatestEventId);
        }

        [Fact]
        public async Task OnSent_ForAScanTheQueueNoLongerHolds_RecordsItInTheRecord()
        {
            var queue = CreateQueue();
            var older = (await queue.EnqueueAsync(RootFolderPath, Guid.NewGuid())).JobExternalId;
            queue.Cancel(older);
            await queue.EnqueueAsync(RootFolderPath, Guid.NewGuid());
            var replaced = queue.TakeEvents().Single(queuedEvent => queuedEvent.Payload["status"] as string == UnmatchedScanStatus.Replaced);

            queue.OnSent(replaced);

            Assert.True(queue.TryFindRecord(older, out var record));
            Assert.Equal(replaced.EventId, record!.LatestEventId);
        }

        [Fact]
        public async Task ASnapshotAndAListing_CarryTheLatestSentEventIdAndWhoActed()
        {
            var queue = CreateQueue();
            var jobExternalId = (await queue.EnqueueAsync(RootFolderPath, Guid.NewGuid(), FirstTab)).JobExternalId;
            var queued = queue.TakeEvents().Single();
            queue.OnSent(queued);

            var listed = Assert.Single(queue.ListJobs());

            Assert.Equal(jobExternalId, listed.JobExternalId);
            Assert.Equal(queued.EventId, listed.LatestEventId);
            Assert.Equal(FirstTab, listed.Actors.Origin);
            Assert.Equal(FirstTab, listed.Actors.LastChangeBy);
        }

        [Fact]
        public void ACancelBeforeItsStart_IsRecordedWithTheCommandsIdsAsTheLastChange()
        {
            var queue = CreateQueue();
            var unknown = Guid.NewGuid();

            queue.Cancel(unknown, FirstTab);

            Assert.True(queue.TryFindRecord(unknown, out var record));
            Assert.Equal(FirstTab, record!.Actors!.LastChangeBy);
            Assert.Null(record.Actors.Origin);
            Assert.Empty(queue.TakeEvents());
        }

        [Fact]
        public async Task AFailureToQueueAnEvent_NeverBreaksTheChange()
        {
            var failing = new Mock<IJobEventQueue>();
            failing.Setup(events => events.Enqueue(
                    It.IsAny<string>(),
                    It.IsAny<string>(),
                    It.IsAny<Guid?>(),
                    It.IsAny<JobEventOrigin?>(),
                    It.IsAny<IReadOnlyDictionary<string, object?>>()))
                .Throws(new InvalidOperationException("the event queue is broken"));
            var queue = new UnmatchedScanQueueService(
                NullLogger<UnmatchedScanQueueService>.Instance,
                new Mock<IFileSystemSemanticsResolver>().Object,
                null,
                failing.Object);

            var started = await queue.EnqueueAsync(RootFolderPath, Guid.NewGuid(), FirstTab);

            Assert.Equal(UnmatchedScanStartOutcome.Started, started.Outcome);
            Assert.Equal(UnmatchedScanStatus.Canceled, queue.Cancel(started.JobExternalId, FirstTab));
        }

        private static UnmatchedScanQueueService CreateQueue() =>
            UnmatchedScanQueueEvents.CreateObserved(
                NullLogger<UnmatchedScanQueueService>.Instance,
                new Mock<IFileSystemSemanticsResolver>().Object);
    }
}
