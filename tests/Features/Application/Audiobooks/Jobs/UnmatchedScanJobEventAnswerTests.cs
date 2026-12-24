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
using System.Text.Json;
using Listenarr.Application.Realtime.JobEvents;
using Listenarr.Tests.Common;

namespace Listenarr.Tests.Features.Application.Audiobooks.Jobs
{
    // What the answers about one scan say: why it failed, when it is removed, what it waits behind, and never the
    // id the server gave it
    [Trait("Name", "UnmatchedScanJobEventAnswerTests")]
    [Trait("Category", "Application")]
    public sealed class UnmatchedScanJobEventAnswerTests : BaseTests
    {
        private const int ImportFolderId = UnmatchedScanHandlerHarness.ImportFolderId;
        private const int OtherFolderId = UnmatchedScanHandlerHarness.OtherFolderId;
        private static readonly JobEventOrigin FirstTab = new("browser-1", "session-1");

        [Fact]
        public async Task Status_AQueuedScanBehindAnother_NamesWhatBlocksIt_AndTheOneAheadDoesNot()
        {
            var harness = new UnmatchedScanHandlerHarness();
            var ahead = await StartAsync(harness, OtherFolderId);
            var behind = await StartAsync(harness, ImportFolderId);

            var waiting = StatusOf(harness, behind);

            Assert.Equal(UnmatchedScanStatus.Queued, waiting.Status);
            Assert.Equal("/library/other", waiting.BlockedBy!.RootFolderPath);
            Assert.Null(StatusOf(harness, ahead).BlockedBy);
        }

        [Theory]
        [InlineData(UnmatchedScanFailureReason.FolderChanged, UnmatchedScanFailureReason.FolderChanged)]
        // A failure held without a reason is still one the page can explain, as in the results answer
        [InlineData(null, UnmatchedScanFailureReason.ScanFailed)]
        public async Task Status_AHeldFailedScan_GivesItsReason(string? failure, string expectedReason)
        {
            var harness = new UnmatchedScanHandlerHarness();
            var scan = await StartAsync(harness, ImportFolderId);
            harness.Queue.UpdateJob(ServerIdOf(harness, scan), UnmatchedScanStatus.Failed, error: "internal", errorReason: failure);

            var status = StatusOf(harness, scan);

            Assert.Equal(UnmatchedScanStatus.Failed, status.Status);
            Assert.Equal(expectedReason, status.ErrorReason);
        }

        [Fact]
        public async Task Status_AHeldScanThatDidNotFail_HasNoReason()
        {
            var harness = new UnmatchedScanHandlerHarness();

            Assert.Null(StatusOf(harness, await StartAsync(harness, ImportFolderId)).ErrorReason);
        }

        // The page marks a scan's results gone when the scan is removed, without asking: the answer says when
        [Fact]
        public async Task Status_SaysWhenTheScanIsRemoved_OnceItEnded()
        {
            var harness = new UnmatchedScanHandlerHarness();
            var scan = await StartAsync(harness, ImportFolderId);
            Assert.Null(StatusOf(harness, scan).ExpiresAt);

            harness.Queue.UpdateJob(ServerIdOf(harness, scan), UnmatchedScanStatus.Completed, new List<UnmatchedFileResult>());

            Assert.True(harness.Queue.TryFindJob(scan, out var held));
            Assert.Equal(held!.Snapshot().CompletedAt!.Value.AddHours(1), StatusOf(harness, scan).ExpiresAt);
        }

        // The page gave up on a start the server had not received: that start is refused when it comes, with the reason
        [Fact]
        public async Task Fail_AnIdTheServerNeverHeard_IsFailed_AndItsLateStartIsRefusedWithTheReason()
        {
            var harness = new UnmatchedScanHandlerHarness();
            var scan = Guid.NewGuid();

            var failed = Assert.IsType<UnmatchedScanStopResponse>(
                harness.Handler.Fail(scan, UnmatchedScanFailureReason.StartUnanswered, FirstTab).Body);
            var lateStart = await harness.Handler.StartAsync(ImportFolderId, scan, FirstTab, default, resend: true);

            Assert.Equal(UnmatchedScanStatus.Failed, failed.Status);
            Assert.Equal(409, lateStart.Status);
            var refusal = Assert.IsType<JobEventError>(lateStart.Body);
            Assert.Equal(UnmatchedScanErrorCodes.JobEnded, refusal.Code);
            Assert.Equal(UnmatchedScanStatus.Failed, refusal.Details!["status"]);
            Assert.Equal(UnmatchedScanFailureReason.StartUnanswered, refusal.Details["errorReason"]);
            Assert.False(harness.Queue.TryFindJob(scan, out _));
        }

        // The page knows its scan by its UUID only
        [Fact]
        public async Task EveryAnswerAboutAScan_NamesItsJobExternalId_NeverTheIdTheServerGaveIt()
        {
            var harness = new UnmatchedScanHandlerHarness();
            var scan = Guid.NewGuid();
            var started = await harness.Handler.StartAsync(ImportFolderId, scan, FirstTab, default);
            var serverId = ServerIdOf(harness, scan).ToString();

            var answers = new[]
            {
                started,
                harness.Handler.Status(scan),
                harness.Handler.Results(scan),
                harness.Handler.List(),
                harness.Handler.Acknowledge(scan, FirstTab),
                harness.Handler.Cancel(scan, FirstTab),
            };

            Assert.All(answers, answer =>
            {
                var json = JsonSerializer.Serialize(answer.Body, answer.Body.GetType());
                Assert.Contains(scan.ToString(), json, StringComparison.Ordinal);
                Assert.DoesNotContain(serverId, json, StringComparison.Ordinal);
            });
        }

        private static async Task<Guid> StartAsync(UnmatchedScanHandlerHarness harness, int rootFolderId)
        {
            var scan = Guid.NewGuid();
            Assert.Equal(200, (await harness.Handler.StartAsync(rootFolderId, scan, FirstTab, default)).Status);
            return scan;
        }

        private static UnmatchedScanStatusResponse StatusOf(UnmatchedScanHandlerHarness harness, Guid scan) =>
            Assert.IsType<UnmatchedScanStatusResponse>(harness.Handler.Status(scan).Body);

        private static Guid ServerIdOf(UnmatchedScanHandlerHarness harness, Guid scan)
        {
            Assert.True(harness.Queue.TryFindJob(scan, out var held));
            return held!.Id;
        }
    }
}
