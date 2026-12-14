using Listenarr.Tests.Builders;
using Listenarr.Tests.Common;
using Microsoft.EntityFrameworkCore;

namespace Listenarr.Tests.Features.Infrastructure.Persistence
{
    [Trait("Name", "EfDownloadProcessingJobRequeueTests")]
    [Trait("Category", "DownloadProcessingJob")]
    public class EfDownloadProcessingJobRequeueTests : BaseTests
    {
        public override async Task InitializeAsync()
        {
            await base.InitializeAsync();
            await InitWithSqliteDatabaseAsync();
        }

        [Fact]
        public async Task RetryOrder_WhenReady_JoinsBehindWaitingJobsWithoutStarving()
        {
            var now = DateTime.UtcNow;
            var queue = _provider.GetRequiredService<IDownloadProcessingJobService>();
            async Task Add(string id, int createdMinutes, int? readyMinutes = null, int priority = 5)
            {
                var job = new DownloadProcessingJobBuilder()
                    .WithId(id)
                    .WithPending(now.AddMinutes(createdMinutes))
                    .Build();
                job.Priority = priority;
                if (readyMinutes.HasValue)
                {
                    job.ScheduleRetry();
                    job.NextRetryAt = now.AddMinutes(readyMinutes.Value);
                }
                await _downloadProcessingJobRepository.AddAsync(job);
            }

            await Add("oldest", -120, -3);
            await Add("waiting", -10);
            await Add("earlier-retry", -90, -8);
            await Add("later-arrival", -1);
            await Add("same-time", -3);
            await Add("still-delayed", -150, 30, 10);
            await Add("priority", -1, priority: 9);

            foreach (var id in new[] { "priority", "waiting", "earlier-retry", "same-time", "oldest", "later-arrival" })
            {
                var next = await queue.GetNextJobAsync();
                Assert.NotNull(next);
                Assert.Equal(id, next.Id);
                await queue.UpdateJobAsync(next.MarkAsCompleted());
            }
            Assert.Null(await queue.GetNextJobAsync());
        }

        [Fact]
        public void RetryOrder_UsesBoundedExponentialBackoffAndPreservesCheckpoints()
        {
            var job = new DownloadProcessingJobBuilder().Build();
            job.SetCheckpoint("FilesImported");
            var created = job.CreatedAt;
            foreach (var minutes in new[] { 1, 2, 4 })
            {
                var earliest = DateTime.UtcNow.AddMinutes(minutes);
                job.MarkAsProcessing().ScheduleRetry();
                Assert.Equal(ProcessingJobStatus.Pending, job.Status);
                Assert.InRange(job.NextRetryAt!.Value, earliest, DateTime.UtcNow.AddMinutes(minutes));
                Assert.True(job.HasCheckpoint("FilesImported"));
                Assert.Equal(created, job.CreatedAt);
            }
            job.MarkAsProcessing().ScheduleRetry();
            Assert.Equal(ProcessingJobStatus.Failed, job.Status);
            Assert.Equal(3, job.RetryCount);
        }

        [Fact]
        public async Task TryRequeueFailed_WhenTheJobIsStillFailed_ResetsOnlyTheRequeueStateAndKeepsTheCheckpoints()
        {
            var job = await AddJobAsync(ProcessingJobStatus.Failed);

            var failedCompletedAt = job.CompletedAt;
            var requeued = await _downloadProcessingJobRepository.TryRequeueFailedAsync(job.Requeue("Requeued"), failedCompletedAt);

            Assert.True(requeued);
            // Read through a fresh context so the assertions see what the UPDATE stored, not a tracked entity.
            var factory = _provider.GetRequiredService<IDbContextFactory<ListenArrDbContext>>();
            await using var freshContext = await factory.CreateDbContextAsync();
            var saved = await freshContext.DownloadProcessingJobs.AsNoTracking().SingleAsync(j => j.Id == job.Id);
            Assert.Equal(ProcessingJobStatus.Pending, saved.Status);
            Assert.Equal(0, saved.RetryCount);
            Assert.Null(saved.NextRetryAt);
            Assert.Null(saved.ErrorMessage);
            Assert.Null(saved.CompletedAt);
            Assert.True(saved.HasCheckpoint("FilesImported"));
            Assert.Contains(saved.ProcessingLog, entry => entry.EndsWith("Requeued", StringComparison.Ordinal));
            Assert.Equal(job.Id, (await _downloadProcessingJobRepository.GetActiveByDownloadIdAsync(job.DownloadId))?.Id);
        }

