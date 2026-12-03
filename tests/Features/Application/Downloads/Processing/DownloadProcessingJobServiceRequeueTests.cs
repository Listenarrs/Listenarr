using Listenarr.Tests.Builders;
using Listenarr.Tests.Common;
using Microsoft.Extensions.Logging.Abstractions;

namespace Listenarr.Tests.Features.Application.Downloads.Processing
{
    [Trait("Name", "DownloadProcessingJobServiceRequeueTests")]
    [Trait("Category", "DownloadProcessingJob")]
    public class DownloadProcessingJobServiceRequeueTests : BaseTests
    {
        // The requeue is a conditional set-based update, which the in-memory provider cannot run.
        public override async Task InitializeAsync()
        {
            await base.InitializeAsync();
            await InitWithSqliteDatabaseAsync();
        }

        [Fact]
        public async Task Requeue_RevivesTheFailedJobWithAFreshRetryBoundAndKeepsItsCheckpoints()
        {
            var download = await AddDownloadAsync();
            var job = new DownloadProcessingJobBuilder().WithDownload(download).WithFailed(DateTime.UtcNow).Build();
            job.RetryCount = job.MaxRetries;
            job.ErrorMessage = "Max retries (3) exceeded";
            job.NextRetryAt = DateTime.UtcNow.AddMinutes(8);
            job.SetCheckpoint("FilesImported", 1);
            await _downloadProcessingJobRepository.AddAsync(job);

            var id = await _provider.GetRequiredService<IDownloadProcessingJobService>().RequeueAsync(download);

            Assert.Equal(job.Id, id);
            var saved = (await _downloadProcessingJobRepository.GetByIdAsync(job.Id))!;
            Assert.Equal(ProcessingJobStatus.Pending, saved.Status);
            Assert.Equal(0, saved.RetryCount);
            Assert.Null(saved.NextRetryAt);
            Assert.Null(saved.ErrorMessage);
            Assert.Null(saved.CompletedAt);
            Assert.True(saved.HasCheckpoint("FilesImported"));
        }

        [Fact]
        [Trait("Method", "RequeueAsync")]
        [Trait("Scenario", "A job that gave up is put back on the queue and keeps its log")]
        public async Task RequeueAsync_FailedJob_IsQueuedAgainAndKeepsItsLog()
        {
            var download = await _downloadRepository.AddAsync(new DownloadBuilder()
                .WithId("d-requeue-failed")
                .WithStatus(DownloadStatus.ImportPending)
                .Build());

            var failed = new DownloadProcessingJobBuilder()
                .WithId("job-requeue-failed")
                .WithDownload(download)
                .WithFailed(at: DateTime.UtcNow)
                .Build();
            failed.RetryCount = 3;
            failed.ErrorMessage = "Unable to move the file";
            failed.AddLogEntry("Job failed: Unable to move the file");
            await _downloadProcessingJobRepository.AddAsync(failed);

            var service = _provider.GetRequiredService<IDownloadProcessingJobService>();
            var jobId = await service.RequeueAsync(download);

            Assert.Equal("job-requeue-failed", jobId);

            var requeued = await _downloadProcessingJobRepository.GetByIdAsync(jobId);
            Assert.NotNull(requeued);
            Assert.Equal(ProcessingJobStatus.Pending, requeued!.Status);
            Assert.Equal(0, requeued.RetryCount);
            Assert.Null(requeued.NextRetryAt);
            Assert.Null(requeued.CompletedAt);
            Assert.Null(requeued.ErrorMessage);

            // Why the earlier attempt failed is the only reason to keep the row rather than
            // creating a fresh job, so losing it would defeat the point.
            Assert.Contains(requeued.ProcessingLog, entry => entry.Contains("Unable to move the file", StringComparison.Ordinal));

            // Pending is an active status, so the queue must consider it queued again.
            var active = await _downloadProcessingJobRepository.GetActiveByDownloadIdAsync(download.Id);
            Assert.NotNull(active);
            Assert.Equal(jobId, active!.Id);
        }

