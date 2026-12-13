using System.Collections.Concurrent;
using System.Threading.Channels;
using Listenarr.Tests.Common;
using Microsoft.AspNetCore.SignalR;
using Microsoft.Extensions.Logging.Abstractions;

namespace Listenarr.Tests.Features.Infrastructure.Library.Scanning;

[Trait("Name", "UnmatchedScanBackgroundServiceTests")]
[Trait("Category", "BackgroundWorkers")]
public sealed class UnmatchedScanBackgroundServiceTests : BaseTests
{
    private const string FailedFolderPath = "/library/failed";

    [Fact]
    public async Task ExecuteAsync_NonFatalProcessorFailure_ContinuesWithLaterJobs()
    {
        var first = new UnmatchedScanJob { RootFolderPath = "/library/first", JobExternalId = Guid.NewGuid() };
        var second = new UnmatchedScanJob { RootFolderPath = "/library/second" };
        var channel = Channel.CreateUnbounded<UnmatchedScanJob>();
        await channel.Writer.WriteAsync(first);
        await channel.Writer.WriteAsync(second);
        var queue = CreateQueue(channel, first);
        var processor = new Mock<IUnmatchedScanProcessor>(MockBehavior.Strict);
        var secondProcessed = new TaskCompletionSource(
            TaskCreationOptions.RunContinuationsAsynchronously);
        processor.Setup(candidate => candidate.ProcessJobAsync(
                It.IsAny<UnmatchedScanJob>(),
                It.IsAny<CancellationToken>()))
            .Returns<UnmatchedScanJob, CancellationToken>((job, _) =>
            {
                if (job.Id == first.Id)
                {
                    return Task.FromException(
                        new InvalidOperationException("first scan failed"));
                }

                secondProcessed.TrySetResult();
                return Task.CompletedTask;
            });
        var hub = CreateHubContext(notificationFailure: null);
        var service = CreateService(queue, processor, hub);

        await service.StartAsync(CancellationToken.None);
        try
        {
            await secondProcessed.Task.WaitAsync(TimeSpan.FromSeconds(5));
            queue.Verify(candidate => candidate.UpdateJob(
                first.Id,
                UnmatchedScanStatus.Failed,
                null,
                "first scan failed",
                null,
                UnmatchedScanFailureReason.ScanFailed), Times.Once);
            processor.Verify(candidate => candidate.ProcessJobAsync(
                second,
                It.IsAny<CancellationToken>()), Times.Once);
        }
        finally
        {
            await service.StopAsync(CancellationToken.None);
        }
    }

    [Fact]
    public async Task ExecuteAsync_FailureWithAReason_RecordsAndNotifiesTheReasonOnly()
    {
        var first = new UnmatchedScanJob { RootFolderPath = "/library/first", JobExternalId = Guid.NewGuid() };
        var second = new UnmatchedScanJob { RootFolderPath = "/library/second" };
        var channel = Channel.CreateUnbounded<UnmatchedScanJob>();
        await channel.Writer.WriteAsync(first);
        await channel.Writer.WriteAsync(second);
        var queue = CreateQueue(channel, first);
        var processor = new Mock<IUnmatchedScanProcessor>(MockBehavior.Strict);
        var secondProcessed = new TaskCompletionSource(
            TaskCreationOptions.RunContinuationsAsynchronously);
        processor.Setup(candidate => candidate.ProcessJobAsync(
                It.IsAny<UnmatchedScanJob>(),
                It.IsAny<CancellationToken>()))
            .Returns<UnmatchedScanJob, CancellationToken>((job, _) =>
            {
                if (job.Id == first.Id)
                {
                    return Task.FromException(new UnmatchedScanFailureException(
                        UnmatchedScanFailureReason.FolderUnavailable,
                        "/library/first became unavailable: worker secret"));
                }

                secondProcessed.TrySetResult();
                return Task.CompletedTask;
            });
        var notifications = new ConcurrentQueue<string>();
        var hub = CreateHubContext(notificationFailure: null, notifications);
        var service = CreateService(queue, processor, hub);

        await service.StartAsync(CancellationToken.None);
        try
        {
            await secondProcessed.Task.WaitAsync(TimeSpan.FromSeconds(5));
            Assert.Equal("folder-unavailable", first.ErrorReason);
            var notification = System.Text.Json.JsonDocument.Parse(Assert.Single(notifications)).RootElement;
            // The page knows its job by its external id: the event names it, never the job's id
            Assert.Equal(first.JobExternalId.ToString(), notification.GetProperty("jobExternalId").GetString());
            Assert.False(notification.TryGetProperty("jobId", out _));
            Assert.Equal("folder-unavailable", notification.GetProperty("errorReason").GetString());
            Assert.DoesNotContain("worker secret", notification.GetRawText(), StringComparison.Ordinal);
        }
        finally
        {
            await service.StopAsync(CancellationToken.None);
        }
    }

