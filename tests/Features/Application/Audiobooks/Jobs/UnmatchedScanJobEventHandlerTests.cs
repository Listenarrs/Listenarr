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
using Listenarr.Infrastructure.Realtime.JobEvents;
using Listenarr.Tests.Common;
using Microsoft.Extensions.Logging.Abstractions;

namespace Listenarr.Tests.Features.Application.Audiobooks.Jobs
{
    // The UnmatchedScan job type of the job event service: every command is idempotent by its scan, answers carry
    // the scan's ids and who acted, and a start can't take over another folder's scan
    [Trait("Name", "UnmatchedScanJobEventHandlerTests")]
    [Trait("Category", "Application")]
    public sealed class UnmatchedScanJobEventHandlerTests : BaseTests
    {
        private const int ImportFolderId = 1;
        private const int OtherFolderId = 2;
        private const int MissingFolderId = 99;
        private static readonly JobEventOrigin FirstTab = new("browser-1", "session-1");
        private static readonly JobEventOrigin SecondTab = new("browser-1", "session-2");
        private static readonly JobEventOrigin OtherBrowser = new("browser-2", "session-3");

        [Fact]
        public async Task StartAsync_AnswersItsOwnScan_WithItsOriginAndNoJoinedBy()
        {
            var harness = new Harness();
            var scan = Guid.NewGuid();

            var started = Success<UnmatchedScanStartResponse>(await harness.Handler.StartAsync(ImportFolderId, scan, FirstTab, default));

            Assert.Equal(scan, started.JobExternalId);
            Assert.Equal(UnmatchedScanStartOutcome.Started, started.Outcome);
            Assert.Equal(FirstTab, started.Origin);
            Assert.Empty(started.JoinedBy);
            Assert.Null(started.AcknowledgedBy);
            Assert.Equal(FirstTab, started.LastChangeBy);
        }

        [Fact]
        public async Task StartAsync_TheSameStartAgain_AnswersTheScanItCreated_WithNoSecondScanAndNoEvent()
        {
            var harness = new Harness();
            var scan = Guid.NewGuid();
            await harness.Handler.StartAsync(ImportFolderId, scan, FirstTab, default);
            var eventsBefore = harness.Events.LatestEventId(JobEventTypes.UnmatchedScan);

            var again = Success<UnmatchedScanStartResponse>(await harness.Handler.StartAsync(ImportFolderId, scan, SecondTab, default));

            Assert.Equal(scan, again.JobExternalId);
            Assert.Equal(FirstTab, again.Origin);
            Assert.Empty(again.JoinedBy);
            Assert.Equal(eventsBefore, harness.Events.LatestEventId(JobEventTypes.UnmatchedScan));
        }

        [Fact]
        public async Task StartAsync_AnIdThatBelongsToAnotherFoldersScan_Is409JobIdConflict_AndActsOnNothing()
        {
            var harness = new Harness();
            var scan = Guid.NewGuid();
            await harness.Handler.StartAsync(ImportFolderId, scan, FirstTab, default);
            var latest = harness.Events.LatestEventId(JobEventTypes.UnmatchedScan);

            var conflict = await harness.Handler.StartAsync(OtherFolderId, scan, OtherBrowser, default);

            Assert.Equal(409, conflict.Status);
            Assert.Equal(JobEventErrorCodes.JobIdConflict, Assert.IsType<JobEventError>(conflict.Body).Code);
            Assert.Contains("another root folder", Assert.IsType<JobEventError>(conflict.Body).Message);
            Assert.Equal(latest, harness.Events.LatestEventId(JobEventTypes.UnmatchedScan));
        }

        [Fact]
        public async Task StartAsync_ANewIdForAFolderBeingScanned_JoinsIt_AndNamesTheJoiner()
        {
            var harness = new Harness();
            var scan = Guid.NewGuid();
            await harness.Handler.StartAsync(ImportFolderId, scan, FirstTab, default);

            var joined = Success<UnmatchedScanStartResponse>(await harness.Handler.StartAsync(ImportFolderId, Guid.NewGuid(), OtherBrowser, default));
            // The same joiner again is no second join
            await harness.Handler.StartAsync(ImportFolderId, Guid.NewGuid(), OtherBrowser, default);

            Assert.Equal(UnmatchedScanStartOutcome.Joined, joined.Outcome);
            Assert.Equal(scan, joined.JobExternalId);
            Assert.Equal([OtherBrowser], joined.JoinedBy);
            var status = Success<UnmatchedScanStatusResponse>(harness.Handler.Status(scan));
            Assert.Equal([OtherBrowser], status.JoinedBy);
        }

