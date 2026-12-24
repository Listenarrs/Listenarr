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
using System.Threading.Channels;
using Listenarr.Application.Realtime.JobEvents;

namespace Listenarr.Application.Audiobooks.Jobs
{
    public interface IUnmatchedScanQueueService
    {
        // jobExternalId: EXTERNAL, made by the client, not by the server (see
        // UnmatchedScanJob.JobExternalId): the UUID the page made for the job and knows it by (the
        // job's Id stays on the server), the start's idempotency key. Known for the same folder: that
        // job, never a second run; known for another folder: UnmatchedScanJobExternalIdConflictException.
        // A new id while the folder is queued or scanned joins that scan, and is kept as a joined id of it
        // for as long as the scan is held (then recorded like it). Returns the external id of the job the
        // start runs as: its own, or the one of the scan it joined (which the page then follows); never
        // the job's Id. By what became of the scan an id (its own or joined) leads to:
        // - active: its state, whatever the send, no action and no event;
        // - ended but still held: the first send reuses an id (UnmatchedScanJobIdReusedException), a resend
        //   gets UnmatchedScanJobEndedException with how it ended;
        // - dropped, or canceled or failed before its start: UnmatchedScanJobEndedException on both sends.
        // resend: the tab sends the start again after no answer. For an id nothing is known of, a resend
        // is the first send that never arrived, and starts as such
        // origin: who sent the start (null for a start with no browser behind it: the scan-unmatched route): recorded
        // as the job's origin, or added to its joinedBy when the start joins a scan, and named by the Queued event
        Task<UnmatchedScanStartResult> EnqueueAsync(string rootFolderPath, Guid jobExternalId, JobEventOrigin? origin = null, bool resend = false);
        // What the server remembers of an id it holds no job for (see UnmatchedScanJobRecord)
        bool TryFindRecord(Guid jobExternalId, out UnmatchedScanJobRecord? record);
        // The worker has returned from a job (completed, failed, canceled or stopped): from then on it no longer
        // blocks the scans queued behind it. A canceled scan is ended for the page at once, but the single worker
        // may still be listing its folder (that is not interruptible), and the next scan waits for it
        void ReleaseWorker(Guid unmatchedScanJobId);
        // What the server holds or remembers of an id, read in one step with a single purge (see UnmatchedScanFound)
        UnmatchedScanFound Find(Guid jobExternalId);
        // The active job a queued job waits behind (the running one, else the oldest queued ahead of it). It purges
        // nothing: the caller has just read the job through Find, TryFindJob or TryGetLastJobForPath, which purged
        // the expired ones in the same request. The answer is made of the status passed in, never read again.
        // status is the job's status in the snapshot the answer is made of: it is never read again, so
        // the answer can't tell a status and a blocker taken at two moments
        UnmatchedScanBlocker? FindBlocker(UnmatchedScanJob unmatchedScanJob, string status);
        // The page gave up on a start the server never answered: the job ends Failed, not Canceled, even
        // if the start arrives later. Answers the status it leaves, as Cancel does
        string Fail(Guid jobExternalId, string reason, JobEventOrigin? origin = null);
        // By the job's external id only: what a client sends never finds a job by its Id
        bool TryFindJob(Guid jobExternalId, out UnmatchedScanJob? unmatchedScanJob);
        void UpdateJob(
            Guid id,
            string status,
            List<UnmatchedFileResult>? results = null,
            string? error = null,
            List<string>? warnings = null,
            string? errorReason = null);
        bool TryGetLastJobForPath(string rootFolderPath, out UnmatchedScanJob? unmatchedScanJob);
        // Every job the server holds, queued, running or ended within the hour (records are not listed),
        // newest first: the page of a browser that did not start them lists them with its own. Each is
        // read as one snapshot under the same gate: consistent with starts, stops and drops, while a
        // worker transition may land between two rows (the page treats each row on its own)
        IReadOnlyList<UnmatchedScanJobListing> ListJobs();
        // The worker's last resort when the Failed write of a job did not go through: the job must
        // not stay active (every later start of its folder would join it, and it would never expire)
        void ForceFailed(Guid unmatchedScanJobId, string error, string errorReason);
        // A cancel is final whenever it arrives, and answers the status it leaves. A queued or running
        // job (found by its external id only) becomes Canceled; a finished one is left as it is and
        // its real status is answered. An id with a record (replaced, expired, failed, canceled) answers
        // the record's status and changes nothing. An id the server knows nothing of (the cancel got
        // there before the start) is recorded Canceled and answers Canceled: a start with it is refused
        // with UnmatchedScanJobEndedException, never run or joined. Records are kept 24 hours, at most
        // 5000 (the oldest dropped first). One job serves every page following it: the one that started
        // it and those that joined it
        string Cancel(Guid jobExternalId, JobEventOrigin? origin = null);
        ChannelReader<UnmatchedScanJob> Reader { get; }
        // The answer to "Queue my scan": the job's waiting scan is acknowledged by this browser and tab, once. A
        // repeat finds it recorded and answers so, without an event; a job that ended, or that nothing is
        // known of, is left as it is
        UnmatchedScanAcknowledgement Acknowledge(Guid jobExternalId, JobEventOrigin origin);
        // Returns after one purge pass, once an ended job's hour is up (the next expiresAt among the held
        // jobs, moved by every new end): the caller loops. Expiry is announced at its time, not at the
        // next request
        Task PurgeWhenDueAsync(CancellationToken cancellationToken);
    }
}