    // The worker decides from its own job, after recording the failure: a cancel can land between
    // its check and its write (which the cancel then drops). It never reads the job back from the
    // queue, so a job the queue removed meanwhile is decided the same way
    [Theory]
    [InlineData("canceled before it failed")]
    [InlineData("canceled before the failure is written")]
    public async Task ExecuteAsync_JobCanceledAroundItsFailure_IsNeitherFailedNorAnnouncedByTheWorker(string when)
    {
        var first = new UnmatchedScanJob { RootFolderPath = "/library/first", Status = UnmatchedScanStatus.Processing, JobExternalId = Guid.NewGuid() };
        var second = new UnmatchedScanJob { RootFolderPath = "/library/second" };
        var channel = Channel.CreateUnbounded<UnmatchedScanJob>();
        await channel.Writer.WriteAsync(first);
        await channel.Writer.WriteAsync(second);
        var queue = CreateQueue(channel, first);
        if (when == "canceled before the failure is written")
        {
            // The cancel lands first: the queue keeps Canceled and drops the Failed write
            queue.Setup(candidate => candidate.UpdateJob(
                    first.Id,
                    UnmatchedScanStatus.Failed,
                    null,
                    It.IsAny<string?>(),
                    It.IsAny<List<string>?>(),
                    It.IsAny<string?>()))
                .Callback(() => first.Status = UnmatchedScanStatus.Canceled);
        }
        var processor = new Mock<IUnmatchedScanProcessor>(MockBehavior.Strict);
        var secondProcessed = new TaskCompletionSource(
            TaskCreationOptions.RunContinuationsAsynchronously);
        processor.Setup(candidate => candidate.ProcessJobAsync(
                It.IsAny<UnmatchedScanJob>(),
                It.IsAny<CancellationToken>()))
            .Returns<UnmatchedScanJob, CancellationToken>((job, _) =>
            {
                if (job.Id == first.Id)
                {
                    // Canceled, then the filesystem failed before the next checkpoint
                    if (when != "canceled before the failure is written") first.Status = UnmatchedScanStatus.Canceled;
                    return Task.FromException(new IOException("/library/first: input/output error"));
                }

                secondProcessed.TrySetResult();
                return Task.CompletedTask;
            });
        var notifications = new ConcurrentQueue<string>();
        var hub = CreateHubContext(notificationFailure: null, notifications);
        var service = CreateService(queue, processor, hub);

        await service.StartAsync(CancellationToken.None);
        try
        {
            await secondProcessed.Task.WaitAsync(TimeSpan.FromSeconds(5));
            // The cancel was announced when it happened (by the announcer, which this queue stub
            // never feeds): the worker neither reports a failure nor announces the cancel again
            Assert.Empty(notifications);
            Assert.Equal(UnmatchedScanStatus.Canceled, first.Status);
            if (when != "canceled before the failure is written")
            {
                queue.Verify(candidate => candidate.UpdateJob(
                    first.Id,
                    UnmatchedScanStatus.Failed,
                    It.IsAny<List<UnmatchedFileResult>?>(),
                    It.IsAny<string?>(),
                    It.IsAny<List<string>?>(),
                    It.IsAny<string?>()), Times.Never);
            }
        }
        finally
        {
            await service.StopAsync(CancellationToken.None);
        }
    }

    [Fact]
    public async Task ExecuteAsync_InternalCancellation_ContinuesWithLaterJobs()
    {
        var first = new UnmatchedScanJob { RootFolderPath = "/library/first", JobExternalId = Guid.NewGuid() };
        var second = new UnmatchedScanJob { RootFolderPath = "/library/second" };
        var channel = Channel.CreateUnbounded<UnmatchedScanJob>();
        await channel.Writer.WriteAsync(first);
        await channel.Writer.WriteAsync(second);
        var queue = CreateQueue(channel, first);
        var processor = new Mock<IUnmatchedScanProcessor>(MockBehavior.Strict);
        var secondProcessed = new TaskCompletionSource(
            TaskCreationOptions.RunContinuationsAsynchronously);
        processor.Setup(candidate => candidate.ProcessJobAsync(
                It.IsAny<UnmatchedScanJob>(),
                It.IsAny<CancellationToken>()))
            .Returns<UnmatchedScanJob, CancellationToken>((job, _) =>
            {
                if (job.Id == first.Id)
                {
                    return Task.FromCanceled(new CancellationToken(canceled: true));
                }

                secondProcessed.TrySetResult();
                return Task.CompletedTask;
            });
        var hub = CreateHubContext(notificationFailure: null);
        var service = CreateService(queue, processor, hub);

        await service.StartAsync(CancellationToken.None);
        try
        {
            await secondProcessed.Task.WaitAsync(TimeSpan.FromSeconds(5));
            queue.Verify(candidate => candidate.UpdateJob(
                first.Id,
                UnmatchedScanStatus.Failed,
                null,
                It.IsAny<string?>(),
                null,
                UnmatchedScanFailureReason.ScanFailed), Times.Once);
            processor.Verify(candidate => candidate.ProcessJobAsync(
                second,
                It.IsAny<CancellationToken>()), Times.Once);
        }
        finally
        {
            await service.StopAsync(CancellationToken.None);
        }
    }

    [Fact]
    public async Task ExecuteAsync_ProcessorFailureAfterCompletion_PreservesCompletedJob()
    {
        var first = new UnmatchedScanJob
        {
            RootFolderPath = "/library/first",
            Status = UnmatchedScanStatus.Completed,
            Results = []
        };
        var second = new UnmatchedScanJob { RootFolderPath = "/library/second" };
        var channel = Channel.CreateUnbounded<UnmatchedScanJob>();
        await channel.Writer.WriteAsync(first);
        await channel.Writer.WriteAsync(second);
        var queue = CreateQueue(channel, first);
        var processor = new Mock<IUnmatchedScanProcessor>(MockBehavior.Strict);
        var secondProcessed = new TaskCompletionSource(
            TaskCreationOptions.RunContinuationsAsynchronously);
        processor.Setup(candidate => candidate.ProcessJobAsync(
                It.IsAny<UnmatchedScanJob>(),
                It.IsAny<CancellationToken>()))
            .Returns<UnmatchedScanJob, CancellationToken>((job, _) =>
            {
                if (job.Id == first.Id)
                {
                    return Task.FromException(
                        new HubException("completion notification failed"));
                }

                secondProcessed.TrySetResult();
                return Task.CompletedTask;
            });
        var hub = CreateHubContext(notificationFailure: null);
        var service = CreateService(queue, processor, hub);

        await service.StartAsync(CancellationToken.None);
        try
        {
            await secondProcessed.Task.WaitAsync(TimeSpan.FromSeconds(5));
            queue.Verify(candidate => candidate.UpdateJob(
                first.Id,
                UnmatchedScanStatus.Failed,
                It.IsAny<List<UnmatchedFileResult>?>(),
                It.IsAny<string?>(),
                It.IsAny<List<string>?>(),
                It.IsAny<string?>()), Times.Never);
            Assert.Equal(UnmatchedScanStatus.Completed, first.Status);
            processor.Verify(candidate => candidate.ProcessJobAsync(
                second,
                It.IsAny<CancellationToken>()), Times.Once);
        }
        finally
        {
            await service.StopAsync(CancellationToken.None);
        }
    }