        [Fact]
        public async Task Requeue_WithAnActiveJob_ReturnsItWithoutCreatingAnother()
        {
            var download = await AddDownloadAsync();
            var active = await _downloadProcessingJobRepository.AddAsync(
                new DownloadProcessingJobBuilder().WithDownload(download).Build());

            var id = await _provider.GetRequiredService<IDownloadProcessingJobService>().RequeueAsync(download);

            Assert.Equal(active.Id, id);
            Assert.Single(await _downloadProcessingJobRepository.GetByDownloadIdAsync(download.Id));
        }

        [Fact]
        public async Task Requeue_WithoutAnyJob_CreatesAPendingOne()
        {
            var download = await AddDownloadAsync();

            var id = await _provider.GetRequiredService<IDownloadProcessingJobService>().RequeueAsync(download);

            var saved = (await _downloadProcessingJobRepository.GetByIdAsync(id))!;
            Assert.Equal(ProcessingJobStatus.Pending, saved.Status);
            Assert.Equal(download.Id, saved.DownloadId);
        }

        [Fact]
        [Trait("Scenario", "StaleRequeueDoesNotOverwriteAJobTheWorkerAlreadyAdvanced")]
        public async Task Requeue_WhenALaterRequestHoldsAStaleFailedSnapshot_KeepsTheProgressTheWorkerSaved()
        {
            var (download, failed) = await AddFailedJobAsync();
            var lateRequestLoadedSnapshot = new TaskCompletionSource();
            var releaseLateRequest = new TaskCompletionSource();
            var lateRequest = Task.Run(() => CreateService(async () =>
            {
                lateRequestLoadedSnapshot.SetResult();
                await releaseLateRequest.Task;
            }).RequeueAsync(download));
            await lateRequestLoadedSnapshot.Task;

            // The first request requeues, then the worker imports the file, saves its checkpoint
            // and schedules a retry after a scan queue failure.
            Assert.Equal(failed.Id, await CreateService().RequeueAsync(download));
            var progressed = (await _downloadProcessingJobRepository.GetByIdAsync(failed.Id))!;
            progressed.SetCheckpoint("SourceMoved", 2);
            progressed.ScheduleRetry("scan queue unavailable");
            await _downloadProcessingJobRepository.UpdateAsync(progressed);

            releaseLateRequest.SetResult();
            var lateRequestJobId = await lateRequest;

            Assert.Equal(failed.Id, lateRequestJobId);
            var saved = (await _downloadProcessingJobRepository.GetByIdAsync(failed.Id))!;
            Assert.Equal(ProcessingJobStatus.Pending, saved.Status);
            Assert.Equal(1, saved.RetryCount);
            Assert.NotNull(saved.NextRetryAt);
            Assert.Equal("scan queue unavailable", saved.ErrorMessage);
            Assert.True(saved.HasCheckpoint("SourceMoved"));
            Assert.True(saved.HasCheckpoint("FilesImported"));
            Assert.Single(await _downloadProcessingJobRepository.GetByDownloadIdAsync(download.Id));
        }

        [Fact]
        [Trait("Scenario", "RequeueOfAJobThatCompletedMeanwhileLeavesItCompleted")]
        public async Task Requeue_WhenTheJobCompletedAfterTheLookup_ReturnsItAndDoesNotReviveIt()
        {
            var (download, failed) = await AddFailedJobAsync();
            var service = CreateService(async () =>
            {
                var finished = (await _downloadProcessingJobRepository.GetByIdAsync(failed.Id))!;
                finished.Requeue();
                finished.MarkAsCompleted();
                await _downloadProcessingJobRepository.UpdateAsync(finished);
            });

            var id = await service.RequeueAsync(download);

            Assert.Equal(failed.Id, id);
            Assert.Equal(ProcessingJobStatus.Completed, (await _downloadProcessingJobRepository.GetByIdAsync(failed.Id))!.Status);
            Assert.Single(await _downloadProcessingJobRepository.GetByDownloadIdAsync(download.Id));
        }

