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
using System.Threading.Channels;
using Listenarr.Tests.Common;
using Microsoft.AspNetCore.SignalR;
using Microsoft.Extensions.Logging.Abstractions;

namespace Listenarr.Tests.Features.Infrastructure.Library.Scanning;

// The pages follow a finished scan until the server drops it: the worker publishes each drop the queue
// hands over (a newer scan of the folder, the hour of retention) as UnmatchedScanJobChanged
[Trait("Name", "UnmatchedScanBackgroundServiceJobChangeTests")]
[Trait("Category", "BackgroundWorkers")]
public sealed class UnmatchedScanBackgroundServiceJobChangeTests : BaseTests
{
    private const string FolderPath = "/library/import";
    private const string OtherFolderPath = "/library/other";
    private static readonly TimeSpan WaitLimit = TimeSpan.FromSeconds(5);

    [Fact]
    public async Task ExecuteAsync_ANewScanOfTheFolder_PublishesTheReplacedJobWithTheNewOnesId()
    {
        var clock = new MovableClock();
        var queue = CreateQueue(clock);
        var older = await CompletedAsync(queue, FolderPath);
        var published = Channel.CreateUnbounded<JsonElement>();
        await using var worker = await StartAsync(queue, CreateHub(change =>
        {
            if (IsDrop(change)) published.Writer.TryWrite(change);
            return Task.CompletedTask;
        }));

        var newer = (await queue.EnqueueAsync(FolderPath, Guid.NewGuid())).JobExternalId;

        var change = await published.Reader.ReadAsync().AsTask().WaitAsync(WaitLimit);
        Assert.Equal(older.ToString(), change.GetProperty("jobExternalId").GetString());
        Assert.Equal(UnmatchedScanStatus.Replaced, change.GetProperty("status").GetString());
        Assert.Equal(newer.ToString(), change.GetProperty("replacedBy").GetString());
        Assert.Equal(3, change.EnumerateObject().Count());
    }

    // No request reaches the queue after the job completed: its timer purges it at its hour
    [Fact]
    public async Task ExecuteAsync_ACompletedJobReachingItsHour_PublishesItExpired_WithoutAnyRequest()
    {
        var clock = new MovableClock();
        var queue = CreateQueue(clock);
        var completed = await CompletedAsync(queue, FolderPath);
        var published = Channel.CreateUnbounded<JsonElement>();
        await using var worker = await StartAsync(queue, CreateHub(change =>
        {
            if (IsDrop(change)) published.Writer.TryWrite(change);
            return Task.CompletedTask;
        }));

        // The timer is made on the worker's thread once the service started: a move before it is not seen
        await clock.WaitForPendingTimersAsync(1, CancellationToken.None).WaitAsync(WaitLimit);
        clock.Advance(TimeSpan.FromHours(1));

        var change = await published.Reader.ReadAsync().AsTask().WaitAsync(WaitLimit);
        Assert.Equal(completed.ToString(), change.GetProperty("jobExternalId").GetString());
        Assert.Equal(UnmatchedScanStatus.Expired, change.GetProperty("status").GetString());
        Assert.Equal(2, change.EnumerateObject().Count());
    }

    [Fact]
    public async Task ExecuteAsync_APublishThatFails_DoesNotStopTheAnnouncementsAfterIt()
    {
        var queue = CreateQueue(new MovableClock());
        await CompletedAsync(queue, FolderPath);
        var second = await CompletedAsync(queue, OtherFolderPath);
        var attempts = 0;
        var published = Channel.CreateUnbounded<JsonElement>();
        await using var worker = await StartAsync(queue, CreateHub(change =>
        {
            if (!IsDrop(change)) return Task.CompletedTask;
            if (Interlocked.Increment(ref attempts) == 1) throw new HubException("hub unavailable");
            if (IsDrop(change)) published.Writer.TryWrite(change);
            return Task.CompletedTask;
        }));

        await queue.EnqueueAsync(FolderPath, Guid.NewGuid());
        await queue.EnqueueAsync(OtherFolderPath, Guid.NewGuid());

        var change = await published.Reader.ReadAsync().AsTask().WaitAsync(WaitLimit);
        Assert.Equal(second.ToString(), change.GetProperty("jobExternalId").GetString());
    }

    // These tests follow the drops; the start of each job they make is told too, and has its own tests
    private static bool IsDrop(JsonElement change) =>
        change.GetProperty("status").GetString() is UnmatchedScanStatus.Replaced or UnmatchedScanStatus.Expired;

    private static UnmatchedScanQueueService CreateQueue(TimeProvider clock) =>
        new(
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

    // The worker reaches each job and has nothing to do with it: only the drops are under test
    private static async Task<RunningWorker> StartAsync(
        UnmatchedScanQueueService queue,
        Mock<IHubContext<SettingsHub>> hub)
    {
        var processor = new Mock<IUnmatchedScanProcessor>();
        processor.Setup(candidate => candidate.ProcessJobAsync(It.IsAny<UnmatchedScanJob>(), It.IsAny<CancellationToken>()))
            .Returns(Task.CompletedTask);
        var service = new UnmatchedScanBackgroundService(
            queue,
            processor.Object,
            TestLibraryFilesystemReadiness.Ready(),
            NullLogger<UnmatchedScanBackgroundService>.Instance,
            hub.Object,
            new Mock<IAppMetricsService>().Object);
        await service.StartAsync(CancellationToken.None);
        return new RunningWorker(service);
    }

    private sealed class RunningWorker(UnmatchedScanBackgroundService service) : IAsyncDisposable
    {
        public async ValueTask DisposeAsync() => await service.StopAsync(CancellationToken.None);
    }

    // Only UnmatchedScanJobChanged is expected: any other event is a failure of the strict proxy
    private static Mock<IHubContext<SettingsHub>> CreateHub(Func<JsonElement, Task> onChange)
    {
        var proxy = new Mock<IClientProxy>(MockBehavior.Strict);
        proxy.Setup(candidate => candidate.SendCoreAsync(
                "UnmatchedScanJobChanged",
                It.IsAny<object?[]>(),
                It.IsAny<CancellationToken>()))
            .Returns<string, object?[], CancellationToken>((_, arguments, _) =>
                onChange(JsonSerializer.SerializeToElement(arguments[0])));
        var clients = new Mock<IHubClients>(MockBehavior.Strict);
        clients.SetupGet(candidate => candidate.All).Returns(proxy.Object);
        var hub = new Mock<IHubContext<SettingsHub>>(MockBehavior.Strict);
        hub.SetupGet(candidate => candidate.Clients).Returns(clients.Object);
        return hub;
    }
}