    [Fact]
    public async Task ExecuteAsync_FailedStatusUpdateFailure_ContinuesWithLaterJobs()
    {
        var first = new UnmatchedScanJob { RootFolderPath = "/library/first", JobExternalId = Guid.NewGuid() };
        var second = new UnmatchedScanJob { RootFolderPath = "/library/second" };
        var channel = Channel.CreateUnbounded<UnmatchedScanJob>();
        await channel.Writer.WriteAsync(first);
        await channel.Writer.WriteAsync(second);
        var queue = CreateQueue(
            channel,
            first,
            new InvalidOperationException("status store unavailable"));
        var processor = CreateFirstFailureProcessor(first, second, out var secondProcessed);
        var hub = CreateHubContext(notificationFailure: null);
        var service = CreateService(queue, processor, hub);

        await service.StartAsync(CancellationToken.None);
        try
        {
            await secondProcessed.Task.WaitAsync(TimeSpan.FromSeconds(5));
            processor.Verify(candidate => candidate.ProcessJobAsync(
                second,
                It.IsAny<CancellationToken>()), Times.Once);
        }
        finally
        {
            await service.StopAsync(CancellationToken.None);
        }
    }

    // RecordFailure swallows a failed status update: the job must still end Failed (never stay
    // Processing, where every later start of its folder would join it for good), and the page is
    // told once
    [Fact]
    public async Task ExecuteAsync_FailedStatusNotRecorded_ForcesTheJobFailedAndSendsOneFailedEvent()
    {
        var realQueue = new UnmatchedScanQueueService(
            NullLogger<UnmatchedScanQueueService>.Instance,
            new Mock<IFileSystemSemanticsResolver>().Object);
        var queue = new FailedWriteRefusingQueue(realQueue);
        var failedJobExternalId = Guid.NewGuid();
        await queue.EnqueueAsync(FailedFolderPath, failedJobExternalId);
        var processor = new Mock<IUnmatchedScanProcessor>(MockBehavior.Strict);
        processor.Setup(candidate => candidate.ProcessJobAsync(
                It.IsAny<UnmatchedScanJob>(),
                It.IsAny<CancellationToken>()))
            .Returns<UnmatchedScanJob, CancellationToken>((job, _) =>
            {
                queue.UpdateJob(job.Id, UnmatchedScanStatus.Processing);
                return Task.FromException(new InvalidOperationException("scan failed"));
            });
        var notifications = new ConcurrentQueue<string>();
        var announced = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        // The restarted job runs too (and fails as well): its event says the worker is past the first job
        var restartAnnounced = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var hub = CreateHubContext(notificationFailure: null, notifications, onNotification: () =>
        {
            announced.TrySetResult();
            if (notifications.Count >= 2) restartAnnounced.TrySetResult();
        });
        var service = CreateService(queue, processor, hub);

        await service.StartAsync(CancellationToken.None);
        try
        {
            await announced.Task.WaitAsync(TimeSpan.FromSeconds(5));
            Assert.True(realQueue.TryFindJob(failedJobExternalId, out var failedJob));
            var snapshot = failedJob!.Snapshot();
            Assert.Equal(UnmatchedScanStatus.Failed, snapshot.Status);
            Assert.Equal(UnmatchedScanFailureReason.ScanFailed, snapshot.ErrorReason);
            Assert.NotNull(snapshot.CompletedAt);
            var restartedJobExternalId = Guid.NewGuid();
            Assert.Equal(
                restartedJobExternalId,
                (await queue.EnqueueAsync(FailedFolderPath, restartedJobExternalId)).JobExternalId);
            await restartAnnounced.Task.WaitAsync(TimeSpan.FromSeconds(5));
            // One event for the job whose Failed write failed, the other for the job that restarted it
            Assert.Single(notifications, notification => notification.Contains(failedJobExternalId.ToString()));
            Assert.Single(notifications, notification => notification.Contains(restartedJobExternalId.ToString()));
        }
        finally
        {
            await service.StopAsync(CancellationToken.None);
        }
    }

    [Fact]
    public async Task ExecuteAsync_FailureNotificationFailure_ContinuesWithLaterJobs()
    {
        var first = new UnmatchedScanJob { RootFolderPath = "/library/first", JobExternalId = Guid.NewGuid() };
        var second = new UnmatchedScanJob { RootFolderPath = "/library/second" };
        var channel = Channel.CreateUnbounded<UnmatchedScanJob>();
        await channel.Writer.WriteAsync(first);
        await channel.Writer.WriteAsync(second);
        var queue = CreateQueue(channel, first);
        var processor = CreateFirstFailureProcessor(first, second, out var secondProcessed);
        var hub = CreateHubContext(new HubException("hub unavailable"));
        var service = CreateService(queue, processor, hub);

        await service.StartAsync(CancellationToken.None);
        try
        {
            await secondProcessed.Task.WaitAsync(TimeSpan.FromSeconds(5));
            queue.Verify(candidate => candidate.UpdateJob(
                first.Id,
                UnmatchedScanStatus.Failed,
                null,
                "first scan failed",
                null,
                UnmatchedScanFailureReason.ScanFailed), Times.Once);
            processor.Verify(candidate => candidate.ProcessJobAsync(
                second,
                It.IsAny<CancellationToken>()), Times.Once);
        }
        finally
        {
            await service.StopAsync(CancellationToken.None);
        }
    }