        [Fact]
        public async Task StartAsync_AnUnknownFolder_Is404_AndAFolderThatCannotBeScanned_Is409()
        {
            var harness = new Harness();

            var missing = await harness.Handler.StartAsync(MissingFolderId, Guid.NewGuid(), FirstTab, default);
            var unavailable = await harness.Handler.StartAsync(OtherFolderId + 1, Guid.NewGuid(), FirstTab, default);

            Assert.Equal(404, missing.Status);
            Assert.Equal(UnmatchedScanErrorCodes.RootFolderNotFound, ((JobEventError)missing.Body).Code);
            Assert.Equal(409, unavailable.Status);
            Assert.Equal(UnmatchedScanErrorCodes.RootFolderScanUnavailable, ((JobEventError)unavailable.Body).Code);
        }

        [Fact]
        public async Task StartAsync_AnIdThatEndedAndWasDropped_Is409JobEnded_WithWhatBecameOfIt()
        {
            var harness = new Harness();
            var scan = Guid.NewGuid();
            harness.Queue.Cancel(scan, FirstTab);

            var refused = await harness.Handler.StartAsync(ImportFolderId, scan, SecondTab, default);

            Assert.Equal(409, refused.Status);
            var error = Assert.IsType<JobEventError>(refused.Body);
            Assert.Equal(UnmatchedScanErrorCodes.JobEnded, error.Code);
            Assert.Equal(UnmatchedScanStatus.Canceled, error.Details!["status"]);
        }

        [Fact]
        public async Task Cancel_ThreeTimesFromTwoBrowsersAndTwoTabs_MakesOneCancelAndOneEvent_AndAllGetTheSameAnswer()
        {
            var harness = new Harness();
            var scan = Guid.NewGuid();
            await harness.Handler.StartAsync(ImportFolderId, scan, FirstTab, default);
            harness.DrainEvents();

            var answers = new[]
            {
                Success<UnmatchedScanStopResponse>(harness.Handler.Cancel(scan, FirstTab)),
                Success<UnmatchedScanStopResponse>(harness.Handler.Cancel(scan, SecondTab)),
                Success<UnmatchedScanStopResponse>(harness.Handler.Cancel(scan, OtherBrowser)),
            };

            Assert.All(answers, answer =>
            {
                Assert.Equal(UnmatchedScanStatus.Canceled, answer.Status);
                Assert.Equal(FirstTab, answer.Origin);
                Assert.Equal(FirstTab, answer.LastChangeBy);
            });
            var complete = Assert.Single(harness.DrainEvents());
            Assert.Equal(FirstTab, complete.TriggeredBy);
        }

        [Fact]
        public async Task Fail_IsRepeatedWithNothingMore_AndAReasonThePageMayNotSendIsInvalidPayload()
        {
            var harness = new Harness();
            var scan = Guid.NewGuid();
            await harness.Handler.StartAsync(ImportFolderId, scan, FirstTab, default);
            harness.DrainEvents();

            var first = Success<UnmatchedScanStopResponse>(harness.Handler.Fail(scan, UnmatchedScanFailureReason.StartUnanswered, FirstTab));
            var repeat = Success<UnmatchedScanStopResponse>(harness.Handler.Fail(scan, UnmatchedScanFailureReason.StartUnanswered, SecondTab));
            var refused = harness.Handler.Fail(scan, "because", FirstTab);

            Assert.Equal(UnmatchedScanStatus.Failed, first.Status);
            Assert.Equal(UnmatchedScanStatus.Failed, repeat.Status);
            Assert.Single(harness.DrainEvents());
            Assert.Equal(400, refused.Status);
            Assert.Equal(JobEventErrorCodes.InvalidPayload, ((JobEventError)refused.Body).Code);
        }

