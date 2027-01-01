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
    // A scan dropped as Replaced keeps how it ended: its event and its record say it, so a page that never
    // saw the end (a new tab, a resync) still shows a canceled scan as canceled, with its own end time
    [Trait("Name", "UnmatchedScanQueueReplacedEndTests")]
    [Trait("Category", "Application")]
    public sealed class UnmatchedScanQueueReplacedEndTests : BaseTests
    {
        private const string RootFolderPath = "/library/import";
        private static readonly JobEventOrigin FirstTab = new("browser-1", "session-1");

        [Fact]
        public async Task ACanceledScanThatIsReplaced_SaysItWasCanceledAtItsOwnEndTimeByWhom_NoCountNoReason()
        {
            var queue = CreateQueue();
            var older = (await queue.EnqueueAsync(RootFolderPath, Guid.NewGuid())).JobExternalId;
            queue.Cancel(older, FirstTab);
            queue.TryFindJob(older, out var job);
            var canceledAt = job!.Snapshot().CompletedAt;
            queue.TakeEvents();

            await queue.EnqueueAsync(RootFolderPath, Guid.NewGuid());

            var replaced = queue.TakeEvents().Single(queuedEvent => queuedEvent.JobExternalId == older);
            var expected = new UnmatchedScanEnd(UnmatchedScanStatus.Canceled, canceledAt, null, null, null, FirstTab);
            Assert.NotNull(canceledAt);
            Assert.Equal(expected, replaced.Payload["ended"]);
            Assert.True(queue.TryFindRecord(older, out var record));
            Assert.Equal(expected, record!.End);
        }

        [Fact]
        public async Task ACompletedScanThatIsReplaced_SaysItsCounts()
        {
            var queue = CreateQueue();
            var older = (await queue.EnqueueAsync(RootFolderPath, Guid.NewGuid())).JobExternalId;
            queue.TryFindJob(older, out var job);
            queue.UpdateJob(job!.Id, UnmatchedScanStatus.Completed, new List<UnmatchedFileResult>());
            queue.TakeEvents();

            await queue.EnqueueAsync(RootFolderPath, Guid.NewGuid());

            var replaced = queue.TakeEvents().Single(queuedEvent => queuedEvent.JobExternalId == older);
            var ended = Assert.IsType<UnmatchedScanEnd>(replaced.Payload["ended"]);
            Assert.Equal(UnmatchedScanStatus.Completed, ended.Status);
            Assert.Equal(job.Snapshot().CompletedAt, ended.CompletedAt);
            Assert.Equal(0, ended.Count);
            Assert.Equal(0, ended.WarningCount);
            Assert.Null(ended.ErrorReason);
        }

        [Fact]
        public async Task AFailedScanThatIsReplaced_SaysItsReason()
        {
            var queue = CreateQueue();
            var older = (await queue.EnqueueAsync(RootFolderPath, Guid.NewGuid())).JobExternalId;
            queue.TryFindJob(older, out var job);
            queue.UpdateJob(job!.Id, UnmatchedScanStatus.Failed, null, error: "boom", errorReason: UnmatchedScanFailureReason.FolderChanged);
            queue.TakeEvents();

            await queue.EnqueueAsync(RootFolderPath, Guid.NewGuid());

            var replaced = queue.TakeEvents().Single(queuedEvent => queuedEvent.JobExternalId == older);
            var ended = Assert.IsType<UnmatchedScanEnd>(replaced.Payload["ended"]);
            Assert.Equal(UnmatchedScanStatus.Failed, ended.Status);
            Assert.Equal(UnmatchedScanFailureReason.FolderChanged, ended.ErrorReason);
            Assert.Null(ended.Count);
        }

        private static UnmatchedScanQueueService CreateQueue() =>
            UnmatchedScanQueueEvents.CreateObserved(
                NullLogger<UnmatchedScanQueueService>.Instance,
                new Mock<IFileSystemSemanticsResolver>().Object);
    }
}