    [Fact]
    public async Task ExecuteAsync_JobCanceledWhileQueued_IsSkipped()
    {
        var queue = new UnmatchedScanQueueService(
            NullLogger<UnmatchedScanQueueService>.Instance,
            new Mock<IFileSystemSemanticsResolver>().Object);
        var canceledJobId = await queue.EnqueueAsync("/library/canceled");
        var nextJobId = await queue.EnqueueAsync("/library/next");
        queue.TryCancelById(canceledJobId, out _);
        var processor = new Mock<IUnmatchedScanProcessor>(MockBehavior.Strict);
        var nextProcessed = new TaskCompletionSource(
            TaskCreationOptions.RunContinuationsAsynchronously);
        processor.Setup(candidate => candidate.ProcessJobAsync(
                It.Is<UnmatchedScanJob>(job => job.Id == nextJobId),
                It.IsAny<CancellationToken>()))
            .Returns(() =>
            {
                nextProcessed.TrySetResult();
                return Task.CompletedTask;
            });
        var notifications = new ConcurrentQueue<string>();
        var announced = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var service = CreateService(
            queue,
            processor,
            CreateHubContext(notificationFailure: null, notifications, onNotification: () => announced.TrySetResult()));

        await service.StartAsync(CancellationToken.None);
        try
        {
            await nextProcessed.Task.WaitAsync(TimeSpan.FromSeconds(5));
            await announced.Task.WaitAsync(TimeSpan.FromSeconds(5));
            processor.Verify(candidate => candidate.ProcessJobAsync(
                It.Is<UnmatchedScanJob>(job => job.Id == canceledJobId),
                It.IsAny<CancellationToken>()), Times.Never);
            Assert.True(queue.TryGetJob(canceledJobId, out var canceledJob));
            Assert.Equal(UnmatchedScanStatus.Canceled, canceledJob!.Status);
            // Its pages (another tab following it) learn it ended, as for a running job
            var notification = System.Text.Json.JsonDocument.Parse(Assert.Single(notifications)).RootElement;
            Assert.Equal(
                canceledJob.Snapshot().JobExternalId.ToString(),
                notification.GetProperty("jobExternalId").GetString());
            Assert.True(notification.GetProperty("canceled").GetBoolean());
        }
        finally
        {
            await service.StopAsync(CancellationToken.None);
        }
    }

    // A tab following a queued scan learns of its cancel at once, not when the worker reaches it
    // behind a long scan; and only once
    [Fact]
    public async Task ExecuteAsync_JobCanceledWhileQueued_IsAnnouncedAtOnceWhileAnotherRuns()
    {
        var queue = new UnmatchedScanQueueService(
            NullLogger<UnmatchedScanQueueService>.Instance,
            new Mock<IFileSystemSemanticsResolver>().Object);
        var runningJobId = await queue.EnqueueAsync("/library/running");
        var queuedJobId = await queue.EnqueueAsync("/library/queued");
        var afterJobId = await queue.EnqueueAsync("/library/after");
        var runningStarted = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var releaseRunning = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var afterProcessed = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var processor = new Mock<IUnmatchedScanProcessor>(MockBehavior.Strict);
        processor.Setup(candidate => candidate.ProcessJobAsync(
                It.Is<UnmatchedScanJob>(job => job.Id == runningJobId),
                It.IsAny<CancellationToken>()))
            .Returns(async () =>
            {
                runningStarted.TrySetResult();
                await releaseRunning.Task;
            });
        processor.Setup(candidate => candidate.ProcessJobAsync(
                It.Is<UnmatchedScanJob>(job => job.Id == afterJobId),
                It.IsAny<CancellationToken>()))
            .Returns(() =>
            {
                afterProcessed.TrySetResult();
                return Task.CompletedTask;
            });
        var notifications = new ConcurrentQueue<string>();
        var announced = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var hub = CreateHubContext(notificationFailure: null, notifications, onNotification: () => announced.TrySetResult());
        var service = CreateService(queue, processor, hub);

        await service.StartAsync(CancellationToken.None);
        try
        {
            await runningStarted.Task.WaitAsync(TimeSpan.FromSeconds(5));
            Assert.True(queue.TryCancelById(queuedJobId, out var canceledJob));

            // Announced while the other scan still runs
            await announced.Task.WaitAsync(TimeSpan.FromSeconds(5));
            var notification = System.Text.Json.JsonDocument.Parse(Assert.Single(notifications)).RootElement;
            Assert.Equal(canceledJob!.Snapshot().JobExternalId.ToString(), notification.GetProperty("jobExternalId").GetString());
            Assert.True(notification.GetProperty("canceled").GetBoolean());

            // Reached by the worker afterwards (before the job after it): skipped without a second event
            releaseRunning.TrySetResult();
            await afterProcessed.Task.WaitAsync(TimeSpan.FromSeconds(5));
            Assert.Single(notifications);
            processor.Verify(candidate => candidate.ProcessJobAsync(
                It.Is<UnmatchedScanJob>(job => job.Id == queuedJobId),
                It.IsAny<CancellationToken>()), Times.Never);
        }
        finally
        {
            // Never left blocked, or stopping the service would wait for it forever
            releaseRunning.TrySetResult();
            await service.StopAsync(CancellationToken.None);
        }
    }