        [Fact]
        public async Task Acknowledge_RecordsAcknowledgedByOnce_AndARepeatAnswersItWithoutAnEvent()
        {
            var harness = new Harness();
            await harness.Handler.StartAsync(OtherFolderId, Guid.NewGuid(), OtherBrowser, default);
            var waiting = Guid.NewGuid();
            await harness.Handler.StartAsync(ImportFolderId, waiting, FirstTab, default);
            harness.DrainEvents();

            var first = Success<UnmatchedScanAcknowledgeResponse>(harness.Handler.Acknowledge(waiting, SecondTab));
            var repeat = Success<UnmatchedScanAcknowledgeResponse>(harness.Handler.Acknowledge(waiting, OtherBrowser));

            Assert.Equal(UnmatchedScanAcknowledgeResponse.RecordedAnswer, first.Acknowledgement);
            Assert.Equal(UnmatchedScanAcknowledgeResponse.AlreadyRecordedAnswer, repeat.Acknowledgement);
            Assert.Equal(SecondTab, repeat.AcknowledgedBy);
            Assert.Single(harness.DrainEvents());
        }

        [Fact]
        public void Acknowledge_AnIdNothingIsKnownOf_Is404JobNotFound()
        {
            var answered = new Harness().Handler.Acknowledge(Guid.NewGuid(), FirstTab);

            Assert.Equal(404, answered.Status);
            Assert.Equal(JobEventErrorCodes.JobNotFound, ((JobEventError)answered.Body).Code);
        }

        [Fact]
        public async Task List_CarriesEachScansIdsAndWhoActed_AndTheTypesLatestEventIdBootAndLimit()
        {
            var harness = new Harness();
            var scan = Guid.NewGuid();
            await harness.Handler.StartAsync(ImportFolderId, scan, FirstTab, default);
            var queued = harness.DrainEvents().Single();
            harness.Queue.OnSent(queued);

            var list = Success<UnmatchedScanListResponse>(harness.Handler.List());

            var listed = Assert.Single(list.Jobs);
            Assert.Equal(scan, listed.JobExternalId);
            Assert.Equal(queued.EventId.ToString(), listed.EventId);
            Assert.Equal(FirstTab, listed.Origin);
            Assert.Equal(queued.EventId.ToString(), list.LatestEventId);
            Assert.Equal(harness.Events.BootTimestamp, list.BootTimestamp);
            Assert.Equal(harness.Events.EventReplayLimit, list.EventReplayLimit);
        }

        [Fact]
        public void List_BeforeAnyEvent_HasANullLatestEventId()
        {
            Assert.Null(Success<UnmatchedScanListResponse>(new Harness().Handler.List()).LatestEventId);
        }

        [Fact]
        public async Task StatusAndResults_AnswerWhoActedForAHeldScan_AndForOneOnlyRemembered()
        {
            var harness = new Harness();
            var older = Guid.NewGuid();
            await harness.Handler.StartAsync(ImportFolderId, older, FirstTab, default);
            harness.Handler.Cancel(older, SecondTab);
            await harness.Handler.StartAsync(ImportFolderId, Guid.NewGuid(), OtherBrowser, default);

            var remembered = Success<UnmatchedScanStatusResponse>(harness.Handler.Status(older));
            var results = Success<UnmatchedScanResultsResponse>(harness.Handler.Results(older));

            Assert.Equal(UnmatchedScanStatus.Replaced, remembered.Status);
            Assert.Equal(FirstTab, remembered.Origin);
            Assert.Equal(UnmatchedScanStatus.Replaced, results.Status);
            Assert.Empty(results.Items);
            Assert.Equal(404, harness.Handler.Status(Guid.NewGuid()).Status);
            Assert.Equal(404, harness.Handler.Results(Guid.NewGuid()).Status);
        }

        [Fact]
        public async Task Status_AReplacedScan_SaysHowItEnded()
        {
            var harness = new Harness();
            var older = Guid.NewGuid();
            await harness.Handler.StartAsync(ImportFolderId, older, FirstTab, default);
            harness.Handler.Cancel(older, SecondTab);
            await harness.Handler.StartAsync(ImportFolderId, Guid.NewGuid(), OtherBrowser, default);

            var remembered = Success<UnmatchedScanStatusResponse>(harness.Handler.Status(older));

            Assert.Equal(UnmatchedScanStatus.Replaced, remembered.Status);
            Assert.Equal(UnmatchedScanStatus.Canceled, remembered.Ended!.Status);
            Assert.NotNull(remembered.Ended.CompletedAt);
        }

