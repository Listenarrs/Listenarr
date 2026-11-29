using Listenarr.Tests.Builders;
using Listenarr.Tests.Common;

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

            var requeued = await _downloadProcessingJobRepository.TryRequeueFailedAsync(job.Requeue("Requeued"));

            Assert.True(requeued);
            var saved = (await _downloadProcessingJobRepository.GetByIdAsync(job.Id))!;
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

            var requeued = await _downloadProcessingJobRepository.TryRequeueFailedAsync(stale.Requeue("Requeued"));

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

            var requeued = await _downloadProcessingJobRepository.TryRequeueFailedAsync(failed.Requeue("Requeued"));

            Assert.False(requeued);
            Assert.Equal(ProcessingJobStatus.Failed, (await _downloadProcessingJobRepository.GetByIdAsync(failed.Id))!.Status);
            Assert.Equal(active.Id, (await _downloadProcessingJobRepository.GetActiveByDownloadIdAsync(failed.DownloadId))?.Id);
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
            return await _downloadProcessingJobRepository.AddAsync(job);
        }
    }
}