    // Canceled just after the worker took it, before it was marked Processing: still a job canceled
    // while queued, announced once (by the announcer), and the next job runs
    [Fact]
    public async Task ExecuteAsync_JobCanceledAfterTheWorkerTookIt_IsAnnouncedOnce()
    {
        var queue = new UnmatchedScanQueueService(
            NullLogger<UnmatchedScanQueueService>.Instance,
            new Mock<IFileSystemSemanticsResolver>().Object);
        var takenJobId = await queue.EnqueueAsync("/library/taken");
        var nextJobId = await queue.EnqueueAsync("/library/next");
        var nextProcessed = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var processor = new Mock<IUnmatchedScanProcessor>(MockBehavior.Strict);
        processor.Setup(candidate => candidate.ProcessJobAsync(
                It.IsAny<UnmatchedScanJob>(),
                It.IsAny<CancellationToken>()))
            .Returns<UnmatchedScanJob, CancellationToken>((job, token) =>
            {
                if (job.Id == nextJobId)
                {
                    nextProcessed.TrySetResult();
                    return Task.CompletedTask;
                }

                // Still Queued: the cancel lands before the processor marks it Processing
                Assert.True(queue.TryCancelById(takenJobId, out _));
                token.ThrowIfCancellationRequested();
                return Task.CompletedTask;
            });
        var notifications = new ConcurrentQueue<string>();
        var announced = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var service = CreateService(
            queue,
            processor,
            CreateHubContext(notificationFailure: null, notifications, onNotification: () => announced.TrySetResult()));

        await service.StartAsync(CancellationToken.None);
        try
        {
            // The worker handles the canceled job before it reaches the next one: a second event
            // from it would be in the list by then
            await nextProcessed.Task.WaitAsync(TimeSpan.FromSeconds(5));
            await announced.Task.WaitAsync(TimeSpan.FromSeconds(5));

            var notification = System.Text.Json.JsonDocument.Parse(Assert.Single(notifications)).RootElement;
            Assert.True(notification.GetProperty("canceled").GetBoolean());
        }
        finally
        {
            await service.StopAsync(CancellationToken.None);
        }
    }

    // A cancel announced while the hub fails is logged and skipped: the next cancel is still announced
    [Fact]
    public async Task ExecuteAsync_AFailedAnnouncement_IsFollowedByTheNext()
    {
        var queue = new UnmatchedScanQueueService(
            NullLogger<UnmatchedScanQueueService>.Instance,
            new Mock<IFileSystemSemanticsResolver>().Object);
        var runningJobId = await queue.EnqueueAsync("/library/running");
        var firstCanceledId = await queue.EnqueueAsync("/library/first-canceled");
        var secondCanceledId = await queue.EnqueueAsync("/library/second-canceled");
        var runningStarted = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var releaseRunning = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var processor = new Mock<IUnmatchedScanProcessor>(MockBehavior.Strict);
        processor.Setup(candidate => candidate.ProcessJobAsync(
                It.Is<UnmatchedScanJob>(job => job.Id == runningJobId),
                It.IsAny<CancellationToken>()))
            .Returns(async () =>
            {
                runningStarted.TrySetResult();
                await releaseRunning.Task;
            });
        var secondAnnounced = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var proxy = new Mock<IClientProxy>(MockBehavior.Strict);
        proxy.SetupSequence(candidate => candidate.SendCoreAsync(
                "UnmatchedScanComplete",
                It.IsAny<object?[]>(),
                It.IsAny<CancellationToken>()))
            .ThrowsAsync(new HubException("hub down"))
            .Returns(() =>
            {
                secondAnnounced.TrySetResult();
                return Task.CompletedTask;
            });
        var clients = new Mock<IHubClients>(MockBehavior.Strict);
        clients.SetupGet(candidate => candidate.All).Returns(proxy.Object);
        var hub = new Mock<IHubContext<SettingsHub>>(MockBehavior.Strict);
        hub.SetupGet(candidate => candidate.Clients).Returns(clients.Object);
        var service = CreateService(queue, processor, hub);

        await service.StartAsync(CancellationToken.None);
        try
        {
            await runningStarted.Task.WaitAsync(TimeSpan.FromSeconds(5));
            Assert.True(queue.TryCancelById(firstCanceledId, out _));
            Assert.True(queue.TryCancelById(secondCanceledId, out _));

            // Announced while the other scan still runs, after the failed one
            await secondAnnounced.Task.WaitAsync(TimeSpan.FromSeconds(5));
        }
        finally
        {
            releaseRunning.TrySetResult();
            await service.StopAsync(CancellationToken.None);
        }
    }

    [Fact]
    public async Task ExecuteAsync_JobCanceledWhileRunning_StaysCanceledAndTheNextJobRuns()
    {
        var queue = new UnmatchedScanQueueService(
            NullLogger<UnmatchedScanQueueService>.Instance,
            new Mock<IFileSystemSemanticsResolver>().Object);
        var runningJobId = await queue.EnqueueAsync("/library/running");
        var nextJobId = await queue.EnqueueAsync("/library/next");
        var runningStarted = new TaskCompletionSource(
            TaskCreationOptions.RunContinuationsAsynchronously);
        var nextProcessed = new TaskCompletionSource(
            TaskCreationOptions.RunContinuationsAsynchronously);
        var processor = new Mock<IUnmatchedScanProcessor>(MockBehavior.Strict);
        processor.Setup(candidate => candidate.ProcessJobAsync(
                It.IsAny<UnmatchedScanJob>(),
                It.IsAny<CancellationToken>()))
            .Returns<UnmatchedScanJob, CancellationToken>(async (job, token) =>
            {
                if (job.Id == nextJobId)
                {
                    nextProcessed.TrySetResult();
                    return;
                }

                queue.UpdateJob(job.Id, UnmatchedScanStatus.Processing);
                runningStarted.TrySetResult();
                await Task.Delay(Timeout.Infinite, token);
            });
        var notifications = new ConcurrentQueue<string>();
        var announced = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var hub = CreateHubContext(notificationFailure: null, notifications, onNotification: () => announced.TrySetResult());
        var service = CreateService(queue, processor, hub);

        await service.StartAsync(CancellationToken.None);
        try
        {
            await runningStarted.Task.WaitAsync(TimeSpan.FromSeconds(5));
            queue.TryCancelById(runningJobId, out _);
            await nextProcessed.Task.WaitAsync(TimeSpan.FromSeconds(5));
            // Announced by the announcer, beside the worker: wait for it, never assume it is done
            await announced.Task.WaitAsync(TimeSpan.FromSeconds(5));

            Assert.True(queue.TryGetJob(runningJobId, out var canceledJob));
            Assert.Equal(UnmatchedScanStatus.Canceled, canceledJob!.Status);
            Assert.Null(canceledJob.Error);
            var notification = Assert.Single(notifications);
            // Named by its UUID, never by the server's id
            Assert.Contains(canceledJob.Snapshot().JobExternalId.ToString(), notification, StringComparison.Ordinal);
            Assert.DoesNotContain(runningJobId.ToString(), notification, StringComparison.Ordinal);
            Assert.Contains("\"canceled\":true", notification, StringComparison.Ordinal);
        }
        finally
        {
            await service.StopAsync(CancellationToken.None);
        }
    }