        [Fact]
        [Trait("Scenario", "StaleRequeueDoesNotOverwriteAJobThatFailedAgainAfterTheRequeue")]
        public async Task Requeue_WhenTheJobWasRequeuedAndFailedAgainAfterTheLookup_LeavesTheJobFailedWithTheWorkersStateUntouched()
        {
            var (download, failed) = await AddFailedJobAsync();
            var lateRequestLoadedSnapshot = new TaskCompletionSource();
            var releaseLateRequest = new TaskCompletionSource();
            var lateRequest = Task.Run(() => CreateService(async () =>
            {
                lateRequestLoadedSnapshot.SetResult();
                await releaseLateRequest.Task;
            }).RequeueAsync(download));
            await lateRequestLoadedSnapshot.Task;

            // The first request requeues, then the worker saves a checkpoint and fails the job again.
            await CreateService().RequeueAsync(download);
            var reFailed = (await _downloadProcessingJobRepository.GetByIdAsync(failed.Id))!;
            reFailed.SetCheckpoint("SourceMoved", 2);
            reFailed.MarkAsFailed("scan queue unavailable");
            // Make the second failure's timestamp differ from the snapshot's without relying on the clock.
            reFailed.CompletedAt = failed.CompletedAt!.Value.AddSeconds(5);
            await _downloadProcessingJobRepository.UpdateAsync(reFailed);

            releaseLateRequest.SetResult();
            Assert.Equal(failed.Id, await lateRequest);

            // The job advanced after this request loaded it, so the request keeps what the worker saved.
            var saved = (await _downloadProcessingJobRepository.GetByIdAsync(failed.Id))!;
            Assert.Equal(ProcessingJobStatus.Failed, saved.Status);
            Assert.Equal("scan queue unavailable", saved.ErrorMessage);
            Assert.Contains(saved.ProcessingLog, entry => entry.EndsWith("Job failed: scan queue unavailable", StringComparison.Ordinal));
            Assert.EndsWith("Job failed: scan queue unavailable", saved.ProcessingLog[^1], StringComparison.Ordinal);
            Assert.True(saved.HasCheckpoint("SourceMoved"));
            Assert.Single(await _downloadProcessingJobRepository.GetByDownloadIdAsync(download.Id));
        }

        [Fact]
        [Trait("Scenario", "RequeueRetriesOnceWhenAnotherActiveJobBlockedTheFirstAttempt")]
        public async Task Requeue_WhenAnotherActiveJobBlockedTheFirstAttemptAndFinished_RequeuesTheFailedJobOnTheRetry()
        {
            var (download, failed) = await AddFailedJobAsync();
            DownloadProcessingJob? blocker = null;
            var service = CreateService(
                beforeRequeueAttempt: async attempt =>
                {
                    if (attempt != 1) return;
                    blocker = await _downloadProcessingJobRepository.AddAsync(
                        new DownloadProcessingJobBuilder().WithDownload(download).Build());
                },
                afterRequeueAttempt: async attempt =>
                {
                    if (attempt != 1) return;
                    var finished = (await _downloadProcessingJobRepository.GetByIdAsync(blocker!.Id))!;
                    finished.MarkAsCompleted();
                    await _downloadProcessingJobRepository.UpdateAsync(finished);
                });

            var id = await service.RequeueAsync(download);

            Assert.Equal(failed.Id, id);
            var saved = (await _downloadProcessingJobRepository.GetByIdAsync(failed.Id))!;
            Assert.Equal(ProcessingJobStatus.Pending, saved.Status);
            Assert.True(saved.HasCheckpoint("FilesImported"));
            // The failed job and the finished blocker, and no third job.
            Assert.Equal(2, (await _downloadProcessingJobRepository.GetByDownloadIdAsync(download.Id)).Count());
        }

