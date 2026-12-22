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
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;

namespace Listenarr.Application.Audiobooks.Jobs
{
    // The UnmatchedScan job type of the job event service: its commands (start, cancel, fail, acknowledge) and
    // queries (list, status, results, folderResults). The old unmatched-scan endpoints are wrappers over the
    // same methods, with no origin
    public sealed partial class UnmatchedScanJobEventHandler(
        IUnmatchedScanQueueService queue,
        IRootFolderService rootFolders,
        IRootFolderStorageHealthResolver storageHealth,
        ILibraryFilesystemMutationGate mutationGate,
        IAudiobookFileRepository fileRepository,
        IAudiobookRepository audiobookRepository,
        IFileSystem fileSystem,
        IFileSystemSemanticsResolver semanticsResolver,
        IJobEventQueue jobEvents,
        ILogger<UnmatchedScanJobEventHandler>? logger = null) : IJobEventHandler
    {
        private readonly ILogger<UnmatchedScanJobEventHandler> _logger = logger ?? NullLogger<UnmatchedScanJobEventHandler>.Instance;

        private const int NotFoundStatus = 404;
        private const int ConflictStatus = 409;
        private const int ForbiddenStatus = 403;

        // The key, in the details of the ended 409, of the scan whose end it is (the id sent, or the scan it joined)
        public const string ScanJobExternalIdDetail = "scanJobExternalId";

        public const string StartCommand = "start";
        public const string CancelCommand = "cancel";
        public const string FailCommand = "fail";
        public const string AcknowledgeCommand = "acknowledge";
        public const string ListQuery = "list";
        public const string StatusQuery = "status";
        public const string ResultsQuery = "results";
        public const string FolderResultsQuery = "folderResults";

        public string JobType => JobEventTypes.UnmatchedScan;

        public IReadOnlyList<JobCommandDescriptor> Commands =>
        [
            JobCommandDescriptor.Create<UnmatchedScanStartCommand, UnmatchedScanStartResponse>(
                StartCommand,
                (context, command, cancellationToken) =>
                    StartAsync(command.RootFolderId, command.JobExternalId, context.Origin, cancellationToken, context.Resend)),
            JobCommandDescriptor.Create<UnmatchedScanCancelCommand, UnmatchedScanStopResponse>(
                CancelCommand,
                (context, command, _) => Checked(command.JobExternalId, () => Cancel(command.JobExternalId, context.Origin), CancelCommand, context)),
            JobCommandDescriptor.Create<UnmatchedScanFailCommand, UnmatchedScanStopResponse>(
                FailCommand,
                (context, command, _) => Checked(command.JobExternalId, () => Fail(command.JobExternalId, command.Reason, context.Origin), FailCommand, context)),
            JobCommandDescriptor.Create<UnmatchedScanAcknowledgeCommand, UnmatchedScanAcknowledgeResponse>(
                AcknowledgeCommand,
                (context, command, _) => Checked(command.JobExternalId, () => Acknowledge(command.JobExternalId, context.Origin), AcknowledgeCommand, context)),
        ];

        public IReadOnlyList<JobQueryDescriptor> Queries =>
        [
            JobQueryDescriptor.Create<UnmatchedScanListQuery, UnmatchedScanListResponse>(
                ListQuery,
                (_, _) => Task.FromResult(List())),
            JobQueryDescriptor.Create<UnmatchedScanStatusQuery, UnmatchedScanStatusResponse>(
                StatusQuery,
                (query, _) => Task.FromResult(Status(query.JobExternalId))),
            JobQueryDescriptor.Create<UnmatchedScanResultsQuery, UnmatchedScanResultsResponse>(
                ResultsQuery,
                (query, _) => Task.FromResult(Results(query.JobExternalId))),
            JobQueryDescriptor.Create<UnmatchedScanFolderResultsQuery, UnmatchedScanFolderResultsResponse>(
                FolderResultsQuery,
                (query, _) => FolderResultsAsync(query.RootFolderId)),
        ];

        // Idempotent by the scan's external id: the same start again (a retry, another tab) answers the scan it led to
        // and acts on nothing. origin is null for the old endpoint, which has no browser behind it.
        // resend is true when the tab sends the start again after no answer; it changes only what a start of an id
        // whose scan already ended is answered (see UnmatchedScanQueueService.EnqueueAsync). The old endpoint has no
        // resend flag, so it passes true: an id it repeats can only be a retry
        public async Task<JobHandlerResult> StartAsync(
            int rootFolderId,
            Guid jobExternalId,
            JobEventOrigin? origin,
            CancellationToken cancellationToken,
            bool resend = false)
        {
            if (jobExternalId == Guid.Empty) return EmptyId();
            mutationGate.EnsureReady();
            var folder = await rootFolders.GetByIdAsync(rootFolderId);
            if (folder == null)
                return JobHandlerResult.Error(NotFoundStatus, UnmatchedScanErrorCodes.RootFolderNotFound, "Root folder not found");
            var storage = await storageHealth.ResolveAsync(folder, cancellationToken: cancellationToken);
            if (!storage.CanScanFilesystem)
                return JobHandlerResult.Error(
                    ConflictStatus,
                    UnmatchedScanErrorCodes.RootFolderScanUnavailable,
                    storage.Message ?? "The root folder cannot be scanned in its current storage state.");
            try
            {
                // Its own job, or the scan of the folder already running that it joined: the page follows the
                // job the answer names
                var start = await queue.EnqueueAsync(folder.Path, jobExternalId, origin, resend);
                return JobHandlerResult.Ok(new UnmatchedScanStartResponse(
                    start.JobExternalId,
                    start.Actors ?? UnmatchedScanActors.None,
                    start.LatestEventId,
                    start.Outcome,
                    UnmatchedScanBlockerResponse.From(start.BlockedBy)));
            }
            catch (UnmatchedScanJobEndedException ended)
            {
                // Canceled, failed, replaced or expired already: that stands, the start is not run
                return JobHandlerResult.Error(
                    ConflictStatus,
                    UnmatchedScanErrorCodes.JobEnded,
                    "This scan already ended",
                    new Dictionary<string, object?>
                    {
                        ["jobExternalId"] = jobExternalId,
                        // The scan whose end this is: the scan a joining start joined, else the id sent
                        [ScanJobExternalIdDetail] = ended.Record.ScanJobExternalId ?? jobExternalId,
                        ["status"] = ended.Record.Status,
                        ["replacedBy"] = ended.Record.ReplacedBy,
                        ["errorReason"] = ended.Record.ErrorReason,
                    });
            }
            catch (UnmatchedScanJobIdReusedException)
            {
                // A first send of an id whose scan ended and is still held: the browser reused an id for a new start
                return JobHandlerResult.Error(
                    ConflictStatus,
                    JobEventErrorCodes.JobIdConflict,
                    "This job external id already led to a scan that ended: a new start needs a new id.");
            }
            catch (UnmatchedScanJobExternalIdConflictException)
            {
                // The browser picks the id, so it mustn't be able to take over another folder's scan
                return JobHandlerResult.Error(
                    ConflictStatus,
                    JobEventErrorCodes.JobIdConflict,
                    "This job external id is already used for another root folder.");
            }
        }

        // A cancel is final whenever it arrives and answers the status it leaves; three cancels of one scan make one
        // cancel and one event, and all get the same answer
        public JobHandlerResult Cancel(Guid jobExternalId, JobEventOrigin? origin)
        {
            return Stopped(jobExternalId, queue.Cancel(jobExternalId, origin));
        }

        // The page gave up on a start nobody answered. The reason is a code the page may send, else invalid_payload
        public JobHandlerResult Fail(Guid jobExternalId, string? reason, JobEventOrigin? origin)
        {
            if (!UnmatchedScanFailureReason.IsReportedByPage(reason))
                return JobHandlerResult.InvalidPayload(new JobFieldError("reason", "A fail needs a known reason."));
            try
            {
                return Stopped(jobExternalId, queue.Fail(jobExternalId, reason!, origin));
            }
            catch (UnmatchedScanNotParticipantException)
            {
                // Only the browser and tab that started the scan, or one that joined it, may fail it
                return JobHandlerResult.Error(
                    ForbiddenStatus,
                    JobEventErrorCodes.NotAParticipant,
                    "Only a browser that started or joined this scan can fail it.");
            }
        }

        // "Queue my scan": recorded once, as acknowledgedBy; a repeat answers it without an event
        public JobHandlerResult Acknowledge(Guid jobExternalId, JobEventOrigin origin)
        {
            var acknowledgement = queue.Acknowledge(jobExternalId, origin);
            if (acknowledgement == UnmatchedScanAcknowledgement.UnknownJob) return JobNotFound();
            var (actors, latestEventId) = ActorsOf(jobExternalId);
            return JobHandlerResult.Ok(new UnmatchedScanAcknowledgeResponse(
                jobExternalId,
                actors,
                latestEventId,
                StatusOf(jobExternalId),
                acknowledgement switch
                {
                    UnmatchedScanAcknowledgement.Recorded => UnmatchedScanAcknowledgeResponse.RecordedAnswer,
                    UnmatchedScanAcknowledgement.AlreadyRecorded => UnmatchedScanAcknowledgeResponse.AlreadyRecordedAnswer,
                    _ => UnmatchedScanAcknowledgeResponse.NotWaitingAnswer,
                }));
        }

        private JobHandlerResult Stopped(Guid jobExternalId, string status)
        {
            var (actors, latestEventId) = ActorsOf(jobExternalId);
            return JobHandlerResult.Ok(new UnmatchedScanStopResponse(jobExternalId, actors, latestEventId, status));
        }

        // Runs a stop or an acknowledgement: the empty id names nothing, so it is refused on the job event service
        // (the old endpoints answered it as any id nothing is known of). A resend is only logged: these commands are
        // idempotent, so the answer does not depend on it
        private Task<JobHandlerResult> Checked(Guid jobExternalId, Func<JobHandlerResult> run, string command, JobCommandContext context)
        {
            if (context.Resend)
                _logger.LogInformation("The {Command} of {JobExternalId} was sent again by its tab", command, jobExternalId);
            return Task.FromResult(jobExternalId == Guid.Empty ? EmptyId() : run());
        }

        private static JobHandlerResult EmptyId() =>
            JobHandlerResult.InvalidPayload(new JobFieldError("jobExternalId", "A job external id cannot be empty."));

        private static JobHandlerResult JobNotFound() =>
            JobHandlerResult.Error(NotFoundStatus, JobEventErrorCodes.JobNotFound, "Scan job not found");
    }
}
