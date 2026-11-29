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
        public async Task Requeue_WhenTheJobWasRequeuedAndFailedAgainAfterTheLookup_KeepsTheLogTheWorkerWroteAndRequeuesFromTheCurrentState()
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
            await _downloadProcessingJobRepository.UpdateAsync(reFailed);
            await Task.Delay(20);

            releaseLateRequest.SetResult();
            await lateRequest;

            var saved = (await _downloadProcessingJobRepository.GetByIdAsync(failed.Id))!;
            // The late request is a fresh retry of a job that is Failed again, so it requeues the
            // current state; what it must not do is write its stale snapshot over the worker's log.
            Assert.Equal(ProcessingJobStatus.Pending, saved.Status);
            Assert.Contains(saved.ProcessingLog, entry => entry.EndsWith("Job failed: scan queue unavailable", StringComparison.Ordinal));
            Assert.True(saved.HasCheckpoint("SourceMoved"));
            Assert.Single(await _downloadProcessingJobRepository.GetByDownloadIdAsync(download.Id));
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

        // afterLookup runs once the service has loaded its Failed snapshot and before it writes.
        private DownloadProcessingJobService CreateService(Func<Task>? afterLookup = null)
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
            gated.Setup(r => r.UpdateAsync(It.IsAny<DownloadProcessingJob>()))
                .Returns((DownloadProcessingJob job) => real.UpdateAsync(job));
            gated.Setup(r => r.TryRequeueFailedAsync(It.IsAny<DownloadProcessingJob>(), It.IsAny<DateTime?>()))
                .Returns((DownloadProcessingJob job, DateTime? completedAt) => real.TryRequeueFailedAsync(job, completedAt));
            return new DownloadProcessingJobService(
                gated.Object,
                NullLogger<DownloadProcessingJobService>.Instance,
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
