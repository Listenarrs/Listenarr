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

namespace Listenarr.Tests.Features.Infrastructure.Library.Scanning;

// The pages follow a finished scan until the server drops it: the worker's expiry timer purges the job
// at its hour, and the queue queues each drop (a newer scan of the folder, the hour of retention) as an
// UnmatchedScanJobChanged event
[Trait("Name", "UnmatchedScanBackgroundServiceJobChangeTests")]
[Trait("Category", "BackgroundWorkers")]
public sealed class UnmatchedScanBackgroundServiceJobChangeTests : BaseTests
{
    private const string FolderPath = "/library/import";
    private static readonly TimeSpan WaitLimit = TimeSpan.FromSeconds(5);
    private static readonly TimeSpan Retention = TimeSpan.FromHours(1);

    // No request reaches the queue after the job completed: the worker's timer purges it at its hour
    [Fact]
    public async Task ExecuteAsync_ACompletedJobReachingItsHour_QueuesItExpired_WithoutAnyRequest()
    {
        var clock = new MovableClock();
        var queue = CreateQueue(clock);
        var completed = await CompletedAsync(queue, FolderPath);
        await using var worker = await StartAsync(queue);

        // The timer is made on the worker's thread once the service started: a move before it is not seen
        await clock.WaitForPendingTimersAsync(1, CancellationToken.None).WaitAsync(WaitLimit);
        clock.Advance(Retention);

        var change = await NextDropAsync(queue);
        Assert.Equal(new UnmatchedScanJobChange(completed, UnmatchedScanStatus.Expired), change);
    }

    // The worker not running, nothing purges at the hour: the timer is what announces it
    [Fact]
    public async Task ExecuteAsync_NoWorker_NothingIsQueuedForAnExpiryUntilARequestReachesTheQueue()
    {
        var clock = new MovableClock();
        var queue = CreateQueue(clock);
        await CompletedAsync(queue, FolderPath);
        while (queue.TryReadChange(out _)) { }

        clock.Advance(Retention);

        Assert.False(queue.TryReadChange(out _));
    }

    // Polled: the worker's timer purges on its own thread
    private static async Task<UnmatchedScanJobChange> NextDropAsync(UnmatchedScanQueueService queue)
    {
        using var limit = new CancellationTokenSource(WaitLimit);
        while (true)
        {
            while (queue.TryReadChange(out var change))
                if (change!.Status is UnmatchedScanStatus.Replaced or UnmatchedScanStatus.Expired) return change;
            await Task.Delay(5, limit.Token);
        }
    }

    private static UnmatchedScanQueueService CreateQueue(TimeProvider clock) =>
        UnmatchedScanQueueEvents.CreateObserved(
            NullLogger<UnmatchedScanQueueService>.Instance,
            new Mock<IFileSystemSemanticsResolver>().Object,
            clock);

    private static async Task<Guid> CompletedAsync(UnmatchedScanQueueService queue, string path)
    {
        var jobExternalId = Guid.NewGuid();
        var jobId = await queue.EnqueueJobIdAsync(path, jobExternalId);
        queue.UpdateJob(jobId, UnmatchedScanStatus.Completed, new List<UnmatchedFileResult>());
        return jobExternalId;
    }

    // The worker reaches each job and has nothing to do with it: only the expiry timer is under test
    private static async Task<RunningWorker> StartAsync(UnmatchedScanQueueService queue)
    {
        var processor = new Mock<IUnmatchedScanProcessor>();
        processor.Setup(candidate => candidate.ProcessJobAsync(It.IsAny<UnmatchedScanJob>(), It.IsAny<CancellationToken>()))
            .Returns(Task.CompletedTask);
        var service = new UnmatchedScanBackgroundService(
            queue,
            processor.Object,
            TestLibraryFilesystemReadiness.Ready(),
            NullLogger<UnmatchedScanBackgroundService>.Instance,
            new Mock<IAppMetricsService>().Object);
        await service.StartAsync(CancellationToken.None);
        return new RunningWorker(service);
    }

    private sealed class RunningWorker(UnmatchedScanBackgroundService service) : IAsyncDisposable
    {
        public async ValueTask DisposeAsync() => await service.StopAsync(CancellationToken.None);
    }
}
