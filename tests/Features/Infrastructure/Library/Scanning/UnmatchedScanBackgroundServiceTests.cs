using System.Threading.Channels;
using Listenarr.Tests.Common;
using Listenarr.Application.Realtime.JobEvents;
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
        var service = CreateService(queue, processor);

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
    public async Task ExecuteAsync_FailureWithAReason_RecordsTheReasonOnly()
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
        var service = CreateService(queue, processor);

        await service.StartAsync(CancellationToken.None);
        try
        {
            await secondProcessed.Task.WaitAsync(TimeSpan.FromSeconds(5));
            Assert.Equal("folder-unavailable", first.ErrorReason);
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
    public async Task ExecuteAsync_JobCanceledAroundItsFailure_IsNotFailedByTheWorker(string when)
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
        var service = CreateService(queue, processor);

        await service.StartAsync(CancellationToken.None);
        try
        {
            await secondProcessed.Task.WaitAsync(TimeSpan.FromSeconds(5));
            // The cancel was announced by the queue when it happened: the worker neither reports a failure nor
            // writes one over it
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
        var service = CreateService(queue, processor);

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
        var service = CreateService(queue, processor);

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
        var service = CreateService(queue, processor);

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
        var service = CreateService(queue, processor);

        await service.StartAsync(CancellationToken.None);
        try
        {
            await nextProcessed.Task.WaitAsync(TimeSpan.FromSeconds(5));
            processor.Verify(candidate => candidate.ProcessJobAsync(
                It.Is<UnmatchedScanJob>(job => job.Id == canceledJobId),
                It.IsAny<CancellationToken>()), Times.Never);
            Assert.True(queue.TryGetJob(canceledJobId, out var canceledJob));
            Assert.Equal(UnmatchedScanStatus.Canceled, canceledJob!.Status);
        }
        finally
        {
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
        var service = CreateService(queue, processor);

        await service.StartAsync(CancellationToken.None);
        try
        {
            await runningStarted.Task.WaitAsync(TimeSpan.FromSeconds(5));
            queue.TryCancelById(runningJobId, out _);
            await nextProcessed.Task.WaitAsync(TimeSpan.FromSeconds(5));

            Assert.True(queue.TryGetJob(runningJobId, out var canceledJob));
            Assert.Equal(UnmatchedScanStatus.Canceled, canceledJob!.Status);
            Assert.Null(canceledJob.Error);
        }
        finally
        {
            await service.StopAsync(CancellationToken.None);
        }
    }

    // The worker leaves its loop for a reason other than the host stopping (here the queue
    // completes): it ends, instead of waiting for a host stop
    [Fact]
    public async Task ExecuteAsync_TheQueueCompletes_TheWorkerEndsWithoutAHostStop()
    {
        var channel = Channel.CreateUnbounded<UnmatchedScanJob>();
        channel.Writer.Complete();
        var queue = CreateQueue(channel, new UnmatchedScanJob { RootFolderPath = "/library/unused" });
        var service = CreateService(queue, new Mock<IUnmatchedScanProcessor>(MockBehavior.Strict));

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

        public Task PurgeWhenDueAsync(CancellationToken cancellationToken) => inner.PurgeWhenDueAsync(cancellationToken);

        public Task<UnmatchedScanStartResult> EnqueueAsync(string rootFolderPath, Guid jobExternalId, JobEventOrigin? origin = null, bool resend = false) =>
            inner.EnqueueAsync(rootFolderPath, jobExternalId, origin);

        public bool TryFindRecord(Guid jobExternalId, out UnmatchedScanJobRecord? record) =>
            inner.TryFindRecord(jobExternalId, out record);

        public void ReleaseWorker(Guid unmatchedScanJobId) => inner.ReleaseWorker(unmatchedScanJobId);

        public UnmatchedScanFound Find(Guid jobExternalId) => inner.Find(jobExternalId);

        public UnmatchedScanBlocker? FindBlocker(UnmatchedScanJob job, string status) => inner.FindBlocker(job, status);

        public string Fail(Guid jobExternalId, string reason, JobEventOrigin? origin = null) => inner.Fail(jobExternalId, reason, origin);

        public bool TryFindJob(Guid jobExternalId, out UnmatchedScanJob? unmatchedScanJob) =>
            inner.TryFindJob(jobExternalId, out unmatchedScanJob);

        public bool TryGetLastJobForPath(string rootFolderPath, out UnmatchedScanJob? job) =>
            inner.TryGetLastJobForPath(rootFolderPath, out job);

        public IReadOnlyList<UnmatchedScanJobListing> ListJobs() => inner.ListJobs();

        public string Cancel(Guid jobExternalId, JobEventOrigin? origin = null) => inner.Cancel(jobExternalId, origin);

        public UnmatchedScanAcknowledgement Acknowledge(Guid jobExternalId, JobEventOrigin origin) =>
            inner.Acknowledge(jobExternalId, origin);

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
        Mock<IUnmatchedScanProcessor> processor) =>
        new(
            queue,
            processor.Object,
            TestLibraryFilesystemReadiness.Ready(),
            NullLogger<UnmatchedScanBackgroundService>.Instance,
            new Mock<IAppMetricsService>().Object);

    // The scan after a canceled one waits for the worker to leave it (see IUnmatchedScanQueueService.ReleaseWorker):
    // so every job the worker took is released, whether it failed or not
    [Fact]
    public async Task ExecuteAsync_ReleasesTheWorkerAfterEveryJobItTook_FailedOrNot()
    {
        var first = new UnmatchedScanJob { RootFolderPath = "/library/first", JobExternalId = Guid.NewGuid() };
        var second = new UnmatchedScanJob { RootFolderPath = "/library/second" };
        var channel = Channel.CreateUnbounded<UnmatchedScanJob>();
        await channel.Writer.WriteAsync(first);
        await channel.Writer.WriteAsync(second);
        var queue = CreateQueue(channel, first);
        var processor = CreateFirstFailureProcessor(first, second, out var secondProcessed);
        var service = CreateService(queue, processor);

        await service.StartAsync(CancellationToken.None);
        try
        {
            await secondProcessed.Task.WaitAsync(TimeSpan.FromSeconds(5));
        }
        finally
        {
            await service.StopAsync(CancellationToken.None);
        }

        queue.Verify(candidate => candidate.ReleaseWorker(first.Id), Times.Once);
        queue.Verify(candidate => candidate.ReleaseWorker(second.Id), Times.Once);
    }

    private static UnmatchedScanBackgroundService CreateService(
        Mock<IUnmatchedScanQueueService> queue,
        Mock<IUnmatchedScanProcessor> processor) =>
        CreateService(queue.Object, processor);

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
        queue.Setup(candidate => candidate.ReleaseWorker(It.IsAny<Guid>()));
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
}