        [Fact]
        public async Task FolderResults_AFolderNeverScanned_IsEmptyWithNoLatestScan_AndAnUnknownFolderIs404()
        {
            var harness = new Harness();

            var empty = Success<UnmatchedScanFolderResultsResponse>(await harness.Handler.FolderResultsAsync(ImportFolderId));

            Assert.Empty(empty.Items);
            Assert.Null(empty.LatestScan);
            Assert.Equal(404, (await harness.Handler.FolderResultsAsync(MissingFolderId)).Status);
        }

        [Fact]
        public async Task TheCommandsThroughTheirDescriptors_RefuseTheEmptyId()
        {
            var harness = new Harness();
            var context = new JobCommandContext(FirstTab);
            var cancel = harness.Handler.Commands.Single(command => command.Name == UnmatchedScanJobEventHandler.CancelCommand);

            var answered = await cancel.Handle(context, new UnmatchedScanCancelCommand(Guid.Empty), default);

            Assert.Equal(400, answered.Status);
            Assert.Equal(JobEventErrorCodes.InvalidPayload, ((JobEventError)answered.Body).Code);
        }

        [Fact]
        public void TheHandlerDeclaresTypedRequestsAndResponsesForEveryCommandAndQuery()
        {
            var handler = new Harness().Handler;

            Assert.Equal(
                ["start", "cancel", "fail", "acknowledge"],
                handler.Commands.Select(command => command.Name));
            Assert.Equal(
                ["list", "status", "results", "folderResults"],
                handler.Queries.Select(query => query.Name));
            Assert.Equal(typeof(UnmatchedScanStartCommand), handler.Commands[0].RequestType);
            Assert.Equal(typeof(UnmatchedScanStartResponse), handler.Commands[0].ResponseType);
        }

        // A resend of a start whose scan ended is told how it ended, on the 409 the page reads (job_ended); the first
        // send of that id is a reused id
        [Theory]
        [InlineData(false, JobEventErrorCodes.JobIdConflict)]
        [InlineData(true, UnmatchedScanErrorCodes.JobEnded)]
        public async Task StartCommand_ForAnIdWhoseScanEnded_IsAnIdConflictOnTheFirstSend_AndEndedOnAResend(bool resend, string code)
        {
            var harness = new Harness();
            var scan = Guid.NewGuid();
            await harness.Handler.StartAsync(ImportFolderId, scan, FirstTab, default);
            harness.Queue.Cancel(scan, FirstTab);

            var answered = await StartThroughItsDescriptorAsync(harness, scan, resend);

            Assert.Equal(409, answered.Status);
            var error = Assert.IsType<JobEventError>(answered.Body);
            Assert.Equal(code, error.Code);
            // Each says what is wrong with the id: a reused id is not an id of another folder
            if (!resend) Assert.DoesNotContain("another root folder", error.Message);
            if (resend)
            {
                Assert.Equal(scan, error.Details![UnmatchedScanJobEventHandler.ScanJobExternalIdDetail]);
                Assert.Equal(scan, error.Details["jobExternalId"]);
                Assert.Equal(UnmatchedScanStatus.Canceled, error.Details["status"]);
            }
        }

        [Fact]
        public async Task StartCommand_AJoiningStartResentAfterTheJoinedScanEnded_IsToldTheJoinedScansEnd_AndStartsNothing()
        {
            var harness = new Harness();
            var scan = Guid.NewGuid();
            var joiner = Guid.NewGuid();
            await harness.Handler.StartAsync(ImportFolderId, scan, FirstTab, default);
            await harness.Handler.StartAsync(ImportFolderId, joiner, OtherBrowser, default);
            Assert.True(harness.Queue.TryFindJob(scan, out var job));
            harness.Queue.UpdateJob(job!.Id, UnmatchedScanStatus.Failed, error: "boom", errorReason: "scan-failed");
            var latest = harness.Events.LatestEventId(JobEventTypes.UnmatchedScan);

            var answered = await StartThroughItsDescriptorAsync(harness, joiner, resend: true);

            Assert.Equal(409, answered.Status);
            var error = Assert.IsType<JobEventError>(answered.Body);
            Assert.Equal(UnmatchedScanErrorCodes.JobEnded, error.Code);
            Assert.Equal(joiner, error.Details!["jobExternalId"]);
            Assert.Equal(scan, error.Details[UnmatchedScanJobEventHandler.ScanJobExternalIdDetail]);
            Assert.Equal(UnmatchedScanStatus.Failed, error.Details["status"]);
            Assert.Equal("scan-failed", error.Details["errorReason"]);
            Assert.Null(error.Details["replacedBy"]);
            Assert.Single(harness.Queue.ListJobs());
            Assert.Equal(latest, harness.Events.LatestEventId(JobEventTypes.UnmatchedScan));
        }

