using Listenarr.Tests.Builders;
using Listenarr.Tests.Common;
using Microsoft.EntityFrameworkCore;

namespace Listenarr.Tests.Features.Infrastructure.Persistence
{
    // Repository calls inside IRepositoryTransaction.RunAsync share one context and one transaction.
    // These pin what that sharing must not change: a rollback takes every joined write with it, a
    // nested run commits only with the outer one, and an entity a call read is not written later by
    // another call's save on the same context.
    [Trait("Name", "EfRepositoryTransactionTests")]
    [Trait("Category", "Persistence")]
    public class EfRepositoryTransactionTests : BaseTests
    {
        public override async Task InitializeAsync()
        {
            await base.InitializeAsync();
            await InitWithSqliteDatabaseAsync();
        }

        [Fact]
        [Trait("Method", "RunAsync")]
        [Trait("Scenario", "A throw inside the work rolls back the download and the job writes")]
        public async Task RunAsync_WhenTheWorkThrows_RollsBackEveryJoinedWrite()
        {
            await AddBlockedDownloadAsync("d-tx-rollback");

            await Assert.ThrowsAsync<InvalidOperationException>(() => Transaction.RunAsync<bool>(async () =>
            {
                Assert.True(await _downloadRepository.TryUnblockImportAsync("d-tx-rollback"));
                await AddPendingJobAsync("j-tx-rollback", "d-tx-rollback");
                throw new InvalidOperationException("injected");
            }));

            Assert.Equal(DownloadStatus.ImportBlocked, (await ReadDownloadAsync("d-tx-rollback")).Status);
            Assert.Empty(await _downloadProcessingJobRepository.GetByDownloadIdAsync("d-tx-rollback"));
        }

        [Fact]
        [Trait("Method", "RunAsync")]
        [Trait("Scenario", "Work that returns commits the download and the job writes")]
        public async Task RunAsync_WhenTheWorkReturns_CommitsEveryJoinedWrite()
        {
            // The control for the rollback test: the same writes without the throw land.
            await AddBlockedDownloadAsync("d-tx-commit");

            await Transaction.RunAsync(async () =>
            {
                Assert.True(await _downloadRepository.TryUnblockImportAsync("d-tx-commit"));
                await AddPendingJobAsync("j-tx-commit", "d-tx-commit");
                return true;
            });

            Assert.Equal(DownloadStatus.ImportPending, (await ReadDownloadAsync("d-tx-commit")).Status);
            Assert.Equal("j-tx-commit", Assert.Single(await _downloadProcessingJobRepository.GetByDownloadIdAsync("d-tx-commit")).Id);
        }

        [Fact]
        [Trait("Method", "RunAsync")]
        [Trait("Scenario", "A nested run commits only with the outer run")]
        public async Task RunAsync_InsideAnotherRun_JoinsItAndRollsBackWithIt()
        {
            await AddBlockedDownloadAsync("d-tx-nested");

            await Assert.ThrowsAsync<InvalidOperationException>(() => Transaction.RunAsync<bool>(async () =>
            {
                await Transaction.RunAsync(async () =>
                {
                    await AddPendingJobAsync("j-tx-nested", "d-tx-nested");
                    return true;
                });
                throw new InvalidOperationException("injected");
            }));

            Assert.Empty(await _downloadProcessingJobRepository.GetByDownloadIdAsync("d-tx-nested"));
        }

        [Fact]
        [Trait("Method", "RunAsync")]
        [Trait("Scenario", "An entity read inside the run and changed in memory is not written by a later save")]
        public async Task RunAsync_WhenAJobReadInsideIsChangedInMemory_ALaterSaveDoesNotWriteIt()
        {
            // DownloadProcessingJob.Requeue changes the job it is given. On a shared context a tracked copy
            // would be flushed by the next SaveChanges as an unconditional update, which is exactly the
            // whole-row write the conditional requeue exists to avoid, JobData checkpoints included.
            await AddBlockedDownloadAsync("d-tx-tracked");
            var failed = new DownloadProcessingJobBuilder()
                .WithId("j-tx-tracked")
                .WithDownload(new DownloadBuilder().WithId("d-tx-tracked").Build())
                .WithFailed(DateTime.UtcNow.AddMinutes(-1))
                .Build();
            failed.SetCheckpoint("FilesImported");
            await _downloadProcessingJobRepository.AddAsync(failed);
            await AddBlockedDownloadAsync("d-tx-other");

            await Transaction.RunAsync(async () =>
            {
                var read = Assert.Single(await _downloadProcessingJobRepository.GetByDownloadIdAsync("d-tx-tracked"));
                read.Requeue("changed in memory only");
                read.JobData.Clear();
                await AddPendingJobAsync("j-tx-other", "d-tx-other");
                return true;
            });

            var factory = _provider.GetRequiredService<IDbContextFactory<ListenArrDbContext>>();
            await using var fresh = await factory.CreateDbContextAsync();
            var saved = await fresh.DownloadProcessingJobs.AsNoTracking().SingleAsync(j => j.Id == "j-tx-tracked");
            Assert.Equal(ProcessingJobStatus.Failed, saved.Status);
            Assert.True(saved.HasCheckpoint("FilesImported"));
            Assert.True(await fresh.DownloadProcessingJobs.AnyAsync(j => j.Id == "j-tx-other"));
        }

        private IRepositoryTransaction Transaction => _provider.GetRequiredService<IRepositoryTransaction>();

        private async Task AddBlockedDownloadAsync(string id)
        {
            await _downloadRepository.AddAsync(new DownloadBuilder()
                .WithId(id)
                .WithBlockedStatus("RepeatedFailure")
                .WithImportAttempts(3)
                .WithBlockMessage("still failing")
                .Build());
        }

        private async Task AddPendingJobAsync(string jobId, string downloadId)
        {
            await _downloadProcessingJobRepository.AddAsync(new DownloadProcessingJobBuilder()
                .WithId(jobId)
                .WithDownload(new DownloadBuilder().WithId(downloadId).Build())
                .WithStatus(ProcessingJobStatus.Pending)
                .Build());
        }

        private async Task<Download> ReadDownloadAsync(string id) =>
            (await _downloadRepository.GetByIdAsync(id))!;
    }
}