        [Theory]
        [InlineData(ProcessingJobStatus.Pending)]
        [InlineData(ProcessingJobStatus.Processing)]
        [InlineData(ProcessingJobStatus.Retry)]
        [InlineData(ProcessingJobStatus.Completed)]
        public async Task TryRequeueFailed_WhenTheJobIsNotFailed_ChangesNothing(ProcessingJobStatus status)
        {
            var job = await AddJobAsync(status);
            job.RetryCount = 2;
            await _downloadProcessingJobRepository.UpdateAsync(job);
            var stale = (await _downloadProcessingJobRepository.GetByIdAsync(job.Id))!;
            stale.Status = ProcessingJobStatus.Failed;

            var staleCompletedAt = stale.CompletedAt;

            var requeued = await _downloadProcessingJobRepository.TryRequeueFailedAsync(stale.Requeue("Requeued"), staleCompletedAt);

            Assert.False(requeued);
            var saved = (await _downloadProcessingJobRepository.GetByIdAsync(job.Id))!;
            Assert.Equal(status, saved.Status);
            Assert.Equal(2, saved.RetryCount);
            Assert.DoesNotContain(saved.ProcessingLog, entry => entry.EndsWith("Requeued", StringComparison.Ordinal));
        }

        [Fact]
        public async Task TryRequeueFailed_WhenAnotherActiveJobHoldsTheDownload_ReturnsFalseAndLeavesTheJobFailed()
        {
            var failed = await AddJobAsync(ProcessingJobStatus.Failed);
            var active = await _downloadProcessingJobRepository.AddAsync(new DownloadProcessingJob
            {
                DownloadId = failed.DownloadId,
                JobType = ProcessingJobType.MoveOrCopyFile
            });

            var failedCompletedAt = failed.CompletedAt;

            var requeued = await _downloadProcessingJobRepository.TryRequeueFailedAsync(failed.Requeue("Requeued"), failedCompletedAt);

            Assert.False(requeued);
            Assert.Equal(ProcessingJobStatus.Failed, (await _downloadProcessingJobRepository.GetByIdAsync(failed.Id))!.Status);
            Assert.Equal(active.Id, (await _downloadProcessingJobRepository.GetActiveByDownloadIdAsync(failed.DownloadId))?.Id);
        }

        [Fact]
        public async Task TryRequeueFailed_WhenTheJobFailedAgainAfterTheSnapshot_ChangesNothing()
        {
            var job = await AddJobAsync(ProcessingJobStatus.Failed);
            var staleCompletedAt = job.CompletedAt;
            var stale = (await _downloadProcessingJobRepository.GetByIdAsync(job.Id))!;
            job.Requeue("Requeued");
            job.MarkAsFailed("scan queue unavailable");
            await _downloadProcessingJobRepository.UpdateAsync(job);

            var requeued = await _downloadProcessingJobRepository.TryRequeueFailedAsync(stale.Requeue("Requeued"), staleCompletedAt);

            Assert.False(requeued);
            var saved = (await _downloadProcessingJobRepository.GetByIdAsync(job.Id))!;
            Assert.Equal(ProcessingJobStatus.Failed, saved.Status);
            Assert.Equal("scan queue unavailable", saved.ErrorMessage);
        }

        private async Task<DownloadProcessingJob> AddJobAsync(ProcessingJobStatus status)
        {
            var job = new DownloadProcessingJobBuilder()
                .WithDownload(new Download { Id = Guid.NewGuid().ToString() })
                .WithStatus(status)
                .Build();
            job.RetryCount = job.MaxRetries;
            job.ErrorMessage = "Max retries (3) exceeded";
            job.SetCheckpoint("FilesImported", 1);
            if (status == ProcessingJobStatus.Failed) job.CompletedAt = DateTime.UtcNow;
            return await _downloadProcessingJobRepository.AddAsync(job);
        }
    }
}