        [Theory]
        [InlineData(UnmatchedScanJobEventHandler.CancelCommand)]
        [InlineData(UnmatchedScanJobEventHandler.AcknowledgeCommand)]
        [InlineData(UnmatchedScanJobEventHandler.FailCommand)]
        public async Task TheOtherCommands_OnlyLogAResend_AndAnswerTheSame(string command)
        {
            var logger = new RecordingLogger();
            var harness = new Harness(logger);
            var scan = Guid.NewGuid();
            await harness.Handler.StartAsync(ImportFolderId, scan, FirstTab, default);
            var descriptor = harness.Handler.Commands.Single(candidate => candidate.Name == command);
            object request = command switch
            {
                UnmatchedScanJobEventHandler.CancelCommand => new UnmatchedScanCancelCommand(scan),
                UnmatchedScanJobEventHandler.AcknowledgeCommand => new UnmatchedScanAcknowledgeCommand(scan),
                _ => new UnmatchedScanFailCommand(scan, "start-unanswered"),
            };

            var first = await descriptor.Handle(new JobCommandContext(FirstTab, Resend: false), request, default);
            Assert.Empty(logger.Messages);
            var resent = await descriptor.Handle(new JobCommandContext(FirstTab, Resend: true), request, default);

            Assert.Equal(first.Status, resent.Status);
            Assert.Single(logger.Messages, message => message.Contains("sent again") && message.Contains(command));
        }

        [Fact]
        public async Task FailCommand_FromABrowserThatIsNoParticipant_Is403NotAParticipant_AndTheScanKeepsGoing()
        {
            var harness = new Harness();
            var scan = Guid.NewGuid();
            await harness.Handler.StartAsync(ImportFolderId, scan, FirstTab, default);
            var latest = harness.Events.LatestEventId(JobEventTypes.UnmatchedScan);
            var fail = harness.Handler.Commands.Single(command => command.Name == UnmatchedScanJobEventHandler.FailCommand);

            var refused = await fail.Handle(new JobCommandContext(OtherBrowser), new UnmatchedScanFailCommand(scan, "start-unanswered"), default);
            var accepted = await fail.Handle(new JobCommandContext(FirstTab), new UnmatchedScanFailCommand(scan, "start-unanswered"), default);

            Assert.Equal(403, refused.Status);
            Assert.Equal(JobEventErrorCodes.NotAParticipant, Assert.IsType<JobEventError>(refused.Body).Code);
            Assert.Equal(UnmatchedScanStatus.Failed, Success<UnmatchedScanStopResponse>(accepted).Status);
            Assert.NotEqual(latest, harness.Events.LatestEventId(JobEventTypes.UnmatchedScan));
        }

        [Fact]
        public async Task FailCommand_UnderAJoinedId_AnswersFailed_AndTheJoinedScanKeepsRunning()
        {
            var harness = new Harness();
            var scan = Guid.NewGuid();
            var joinedId = Guid.NewGuid();
            await harness.Handler.StartAsync(ImportFolderId, scan, FirstTab, default);
            await harness.Handler.StartAsync(ImportFolderId, joinedId, OtherBrowser, default);
            var fail = harness.Handler.Commands.Single(command => command.Name == UnmatchedScanJobEventHandler.FailCommand);

            var answered = await fail.Handle(new JobCommandContext(OtherBrowser), new UnmatchedScanFailCommand(joinedId, "start-unanswered"), default);

            Assert.Equal(UnmatchedScanStatus.Failed, Success<UnmatchedScanStopResponse>(answered).Status);
            Assert.True(harness.Queue.TryFindJob(scan, out var job));
            Assert.Equal(UnmatchedScanStatus.Queued, job!.Snapshot().Status);
        }