    // A tab following a running scan learns of its cancel at once, not when the scan reaches its
    // next checkpoint (an enumeration can't be interrupted); and only once, whatever the processor does after
    [Fact]
    public async Task ExecuteAsync_JobCanceledWhileRunning_IsAnnouncedBeforeTheProcessorStopsAndOnlyOnce()
    {
        var queue = new UnmatchedScanQueueService(
            NullLogger<UnmatchedScanQueueService>.Instance,
            new Mock<IFileSystemSemanticsResolver>().Object);
        var runningJobId = await queue.EnqueueAsync("/library/running");
        var nextJobId = await queue.EnqueueAsync("/library/next");
        var runningStarted = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var releaseRunning = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var nextProcessed = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var processor = new Mock<IUnmatchedScanProcessor>(MockBehavior.Strict);
        processor.Setup(candidate => candidate.ProcessJobAsync(
                It.IsAny<UnmatchedScanJob>(),
                It.IsAny<CancellationToken>()))
            .Returns<UnmatchedScanJob, CancellationToken>(async (job, token) =>
            {
                if (job.Id == nextJobId)
                {
                    nextProcessed.TrySetResult();
                    return;
                }

                queue.UpdateJob(job.Id, UnmatchedScanStatus.Processing);
                runningStarted.TrySetResult();
                // Busy in a step that can't be interrupted: it stops only when the test lets it
                await releaseRunning.Task;
                token.ThrowIfCancellationRequested();
            });
        var notifications = new ConcurrentQueue<string>();
        var announced = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var hub = CreateHubContext(notificationFailure: null, notifications, onNotification: () => announced.TrySetResult());
        var service = CreateService(queue, processor, hub);

        await service.StartAsync(CancellationToken.None);
        try
        {
            await runningStarted.Task.WaitAsync(TimeSpan.FromSeconds(5));
            Assert.True(queue.TryCancelById(runningJobId, out var canceledJob));

            // Announced while the processor is still held
            await announced.Task.WaitAsync(TimeSpan.FromSeconds(5));
            var notification = System.Text.Json.JsonDocument.Parse(Assert.Single(notifications)).RootElement;
            Assert.Equal(canceledJob!.Snapshot().JobExternalId.ToString(), notification.GetProperty("jobExternalId").GetString());
            Assert.True(notification.GetProperty("canceled").GetBoolean());

            // The processor then stops on its cancellation: the worker, which reaches the next job
            // only after handling that stop, sends nothing more
            releaseRunning.TrySetResult();
            await nextProcessed.Task.WaitAsync(TimeSpan.FromSeconds(5));
            Assert.Single(notifications);
        }
        finally
        {
            // Never left blocked, or stopping the service would wait for it forever
            releaseRunning.TrySetResult();
            await service.StopAsync(CancellationToken.None);
        }
    }

    // The page gives up on a start and fails its job (the server's answer to it never came): a tab
    // following a queued scan learns that it Failed at once, and only once
    [Fact]
    public async Task ExecuteAsync_JobFailedByThePageWhileQueued_IsAnnouncedAtOnceAsFailedAndOnlyOnce()
    {
        var queue = new UnmatchedScanQueueService(
            NullLogger<UnmatchedScanQueueService>.Instance,
            new Mock<IFileSystemSemanticsResolver>().Object);
        var runningJobId = await queue.EnqueueAsync("/library/running");
        var queuedExternalId = Guid.NewGuid();
        var queuedJobId = await queue.EnqueueJobIdAsync("/library/queued", queuedExternalId);
        var afterJobId = await queue.EnqueueAsync("/library/after");
        var runningStarted = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var releaseRunning = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var afterProcessed = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var processor = new Mock<IUnmatchedScanProcessor>(MockBehavior.Strict);
        processor.Setup(candidate => candidate.ProcessJobAsync(
                It.Is<UnmatchedScanJob>(job => job.Id == runningJobId),
                It.IsAny<CancellationToken>()))
            .Returns(async () =>
            {
                runningStarted.TrySetResult();
                await releaseRunning.Task;
            });
        processor.Setup(candidate => candidate.ProcessJobAsync(
                It.Is<UnmatchedScanJob>(job => job.Id == afterJobId),
                It.IsAny<CancellationToken>()))
            .Returns(() =>
            {
                afterProcessed.TrySetResult();
                return Task.CompletedTask;
            });
        var notifications = new ConcurrentQueue<string>();
        var announced = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var hub = CreateHubContext(notificationFailure: null, notifications, onNotification: () => announced.TrySetResult());
        var service = CreateService(queue, processor, hub);

        await service.StartAsync(CancellationToken.None);
        try
        {
            await runningStarted.Task.WaitAsync(TimeSpan.FromSeconds(5));
            Assert.Equal(UnmatchedScanStatus.Failed, queue.Fail(queuedExternalId, UnmatchedScanFailureReason.StartUnanswered));

            // Announced while the other scan still runs, as a failure the page can name
            await announced.Task.WaitAsync(TimeSpan.FromSeconds(5));
            var notification = System.Text.Json.JsonDocument.Parse(Assert.Single(notifications)).RootElement;
            Assert.Equal(queuedExternalId.ToString(), notification.GetProperty("jobExternalId").GetString());
            Assert.Equal(UnmatchedScanFailureReason.StartUnanswered, notification.GetProperty("errorReason").GetString());
            Assert.Equal(UnmatchedScanPublicError.StartUnansweredMessage, notification.GetProperty("error").GetString());
            Assert.False(notification.TryGetProperty("canceled", out _));

            // Reached by the worker afterwards: skipped without a second event
            releaseRunning.TrySetResult();
            await afterProcessed.Task.WaitAsync(TimeSpan.FromSeconds(5));
            Assert.Single(notifications);
            processor.Verify(candidate => candidate.ProcessJobAsync(
                It.Is<UnmatchedScanJob>(job => job.Id == queuedJobId),
                It.IsAny<CancellationToken>()), Times.Never);
        }
        finally
        {
            releaseRunning.TrySetResult();
            await service.StopAsync(CancellationToken.None);
        }
    }

