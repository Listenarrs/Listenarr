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

// A browser that did not start a scan is told of it as it starts: the worker publishes the job made
// (Queued) and the job taken (Processing) as UnmatchedScanJobChanged, with only the keys that are set
[Trait("Name", "UnmatchedScanBackgroundServiceStartChangeTests")]
[Trait("Category", "BackgroundWorkers")]
public sealed class UnmatchedScanBackgroundServiceStartChangeTests : BaseTests
{
    private const string FolderPath = "/library/import";
    private const string OtherFolderPath = "/library/other";
    private static readonly TimeSpan WaitLimit = TimeSpan.FromSeconds(5);

    [Fact]
    public async Task ExecuteAsync_ANewJob_PublishesItQueued_WithItsFolderAndStartTime_AndNothingElse()
    {
        var clock = new MovableClock();
        var queue = CreateQueue(clock);
        var published = Channel.CreateUnbounded<JsonElement>();
        await using var worker = await StartAsync(queue, published);
        var jobExternalId = Guid.NewGuid();

        await queue.EnqueueAsync(FolderPath, jobExternalId);

        var change = await published.Reader.ReadAsync().AsTask().WaitAsync(WaitLimit);
        Assert.Equal(jobExternalId.ToString(), change.GetProperty("jobExternalId").GetString());
        Assert.Equal(UnmatchedScanStatus.Queued, change.GetProperty("status").GetString());
        Assert.Equal(FolderPath, change.GetProperty("rootFolderPath").GetString());
        Assert.Equal(clock.GetUtcNow().UtcDateTime, change.GetProperty("startedAt").GetDateTime().ToUniversalTime());
        Assert.Equal(4, change.EnumerateObject().Count());
    }

    [Fact]
    public async Task ExecuteAsync_AJobBehindAnother_PublishesItQueued_WithWhatItWaitsBehind()
    {
        var clock = new MovableClock();
        var queue = CreateQueue(clock);
        await queue.EnqueueAsync(OtherFolderPath, Guid.NewGuid());
        var firstStartedAt = clock.GetUtcNow().UtcDateTime;
        clock.Advance(TimeSpan.FromSeconds(3));
        var published = Channel.CreateUnbounded<JsonElement>();
        await using var worker = await StartAsync(queue, published);
        await SkipAsync(published, 1);
        var second = Guid.NewGuid();

        await queue.EnqueueAsync(FolderPath, second);

        var change = await published.Reader.ReadAsync().AsTask().WaitAsync(WaitLimit);
        Assert.Equal(second.ToString(), change.GetProperty("jobExternalId").GetString());
        var blockedBy = change.GetProperty("blockedBy");
        Assert.Equal(OtherFolderPath, blockedBy.GetProperty("rootFolderPath").GetString());
        Assert.Equal(firstStartedAt, blockedBy.GetProperty("startedAt").GetDateTime().ToUniversalTime());
        Assert.Equal(5, change.EnumerateObject().Count());
    }

    [Fact]
    public async Task ExecuteAsync_TheWorkerTakingAJob_PublishesItProcessing_WithItsFolderAndStartTime()
    {
        var clock = new MovableClock();
        var queue = CreateQueue(clock);
        var jobExternalId = Guid.NewGuid();
        var jobId = await queue.EnqueueJobIdAsync(FolderPath, jobExternalId);
        var enqueuedAt = clock.GetUtcNow().UtcDateTime;
        clock.Advance(TimeSpan.FromSeconds(2));
        var published = Channel.CreateUnbounded<JsonElement>();
        await using var worker = await StartAsync(queue, published);
        await SkipAsync(published, 1);

        queue.UpdateJob(jobId, UnmatchedScanStatus.Processing);

        var change = await published.Reader.ReadAsync().AsTask().WaitAsync(WaitLimit);
        Assert.Equal(jobExternalId.ToString(), change.GetProperty("jobExternalId").GetString());
        Assert.Equal(UnmatchedScanStatus.Processing, change.GetProperty("status").GetString());
        Assert.Equal(FolderPath, change.GetProperty("rootFolderPath").GetString());
        Assert.Equal(enqueuedAt, change.GetProperty("startedAt").GetDateTime().ToUniversalTime());
        Assert.Equal(4, change.EnumerateObject().Count());
    }

    private static async Task SkipAsync(Channel<JsonElement> published, int count)
    {
        for (var skipped = 0; skipped < count; skipped++)
            await published.Reader.ReadAsync().AsTask().WaitAsync(WaitLimit);
    }

    private static UnmatchedScanQueueService CreateQueue(TimeProvider clock) =>
        new(
            NullLogger<UnmatchedScanQueueService>.Instance,
            new Mock<IFileSystemSemanticsResolver>().Object,
            clock);

    // The worker reaches each job and has nothing to do with it: only what the queue hands over is under test
    private static async Task<RunningWorker> StartAsync(UnmatchedScanQueueService queue, Channel<JsonElement> published)
    {
        var processor = new Mock<IUnmatchedScanProcessor>();
        processor.Setup(candidate => candidate.ProcessJobAsync(It.IsAny<UnmatchedScanJob>(), It.IsAny<CancellationToken>()))
            .Returns(Task.CompletedTask);
        var service = new UnmatchedScanBackgroundService(
            queue,
            processor.Object,
            TestLibraryFilesystemReadiness.Ready(),
            NullLogger<UnmatchedScanBackgroundService>.Instance,
            CreateHub(published).Object,
            new Mock<IAppMetricsService>().Object);
        await service.StartAsync(CancellationToken.None);
        return new RunningWorker(service);
    }

    private sealed class RunningWorker(UnmatchedScanBackgroundService service) : IAsyncDisposable
    {
        public async ValueTask DisposeAsync() => await service.StopAsync(CancellationToken.None);
    }

    // Only UnmatchedScanJobChanged is expected: any other event is a failure of the strict proxy
    private static Mock<IHubContext<SettingsHub>> CreateHub(Channel<JsonElement> published)
    {
        var proxy = new Mock<IClientProxy>(MockBehavior.Strict);
        proxy.Setup(candidate => candidate.SendCoreAsync(
                "UnmatchedScanJobChanged",
                It.IsAny<object?[]>(),
                It.IsAny<CancellationToken>()))
            .Returns<string, object?[], CancellationToken>((_, arguments, _) =>
            {
                published.Writer.TryWrite(JsonSerializer.SerializeToElement(arguments[0]));
                return Task.CompletedTask;
            });
        var clients = new Mock<IHubClients>(MockBehavior.Strict);
        clients.SetupGet(candidate => candidate.All).Returns(proxy.Object);
        var hub = new Mock<IHubContext<SettingsHub>>(MockBehavior.Strict);
        hub.SetupGet(candidate => candidate.Clients).Returns(clients.Object);
        return hub;
    }
}