        // status and results asked under a joined id answer that id, naming the scan it led to: while the scan is held,
        // and after it was dropped
        [Theory]
        [InlineData(false)]
        [InlineData(true)]
        public async Task StatusAndResults_UnderAJoinedId_AnswerThatId_NamingTheScan_BeforeAndAfterTheDrop(bool dropped)
        {
            var harness = new Harness();
            var scan = Guid.NewGuid();
            var joinedId = Guid.NewGuid();
            await harness.Handler.StartAsync(ImportFolderId, scan, FirstTab, default);
            await harness.Handler.StartAsync(ImportFolderId, joinedId, OtherBrowser, default);
            Assert.True(harness.Queue.TryFindJob(scan, out var job));
            harness.Queue.UpdateJob(job!.Id, UnmatchedScanStatus.Completed, new List<UnmatchedFileResult>());
            if (dropped) await harness.Handler.StartAsync(ImportFolderId, Guid.NewGuid(), OtherBrowser, default);

            var status = Success<UnmatchedScanStatusResponse>(harness.Handler.Status(joinedId));
            var results = Success<UnmatchedScanResultsResponse>(harness.Handler.Results(joinedId));

            Assert.Equal(joinedId, status.JobExternalId);
            Assert.Equal(scan, status.ScanJobExternalId);
            Assert.Equal(joinedId, results.JobExternalId);
            Assert.Equal(scan, results.ScanJobExternalId);
            // The scan's own id names no other scan
            Assert.Null(Success<UnmatchedScanStatusResponse>(harness.Handler.Status(scan)).ScanJobExternalId);
        }

        // The failed joined id's record answers with the scan's live event id while the scan is held
        [Fact]
        public async Task Status_UnderAJoinedIdThatFailed_AnswersFailed_NamingTheScan_WithTheScansLatestEvent()
        {
            var harness = new Harness();
            var scan = Guid.NewGuid();
            var joinedId = Guid.NewGuid();
            await harness.Handler.StartAsync(ImportFolderId, scan, FirstTab, default);
            await harness.Handler.StartAsync(ImportFolderId, joinedId, OtherBrowser, default);
            harness.Queue.Fail(joinedId, "start-unanswered", OtherBrowser);
            Assert.True(harness.Queue.TryFindJob(scan, out var job));
            var later = new JobEventId(1, 99);
            harness.Queue.OnSent(new JobEvent(JobEventTypes.UnmatchedScan, UnmatchedScanEventNames.JobChanged, later, scan, null, new Dictionary<string, object?>()));

            var status = Success<UnmatchedScanStatusResponse>(harness.Handler.Status(joinedId));

            Assert.Equal(UnmatchedScanStatus.Failed, status.Status);
            Assert.Equal(joinedId, status.JobExternalId);
            Assert.Equal(scan, status.ScanJobExternalId);
            Assert.Equal(later.ToString(), status.EventId);
        }

        // The answers of a joiner's fail and acknowledge say what its status says right after: the scan's latest event
        [Fact]
        public async Task FailAndAcknowledge_UnderAJoinedId_AnswerTheScansLatestEvent_AsItsStatusDoes()
        {
            var harness = new Harness();
            var scan = Guid.NewGuid();
            var joinedId = Guid.NewGuid();
            await harness.Handler.StartAsync(ImportFolderId, scan, FirstTab, default);
            await harness.Handler.StartAsync(ImportFolderId, joinedId, OtherBrowser, default);
            var later = new JobEventId(1, 99);
            harness.Queue.OnSent(new JobEvent(JobEventTypes.UnmatchedScan, UnmatchedScanEventNames.JobChanged, later, scan, null, new Dictionary<string, object?>()));
            var fail = harness.Handler.Commands.Single(command => command.Name == UnmatchedScanJobEventHandler.FailCommand);

            var failed = Success<UnmatchedScanStopResponse>(
                await fail.Handle(new JobCommandContext(OtherBrowser), new UnmatchedScanFailCommand(joinedId, "start-unanswered"), default));
            var acknowledged = Success<UnmatchedScanAcknowledgeResponse>(harness.Handler.Acknowledge(joinedId, OtherBrowser));
            var status = Success<UnmatchedScanStatusResponse>(harness.Handler.Status(joinedId));

            Assert.Equal(later.ToString(), status.EventId);
            Assert.Equal(status.EventId, failed.EventId);
            Assert.Equal(status.EventId, acknowledged.EventId);
            Assert.Equal(FirstTab, failed.Origin);
        }