        [Theory]
        [InlineData(false)]
        [InlineData(true)]
        [Trait("Scenario", "LostRetryFallsBackToTheCurrentJobInsteadOfCreatingAnother")]
        public async Task Requeue_WhenTheRetryIsLostBecauseTheJobMovedOn_ReturnsThatJobWithoutCreatingAnother(bool completes)
        {
            var (download, failed) = await AddFailedJobAsync();
            DownloadProcessingJob? blocker = null;
            var service = CreateService(
                beforeRequeueAttempt: async attempt =>
                {
                    if (attempt == 1)
                    {
                        blocker = await _downloadProcessingJobRepository.AddAsync(
                            new DownloadProcessingJobBuilder().WithDownload(download).Build());
                        return;
                    }

                    // Between the retry's read and its write the worker finishes the job again.
                    var moved = (await _downloadProcessingJobRepository.GetByIdAsync(failed.Id))!;
                    moved.Requeue();
                    if (completes)
                    {
                        moved.MarkAsCompleted();
                    }
                    else
                    {
                        moved.SetCheckpoint("SourceMoved", 2);
                        moved.MarkAsFailed("scan queue unavailable");
                        moved.CompletedAt = failed.CompletedAt!.Value.AddSeconds(5);
                    }

                    await _downloadProcessingJobRepository.UpdateAsync(moved);
                },
                afterRequeueAttempt: async attempt =>
                {
                    if (attempt != 1) return;
                    var finished = (await _downloadProcessingJobRepository.GetByIdAsync(blocker!.Id))!;
                    finished.MarkAsCompleted();
                    await _downloadProcessingJobRepository.UpdateAsync(finished);
                });

            var id = await service.RequeueAsync(download);

            Assert.Equal(failed.Id, id);
            var saved = (await _downloadProcessingJobRepository.GetByIdAsync(failed.Id))!;
            Assert.Equal(completes ? ProcessingJobStatus.Completed : ProcessingJobStatus.Failed, saved.Status);
            // The failed job and the finished blocker, and no third job created without the checkpoints.
            Assert.Equal(2, (await _downloadProcessingJobRepository.GetByDownloadIdAsync(download.Id)).Count());
        }

        [Fact]
        [Trait("Scenario", "LateRequeueAfterASuccessfulImportDoesNotAddAJobWithoutCheckpoints")]
        public async Task Requeue_WhenTheImportCompletedBeforeALateRequest_ReturnsTheCompletedJobAndAddsNoSecondJob()
        {
            var (download, failed) = await AddFailedJobAsync();

            // A requeues, the worker imports and completes the job; the late request B then runs.
            await CreateService().RequeueAsync(download);
            var finished = (await _downloadProcessingJobRepository.GetByIdAsync(failed.Id))!;
            finished.SetCheckpoint("SourceMoved", 2);
            finished.MarkAsCompleted();
            await _downloadProcessingJobRepository.UpdateAsync(finished);

            var lateRequestJobId = await CreateService().RequeueAsync(download);

            Assert.Equal(failed.Id, lateRequestJobId);
            var jobs = (await _downloadProcessingJobRepository.GetByDownloadIdAsync(download.Id)).ToList();
            var only = Assert.Single(jobs);
            Assert.Equal(ProcessingJobStatus.Completed, only.Status);
            Assert.True(only.HasCheckpoint("FilesImported"));
            Assert.True(only.HasCheckpoint("SourceMoved"));
        }

        [Fact]
        [Trait("Scenario", "RequeueSuccessIsLogged")]
        public async Task Requeue_WhenTheRetryAfterALostFirstAttemptSucceeds_LogsTheRequeue()
        {
            var (download, failed) = await AddFailedJobAsync();
            DownloadProcessingJob? blocker = null;
            var logger = new Mock<ILogger<DownloadProcessingJobService>>();
            var service = CreateService(
                beforeRequeueAttempt: async attempt =>
                {
                    if (attempt != 1) return;
                    blocker = await _downloadProcessingJobRepository.AddAsync(
                        new DownloadProcessingJobBuilder().WithDownload(download).Build());
                },
                afterRequeueAttempt: async attempt =>
                {
                    if (attempt != 1) return;
                    var finished = (await _downloadProcessingJobRepository.GetByIdAsync(blocker!.Id))!;
                    finished.MarkAsCompleted();
                    await _downloadProcessingJobRepository.UpdateAsync(finished);
                },
                logger: logger.Object);

            Assert.Equal(failed.Id, await service.RequeueAsync(download));

            Assert.Contains(logger.Invocations, i =>
                i.Method.Name == "Log"
                && i.Arguments[0] is LogLevel.Information
                && i.Arguments[2]!.ToString()!.StartsWith("Requeued failed job " + failed.Id, StringComparison.Ordinal));
        }

