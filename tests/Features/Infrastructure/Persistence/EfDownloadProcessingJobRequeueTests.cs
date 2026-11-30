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