        // What the page reads: blockedBy tells the blocker's status, as the other statuses are told ("Canceled")
        [Fact]
        public async Task StartStatusAndList_BehindACanceledScanTheWorkerStillRuns_TellTheBlockersStatus()
        {
            var harness = new Harness();
            var scan = Guid.NewGuid();
            await harness.Handler.StartAsync(ImportFolderId, scan, FirstTab, default);
            Assert.True(harness.Queue.TryFindJob(scan, out var job));
            harness.Queue.UpdateJob(job!.Id, UnmatchedScanStatus.Processing);
            harness.Queue.Cancel(scan, FirstTab);
            var next = Guid.NewGuid();

            var started = await harness.Handler.StartAsync(OtherFolderId, next, OtherBrowser, default);
            var status = harness.Handler.Status(next);
            var list = harness.Handler.List();

            foreach (var answer in new[] { started, status })
            {
                var blockedBy = System.Text.Json.JsonSerializer.SerializeToElement(answer.Body).GetProperty("blockedBy");
                Assert.Equal("Canceled", blockedBy.GetProperty("status").GetString());
                Assert.Equal("/library/import", blockedBy.GetProperty("rootFolderPath").GetString());
                Assert.True(blockedBy.TryGetProperty("startedAt", out _));
            }

            var listed = System.Text.Json.JsonSerializer.SerializeToElement(list.Body).GetProperty("jobs").EnumerateArray()
                .Single(row => row.GetProperty("jobExternalId").GetGuid() == next);
            Assert.Equal("Canceled", listed.GetProperty("blockedBy").GetProperty("status").GetString());
        }

        // The list is the state the event id is read against: the id is taken first, so a change made while the
        // jobs are read (here the purge of an expired scan, which queues its drop event) is applied twice at worst,
        // never covered by the id and missing from the state
        [Fact]
        public async Task List_ANewEventQueuedWhileTheJobsAreRead_IsNotCoveredByTheLatestEventId()
        {
            var clock = new MovableClock();
            var harness = new Harness(clock: clock);
            var scan = Guid.NewGuid();
            await harness.Handler.StartAsync(ImportFolderId, scan, FirstTab, default);
            Assert.True(harness.Queue.TryFindJob(scan, out var job));
            harness.Queue.UpdateJob(job!.Id, UnmatchedScanStatus.Completed, new List<UnmatchedFileResult>());
            var before = harness.Events.LatestEventId(JobEventTypes.UnmatchedScan);
            clock.Advance(UnmatchedScanJob.RetainedFor + TimeSpan.FromMinutes(1));

            var list = Success<UnmatchedScanListResponse>(harness.Handler.List());

            Assert.Equal(before.ToString(), list.LatestEventId);
            Assert.NotEqual(before, harness.Events.LatestEventId(JobEventTypes.UnmatchedScan));
        }

        // The failed joined id's status after the scan was dropped: the scan's latest event is the drop's own
        [Fact]
        public async Task Status_UnderAFailedJoinedIdAfterTheDrop_AnswersFailed_WithTheDropsEvent()
        {
            var harness = new Harness();
            var scan = Guid.NewGuid();
            var failedId = Guid.NewGuid();
            await harness.Handler.StartAsync(ImportFolderId, scan, FirstTab, default);
            await harness.Handler.StartAsync(ImportFolderId, failedId, OtherBrowser, default);
            harness.Queue.Fail(failedId, "start-unanswered", OtherBrowser);
            Assert.True(harness.Queue.TryFindJob(scan, out var job));
            harness.Queue.UpdateJob(job!.Id, UnmatchedScanStatus.Completed, new List<UnmatchedFileResult>());
            await harness.Handler.StartAsync(ImportFolderId, Guid.NewGuid(), OtherBrowser, default);
            var dropEvent = harness.Events.TakePending().Last(jobEvent => jobEvent.JobExternalId == scan);
            harness.Queue.OnSent(dropEvent);

            var status = Success<UnmatchedScanStatusResponse>(harness.Handler.Status(failedId));

            Assert.Equal(UnmatchedScanStatus.Failed, status.Status);
            Assert.Equal(scan, status.ScanJobExternalId);
            Assert.Equal(dropEvent.EventId.ToString(), status.EventId);
            Assert.Equal(FirstTab, status.Origin);
        }