        private async Task<(Download Download, DownloadProcessingJob Job)> AddFailedJobAsync()
        {
            var download = await AddDownloadAsync();
            var job = new DownloadProcessingJobBuilder().WithDownload(download).WithFailed(DateTime.UtcNow).Build();
            job.RetryCount = job.MaxRetries;
            job.ErrorMessage = "Max retries (3) exceeded";
            job.SetCheckpoint("FilesImported", 1);
            return (download, await _downloadProcessingJobRepository.AddAsync(job));
        }

        // afterLookup runs once the service has loaded its Failed snapshot and before it writes. The attempt hooks
        // run before and after each conditional requeue, numbered from 1.
        private DownloadProcessingJobService CreateService(
            Func<Task>? afterLookup = null,
            Func<int, Task>? beforeRequeueAttempt = null,
            Func<int, Task>? afterRequeueAttempt = null,
            ILogger<DownloadProcessingJobService>? logger = null)
        {
            var real = _downloadProcessingJobRepository;
            var gated = new Mock<IDownloadProcessingJobRepository>();
            gated.Setup(r => r.GetActiveByDownloadIdAsync(It.IsAny<string>()))
                .Returns((string id) => real.GetActiveByDownloadIdAsync(id));
            gated.Setup(r => r.GetByDownloadIdAsync(It.IsAny<string>()))
                .Returns(async (string id) =>
                {
                    var jobs = await real.GetByDownloadIdAsync(id);
                    if (afterLookup != null) await afterLookup();
                    return jobs;
                });
            gated.Setup(r => r.GetByIdAsync(It.IsAny<string>()))
                .Returns((string id) => real.GetByIdAsync(id));
            gated.Setup(r => r.GetRecentCompletedByDownloadIdAsync(It.IsAny<string>(), It.IsAny<DateTime>()))
                .Returns((string id, DateTime cutoff) => real.GetRecentCompletedByDownloadIdAsync(id, cutoff));
            gated.Setup(r => r.AddAsync(It.IsAny<DownloadProcessingJob>()))
                .Returns((DownloadProcessingJob job) => real.AddAsync(job));
            gated.Setup(r => r.UpdateAsync(It.IsAny<DownloadProcessingJob>()))
                .Returns((DownloadProcessingJob job) => real.UpdateAsync(job));
            var attempt = 0;
            gated.Setup(r => r.TryRequeueFailedAsync(It.IsAny<DownloadProcessingJob>(), It.IsAny<DateTime?>()))
                .Returns(async (DownloadProcessingJob job, DateTime? completedAt) =>
                {
                    var number = ++attempt;
                    if (beforeRequeueAttempt != null) await beforeRequeueAttempt(number);
                    var requeued = await real.TryRequeueFailedAsync(job, completedAt);
                    if (afterRequeueAttempt != null) await afterRequeueAttempt(number);
                    return requeued;
                });
            return new DownloadProcessingJobService(
                gated.Object,
                logger ?? NullLogger<DownloadProcessingJobService>.Instance,
                TimeProvider.System);
        }

        private async Task<Download> AddDownloadAsync() =>
            await _downloadRepository.AddAsync(new DownloadBuilder()
                .WithAudiobook(await CreateAudiobook())
                .WithDownloadClientConfiguration(await CreateDownloadClientConfiguration())
                .WithStatus(DownloadStatus.ImportPending)
                .Build());
    }
}
