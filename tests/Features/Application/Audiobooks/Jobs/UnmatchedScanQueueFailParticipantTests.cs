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
    // A fail of an active scan comes from the browser and tab that started it or one that joined it (a participant,
    // compared by both ids, as joinedBy is): origins are declared by the client, so this guards against mistakes
    // and naive misuse, not a client that copies another's ids
    [Trait("Area", "Jobs")]
    [Trait("Name", "UnmatchedScanQueueFailParticipantTests")]
    [Trait("Category", "Application")]
    public sealed class UnmatchedScanQueueFailParticipantTests : BaseTests
    {
        private const string RootFolderPath = "/library/import";
        private const string PageReason = "start-unanswered";
        private static readonly JobEventOrigin FirstTab = new("browser-1", "session-1");
        private static readonly JobEventOrigin SameBrowserOtherTab = new("browser-1", "session-2");
        private static readonly JobEventOrigin OtherBrowser = new("browser-2", "session-3");
        private static readonly JobEventOrigin ThirdBrowser = new("browser-3", "session-4");

        [Fact]
        public async Task Fail_FromTheOriginOfTheScan_IsAccepted_AndNamesIt()
        {
            var queue = CreateQueue();
            var scan = Guid.NewGuid();
            await queue.EnqueueAsync(RootFolderPath, scan, FirstTab);
            queue.TakeEvents();

            var status = queue.Fail(scan, PageReason, FirstTab);

            Assert.Equal(UnmatchedScanStatus.Failed, status);
            var ended = Assert.Single(queue.TakeEvents());
            Assert.Equal(FirstTab, ended.TriggeredBy);
        }

        [Fact]
        public async Task Fail_FromABrowserThatJoinedTheScan_IsAccepted()
        {
            var queue = CreateQueue();
            var scan = Guid.NewGuid();
            await queue.EnqueueAsync(RootFolderPath, scan, FirstTab);
            await queue.EnqueueAsync(RootFolderPath, Guid.NewGuid(), OtherBrowser);

            Assert.Equal(UnmatchedScanStatus.Failed, queue.Fail(scan, PageReason, OtherBrowser));
        }

        [Theory]
        [InlineData("other-browser")]
        [InlineData("same-browser-other-tab")]
        [InlineData("no-origin")]
        public async Task Fail_FromANonParticipant_IsRefused_AndChangesNothing_NoEventAndNoCancellation(string sender)
        {
            var queue = CreateQueue();
            var scan = Guid.NewGuid();
            await queue.EnqueueAsync(RootFolderPath, scan, FirstTab);
            await queue.EnqueueAsync(RootFolderPath, Guid.NewGuid(), OtherBrowser);
            queue.TakeEvents();
            var origin = sender switch
            {
                "other-browser" => ThirdBrowser,
                "same-browser-other-tab" => SameBrowserOtherTab,
                _ => null,
            };

            var refusal = Assert.Throws<UnmatchedScanNotParticipantException>(() => queue.Fail(scan, PageReason, origin));

            Assert.Equal(scan, refusal.JobExternalId);
            Assert.True(queue.TryFindJob(scan, out var job));
            Assert.Equal(UnmatchedScanStatus.Queued, job!.Snapshot().Status);
            Assert.False(job.CancellationToken.IsCancellationRequested);
            Assert.False(queue.TryFindRecord(scan, out _));
            Assert.Empty(queue.TakeEvents());
        }

        // The old endpoint has no browser behind it: it can fail only a scan no browser started
        [Fact]
        public async Task Fail_WithNoOrigin_IsAcceptedForAScanThatHasNone()
        {
            var queue = CreateQueue();
            var scan = Guid.NewGuid();
            await queue.EnqueueAsync(RootFolderPath, scan);

            Assert.Equal(UnmatchedScanStatus.Failed, queue.Fail(scan, PageReason, null));
        }

        [Fact]
        public async Task Fail_OfAnEndedScan_AnswersItsStatusToAnyone_AsBefore()
        {
            var queue = CreateQueue();
            var scan = Guid.NewGuid();
            await queue.EnqueueAsync(RootFolderPath, scan, FirstTab);
            queue.Cancel(scan, FirstTab);

            Assert.Equal(UnmatchedScanStatus.Canceled, queue.Fail(scan, PageReason, ThirdBrowser));
        }

        [Fact]
        public void Fail_OfAnIdTheServerDoesNotKnow_IsRecordedFromAnyone_AsBefore()
        {
            var queue = CreateQueue();
            var unknown = Guid.NewGuid();

            Assert.Equal(UnmatchedScanStatus.Failed, queue.Fail(unknown, PageReason, ThirdBrowser));
            Assert.True(queue.TryFindRecord(unknown, out var record));
            Assert.Equal(UnmatchedScanStatus.Failed, record!.Status);
        }

        [Fact]
        public async Task Cancel_StaysOpenToEveryBrowser()
        {
            var queue = CreateQueue();
            var scan = Guid.NewGuid();
            await queue.EnqueueAsync(RootFolderPath, scan, FirstTab);

            Assert.Equal(UnmatchedScanStatus.Canceled, queue.Cancel(scan, ThirdBrowser));
        }

        private static UnmatchedScanQueueService CreateQueue() =>
            UnmatchedScanQueueEvents.CreateObserved(
                NullLogger<UnmatchedScanQueueService>.Instance,
                new Mock<IFileSystemSemanticsResolver>().Object);
    }
}