    // The scan that was failed by the page may still end with an error of its own once released (an
    // enumeration can't be interrupted): the worker sends no second failure for it
    [Fact]
    public async Task ExecuteAsync_JobFailedByThePageWhileRunning_IsAnnouncedOnce_WhateverTheProcessorThrowsAfterwards()
    {
        var queue = new UnmatchedScanQueueService(
            NullLogger<UnmatchedScanQueueService>.Instance,
            new Mock<IFileSystemSemanticsResolver>().Object);
        var runningExternalId = Guid.NewGuid();
        var runningJobId = await queue.EnqueueJobIdAsync("/library/running", runningExternalId);
        var nextJobId = await queue.EnqueueAsync("/library/next");
        var runningStarted = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var releaseRunning = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var nextProcessed = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var processor = new Mock<IUnmatchedScanProcessor>(MockBehavior.Strict);
        processor.Setup(candidate => candidate.ProcessJobAsync(
                It.IsAny<UnmatchedScanJob>(),
                It.IsAny<CancellationToken>()))
            .Returns<UnmatchedScanJob, CancellationToken>(async (job, _) =>
            {
                if (job.Id == nextJobId)
                {
                    nextProcessed.TrySetResult();
                    return;
                }

                queue.UpdateJob(job.Id, UnmatchedScanStatus.Processing);
                runningStarted.TrySetResult();
                await releaseRunning.Task;
                // Not a cancellation: the folder failed under the scan, after the page failed the job
                throw new IOException("/library/running: input/output error");
            });
        var notifications = new ConcurrentQueue<string>();
        var announced = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var hub = CreateHubContext(notificationFailure: null, notifications, onNotification: () => announced.TrySetResult());
        var service = CreateService(queue, processor, hub);

        await service.StartAsync(CancellationToken.None);
        try
        {
            await runningStarted.Task.WaitAsync(TimeSpan.FromSeconds(5));
            queue.Fail(runningExternalId, UnmatchedScanFailureReason.StartUnanswered);
            await announced.Task.WaitAsync(TimeSpan.FromSeconds(5));

            releaseRunning.TrySetResult();
            await nextProcessed.Task.WaitAsync(TimeSpan.FromSeconds(5));

            var notification = System.Text.Json.JsonDocument.Parse(Assert.Single(notifications)).RootElement;
            Assert.Equal(UnmatchedScanFailureReason.StartUnanswered, notification.GetProperty("errorReason").GetString());
            Assert.True(queue.TryGetJob(runningJobId, out var job));
            Assert.Equal(UnmatchedScanFailureReason.StartUnanswered, job!.Snapshot().ErrorReason);
        }
        finally
        {
            releaseRunning.TrySetResult();
            await service.StopAsync(CancellationToken.None);
        }
    }

    // The worker leaves its loop for a reason other than the host stopping (here the queue
    // completes): it ends, instead of waiting for a host stop that only the announcer is waiting for
    [Fact]
    public async Task ExecuteAsync_TheQueueCompletes_TheWorkerEndsWithoutAHostStop()
    {
        var channel = Channel.CreateUnbounded<UnmatchedScanJob>();
        channel.Writer.Complete();
        var queue = CreateQueue(channel, new UnmatchedScanJob { RootFolderPath = "/library/unused" });
        var service = CreateService(
            queue,
            new Mock<IUnmatchedScanProcessor>(MockBehavior.Strict),
            CreateHubContext(notificationFailure: null));

        await service.StartAsync(CancellationToken.None);
        try
        {
            await service.ExecuteTask!.WaitAsync(TimeSpan.FromSeconds(5));
        }
        finally
        {
            await service.StopAsync(CancellationToken.None);
        }
    }

    // The real queue, except that the Failed write of a job is refused: what a failing status
    // store does to the worker
    private sealed class FailedWriteRefusingQueue(UnmatchedScanQueueService inner) : IUnmatchedScanQueueService
    {
        public ChannelReader<UnmatchedScanJob> Reader => inner.Reader;

        public ChannelReader<UnmatchedScanJob> Stopped => inner.Stopped;

        public ChannelReader<UnmatchedScanJobChange> Changes => inner.Changes;

        public Task PurgeWhenDueAsync(CancellationToken cancellationToken) => inner.PurgeWhenDueAsync(cancellationToken);

        public Task<UnmatchedScanStartResult> EnqueueAsync(string rootFolderPath, Guid jobExternalId) =>
            inner.EnqueueAsync(rootFolderPath, jobExternalId);

        public bool TryFindRecord(Guid jobExternalId, out UnmatchedScanJobRecord? record) =>
            inner.TryFindRecord(jobExternalId, out record);

        public UnmatchedScanBlocker? FindBlocker(UnmatchedScanJob job, string status) => inner.FindBlocker(job, status);

        public string Fail(Guid jobExternalId, string reason) => inner.Fail(jobExternalId, reason);

        public bool TryFindJob(Guid jobExternalId, out UnmatchedScanJob? unmatchedScanJob) =>
            inner.TryFindJob(jobExternalId, out unmatchedScanJob);

        public bool TryGetLastJobForPath(string rootFolderPath, out UnmatchedScanJob? job) =>
            inner.TryGetLastJobForPath(rootFolderPath, out job);

        public IReadOnlyList<UnmatchedScanJobListing> ListJobs() => inner.ListJobs();