        private static Task<JobHandlerResult> StartThroughItsDescriptorAsync(Harness harness, Guid jobExternalId, bool resend) =>
            harness.Handler.Commands.Single(command => command.Name == UnmatchedScanJobEventHandler.StartCommand)
                .Handle(
                    new JobCommandContext(OtherBrowser, resend),
                    new UnmatchedScanStartCommand(ImportFolderId, jobExternalId),
                    default);

        private static T Success<T>(JobHandlerResult answered)
            where T : class
        {
            Assert.Equal(200, answered.Status);
            return Assert.IsType<T>(answered.Body);
        }

        private sealed class RecordingLogger : ILogger<UnmatchedScanJobEventHandler>
        {
            public List<string> Messages { get; } = [];

            public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;

            public bool IsEnabled(LogLevel logLevel) => true;

            public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter) =>
                Messages.Add(formatter(state, exception));
        }

        private sealed class Harness
        {
            public Harness(ILogger<UnmatchedScanJobEventHandler>? logger = null, TimeProvider? clock = null)
            {
                Events = new JobEventQueue(NullLogger<JobEventQueue>.Instance, new JobEventLimits { PendingPerType = int.MaxValue });
                Queue = new UnmatchedScanQueueService(
                    NullLogger<UnmatchedScanQueueService>.Instance,
                    new Mock<IFileSystemSemanticsResolver>().Object,
                    clock,
                    Events);
                var rootFolders = new Mock<IRootFolderService>();
                rootFolders.Setup(service => service.GetByIdAsync(ImportFolderId))
                    .ReturnsAsync(new RootFolder { Id = ImportFolderId, Path = "/library/import" });
                rootFolders.Setup(service => service.GetByIdAsync(OtherFolderId))
                    .ReturnsAsync(new RootFolder { Id = OtherFolderId, Path = "/library/other" });
                rootFolders.Setup(service => service.GetByIdAsync(OtherFolderId + 1))
                    .ReturnsAsync(new RootFolder { Id = OtherFolderId + 1, Path = "/library/limited" });
                rootFolders.Setup(service => service.GetByIdAsync(MissingFolderId)).ReturnsAsync((RootFolder?)null);
                var storage = new Mock<IRootFolderStorageHealthResolver>();
                storage.Setup(resolver => resolver.ResolveAsync(It.IsAny<RootFolder>(), It.IsAny<CancellationToken>()))
                    .ReturnsAsync((RootFolder folder, CancellationToken _) => folder.Id == OtherFolderId + 1
                        ? new RootFolderStorageObservation(
                            RootFolderStorageState.Unavailable,
                            RootFolderStorageReason.Unknown,
                            "Not scannable",
                            false,
                            false,
                            false,
                            null)
                        : new RootFolderStorageObservation(
                            RootFolderStorageState.Healthy,
                            RootFolderStorageReason.None,
                            null,
                            false,
                            true,
                            true,
                            null));
                Handler = new UnmatchedScanJobEventHandler(
                    Queue,
                    rootFolders.Object,
                    storage.Object,
                    TestLibraryFilesystemReadiness.Ready(),
                    Mock.Of<IAudiobookFileRepository>(),
                    Mock.Of<IAudiobookRepository>(),
                    Mock.Of<IFileSystem>(),
                    Mock.Of<IFileSystemSemanticsResolver>(),
                    Events,
                    logger);
            }

            public JobEventQueue Events { get; }
            public UnmatchedScanQueueService Queue { get; }
            public UnmatchedScanJobEventHandler Handler { get; }

            public IReadOnlyList<JobEvent> DrainEvents() => Events.TakePending();
        }
    }
}