        public string Cancel(Guid jobExternalId) => inner.Cancel(jobExternalId);

        public void ForceFailed(Guid unmatchedScanJobId, string error, string errorReason) =>
            inner.ForceFailed(unmatchedScanJobId, error, errorReason);

        public void UpdateJob(
            Guid id,
            string status,
            List<UnmatchedFileResult>? results = null,
            string? error = null,
            List<string>? warnings = null,
            string? errorReason = null)
        {
            if (status == UnmatchedScanStatus.Failed)
                throw new InvalidOperationException("status store unavailable");
            inner.UpdateJob(id, status, results, error, warnings, errorReason);
        }
    }

    private static UnmatchedScanBackgroundService CreateService(
        IUnmatchedScanQueueService queue,
        Mock<IUnmatchedScanProcessor> processor,
        Mock<IHubContext<SettingsHub>> hub) =>
        new(
            queue,
            processor.Object,
            TestLibraryFilesystemReadiness.Ready(),
            NullLogger<UnmatchedScanBackgroundService>.Instance,
            hub.Object,
            new Mock<IAppMetricsService>().Object);

    private static UnmatchedScanBackgroundService CreateService(
        Mock<IUnmatchedScanQueueService> queue,
        Mock<IUnmatchedScanProcessor> processor,
        Mock<IHubContext<SettingsHub>> hub) =>
        new(
            queue.Object,
            processor.Object,
            TestLibraryFilesystemReadiness.Ready(),
            NullLogger<UnmatchedScanBackgroundService>.Instance,
            hub.Object,
            new Mock<IAppMetricsService>().Object);

    private static Mock<IUnmatchedScanProcessor> CreateFirstFailureProcessor(
        UnmatchedScanJob first,
        UnmatchedScanJob second,
        out TaskCompletionSource secondProcessed)
    {
        var processor = new Mock<IUnmatchedScanProcessor>(MockBehavior.Strict);
        secondProcessed = new TaskCompletionSource(
            TaskCreationOptions.RunContinuationsAsynchronously);
        var completion = secondProcessed;
        processor.Setup(candidate => candidate.ProcessJobAsync(
                It.IsAny<UnmatchedScanJob>(),
                It.IsAny<CancellationToken>()))
            .Returns<UnmatchedScanJob, CancellationToken>((job, _) =>
            {
                if (job.Id == first.Id)
                {
                    return Task.FromException(
                        new InvalidOperationException("first scan failed"));
                }

                if (job.Id == second.Id)
                {
                    completion.TrySetResult();
                }
                return Task.CompletedTask;
            });
        return processor;
    }

    private static Mock<IUnmatchedScanQueueService> CreateQueue(
        Channel<UnmatchedScanJob> channel,
        UnmatchedScanJob failedJob,
        Exception? statusFailure = null)
    {
        var queue = new Mock<IUnmatchedScanQueueService>(MockBehavior.Strict);
        queue.SetupGet(candidate => candidate.Reader).Returns(channel.Reader);
        queue.SetupGet(candidate => candidate.Stopped)
            .Returns(Channel.CreateUnbounded<UnmatchedScanJob>().Reader);
        queue.SetupGet(candidate => candidate.Changes)
            .Returns(Channel.CreateUnbounded<UnmatchedScanJobChange>().Reader);
        queue.Setup(candidate => candidate.PurgeWhenDueAsync(It.IsAny<CancellationToken>()))
            .Returns<CancellationToken>(cancellationToken => Task.Delay(Timeout.Infinite, cancellationToken));
        var update = queue.Setup(candidate => candidate.UpdateJob(
            failedJob.Id,
            UnmatchedScanStatus.Failed,
            null,
            It.IsAny<string?>(),
            It.IsAny<List<string>?>(),
            It.IsAny<string?>()));
        if (statusFailure != null)
        {
            update.Throws(statusFailure);
            queue.Setup(candidate => candidate.ForceFailed(failedJob.Id, It.IsAny<string>(), It.IsAny<string>()))
                .Callback<Guid, string, string>((_, error, errorReason) =>
                {
                    failedJob.Status = UnmatchedScanStatus.Failed;
                    failedJob.Error = error;
                    failedJob.ErrorReason = errorReason;
                });
        }
        else
        {
            update.Callback<Guid, string, List<UnmatchedFileResult>?, string?, List<string>?, string?>(
                (_, status, results, error, warnings, errorReason) =>
                {
                    failedJob.Status = status;
                    failedJob.Error = error;
                    failedJob.ErrorReason = errorReason;
                    if (results != null)
                    {
                        failedJob.Results = results;
                    }
                    if (warnings != null)
                    {
                        failedJob.Warnings = warnings;
                    }
                });
        }

        return queue;
    }

    private static Mock<IHubContext<SettingsHub>> CreateHubContext(
        Exception? notificationFailure,
        ConcurrentQueue<string>? notifications = null,
        Action? onNotification = null)
    {
        var proxy = new Mock<IClientProxy>(MockBehavior.Strict);
        var send = proxy.Setup(candidate => candidate.SendCoreAsync(
            "UnmatchedScanComplete",
            It.IsAny<object?[]>(),
            It.IsAny<CancellationToken>()));
        if (notificationFailure == null)
        {
            send.Callback<string, object?[], CancellationToken>((_, arguments, _) =>
                {
                    notifications?.Enqueue(System.Text.Json.JsonSerializer.Serialize(arguments[0]));
                    onNotification?.Invoke();
                })
                .Returns(Task.CompletedTask);
        }
        else
        {
            send.ThrowsAsync(notificationFailure);
        }

        var clients = new Mock<IHubClients>(MockBehavior.Strict);
        clients.SetupGet(candidate => candidate.All).Returns(proxy.Object);
        var hub = new Mock<IHubContext<SettingsHub>>(MockBehavior.Strict);
        hub.SetupGet(candidate => candidate.Clients).Returns(clients.Object);
        return hub;
    }
}
