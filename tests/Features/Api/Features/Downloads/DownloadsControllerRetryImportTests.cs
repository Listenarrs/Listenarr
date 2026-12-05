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
using Listenarr.Tests.Builders;
using Listenarr.Tests.Common;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;

namespace Listenarr.Tests.Features.Api.Features.Downloads
{
    [Trait("Area", "DownloadsApi")]
    [Trait("Name", "DownloadsControllerRetryImportTests")]
    [Trait("Category", "DownloadsController")]
    public class DownloadsControllerRetryImportTests : BaseTests
    {
        private static readonly DateTime ImportedAt = new(2026, 1, 2, 3, 4, 5, DateTimeKind.Utc);

        public override async Task InitializeAsync()
        {
            await base.InitializeAsync();
            await InitWithSqliteDatabaseAsync();
        }

        [Fact]
        public async Task RetryBlockedImport_ImportBlocked_ResetsTheBlockAndRequeuesTheJob()
        {
            var download = await AddBlockedDownloadAsync("d-retry");

            var result = await CreateController().RetryBlockedImport(download.Id);

            var ok = Assert.IsType<OkObjectResult>(result);
            Assert.Equal("ImportPending", ReadProperty(ok.Value, "status"));
            Assert.Equal("Import retry queued", ReadProperty(ok.Value, "message"));
            var saved = (await _downloadRepository.GetByIdAsync(download.Id))!;
            Assert.Equal(DownloadStatus.ImportPending, saved.Status);
            Assert.Null(saved.ImportBlockReason);
            Assert.Null(saved.ImportBlockMessages);
            Assert.Equal(0, saved.ImportAttempts);
            Assert.Single(await _downloadProcessingJobRepository.GetByDownloadIdAsync(download.Id));
        }

        [Fact]
        public async Task RetryBlockedImport_WhenTheImportCompletesAfterTheRequestLoadedTheDownload_LeavesTheImportedDownloadAlone()
        {
            var download = await AddBlockedDownloadAsync("d-stale");
            var controller = CreateController(afterFirstFind: async () =>
            {
                var worker = (await _downloadRepository.GetByIdAsync(download.Id))!;
                worker.Status = DownloadStatus.Moved;
                worker.ImportBlockReason = null;
                worker.CompletedAt = ImportedAt;
                worker.FinalPath = "library/imported.m4b";
                worker.SetMetadata("ImportedBy", "worker");
                await _downloadRepository.UpdateAsync(worker);
            });

            var result = await controller.RetryBlockedImport(download.Id);

            var ok = Assert.IsType<OkObjectResult>(result);
            Assert.Equal("Moved", ReadProperty(ok.Value, "status"));
            Assert.Equal("Import already completed", ReadProperty(ok.Value, "message"));
            var saved = (await _downloadRepository.GetByIdAsync(download.Id))!;
            Assert.Equal(DownloadStatus.Moved, saved.Status);
            Assert.Equal(ImportedAt, saved.CompletedAt);
            Assert.Equal("library/imported.m4b", saved.FinalPath);
            Assert.Equal("worker", saved.GetMetadataString("ImportedBy"));
            Assert.Empty(await _downloadProcessingJobRepository.GetByDownloadIdAsync(download.Id));
        }

        [Fact]
        public async Task RetryBlockedImport_WhenTheDownloadIsBlockedAgainBeforeTheReload_ReturnsConflictAndAddsNoJob()
        {
            // The unblock and the reload share one transaction, so a worker can no longer block the download
            // between them (the next test pins that). It can still do so after the request loaded an
            // ImportPending download and before the transaction starts, which reaches the same branch.
            var download = await _downloadRepository.AddAsync(new DownloadBuilder()
                .WithId("d-blocked-again").WithStatus(DownloadStatus.ImportPending).Build());
            var controller = CreateController(afterFirstFind: async () =>
            {
                var worker = (await _downloadRepository.GetByIdAsync(download.Id))!;
                worker.Blocked("RepeatedFailure", "still failing");
                await _downloadRepository.UpdateAsync(worker);
            });

            var result = await controller.RetryBlockedImport(download.Id);

            var conflict = Assert.IsType<ConflictObjectResult>(result);
            Assert.Equal("ImportBlocked", ReadProperty(conflict.Value, "status"));
            Assert.Equal(DownloadStatus.ImportBlocked, (await _downloadRepository.GetByIdAsync(download.Id))!.Status);
            Assert.Empty(await _downloadProcessingJobRepository.GetByDownloadIdAsync(download.Id));
        }

        [Fact]
        [Trait("Method", "RetryBlockedImport")]
        [Trait("Scenario", "A worker write between the unblock and the requeue waits for the retry to commit")]
        public async Task RetryBlockedImport_WhenAWorkerWritesBetweenTheUnblockAndTheRequeue_TheWriteWaitsForTheCommit()
        {
            // The unblock, the reload and the requeue commit together, so another connection cannot
            // land a write between them: it waits on SQLite's write lock until the retry commits.
            // The worker here gives up after one second, which is how the test sees it was held off.
            var download = await AddBlockedDownloadAsync("d-retry-locked");
            Exception? workerFailure = null;
            var controller = CreateController(afterUnblock: async () =>
                workerFailure = await Record.ExceptionAsync(() => BlockFromAnotherConnectionAsync(download.Id)));

            var result = await controller.RetryBlockedImport(download.Id);

            var busy = Assert.IsType<SqliteException>(workerFailure);
            Assert.Equal(SQLitePCL.raw.SQLITE_BUSY, busy.SqliteErrorCode);
            var ok = Assert.IsType<OkObjectResult>(result);
            Assert.Equal("Import retry queued", ReadProperty(ok.Value, "message"));
            Assert.Equal(DownloadStatus.ImportPending, (await _downloadRepository.GetByIdAsync(download.Id))!.Status);
            var job = Assert.Single(await _downloadProcessingJobRepository.GetByDownloadIdAsync(download.Id));
            Assert.Equal(ProcessingJobStatus.Pending, job.Status);
            Assert.Equal(ReadProperty(ok.Value, "jobId"), job.Id);
        }

        [Fact]
        public async Task RetryBlockedImport_WhenAnotherActiveDownloadHoldsTheAudiobook_ReturnsConflictAndLeavesTheBlock()
        {
            var audiobook = await CreateAudiobook();
            await _downloadRepository.AddAsync(new DownloadBuilder()
                .WithId("d-active").WithAudiobook(audiobook).WithStatus(DownloadStatus.Downloading).Build());
            var download = await AddBlockedDownloadAsync("d-collides", audiobook.Id);

            var result = await CreateController().RetryBlockedImport(download.Id);

            Assert.IsType<ConflictObjectResult>(result);
            var saved = (await _downloadRepository.GetByIdAsync(download.Id))!;
            Assert.Equal(DownloadStatus.ImportBlocked, saved.Status);
            Assert.Empty(await _downloadProcessingJobRepository.GetByDownloadIdAsync(download.Id));
        }

        [Fact]
        public async Task RetryBlockedImport_ImportPending_RequeuesWithoutChangingTheDownload()
        {
            var download = await _downloadRepository.AddAsync(new DownloadBuilder()
                .WithId("d-pending").WithStatus(DownloadStatus.ImportPending).Build());

            var result = await CreateController().RetryBlockedImport(download.Id);

            var ok = Assert.IsType<OkObjectResult>(result);
            Assert.Equal("ImportPending", ReadProperty(ok.Value, "status"));
            Assert.Single(await _downloadProcessingJobRepository.GetByDownloadIdAsync(download.Id));
        }

        [Fact]
        public async Task RetryBlockedImport_NonBlocked_ReturnsBadRequest()
        {
            var download = await _downloadRepository.AddAsync(new DownloadBuilder()
                .WithId("d-not-blocked").WithStatus(DownloadStatus.Downloading).Build());

            var result = await CreateController().RetryBlockedImport(download.Id);

            var badRequest = Assert.IsType<BadRequestObjectResult>(result);
            Assert.Equal("Downloading", ReadProperty(badRequest.Value, "status"));
        }

        [Fact]
        [Trait("Method", "RetryBlockedImport")]
        [Trait("Scenario", "RetryBlockedImportActuallyQueuesTheImport")]
        public async Task RetryBlockedImport_QueuesAProcessingJob()
        {
            // Clearing the blocked status is not a retry. Nothing watches that field, and the one
            // thing that enqueues an import fires on the download client reporting completion,
            // which has already happened and will not happen again. Without a job the download
            // sits in ImportPending forever while the endpoint reports "Import retry queued".
            await _downloadRepository.AddAsync(new DownloadBuilder()
                .WithId("d-retry-queues")
                .WithStartDate(DateTime.UtcNow.AddMinutes(-1))
                .WithBlockedStatus("RepeatedFailure")
                .WithImportAttempts(3)
                .WithBlockMessage("still failing")
                .Build());

            Assert.Empty(await _downloadProcessingJobRepository.GetByDownloadIdAsync("d-retry-queues"));

            var controller = MockUtils.CreateDownloadsController(_provider);
            var ok = Assert.IsType<OkObjectResult>(await controller.RetryBlockedImport("d-retry-queues"));

            var jobId = ok.Value!.GetType().GetProperty("jobId")?.GetValue(ok.Value)?.ToString();
            Assert.False(string.IsNullOrWhiteSpace(jobId));

            var queued = await _downloadProcessingJobRepository.GetActiveByDownloadIdAsync("d-retry-queues");
            Assert.NotNull(queued);
            Assert.Equal(jobId, queued!.Id);
            Assert.Equal(ProcessingJobStatus.Pending, queued.Status);
        }

        [Fact]
        [Trait("Method", "RetryBlockedImport")]
        [Trait("Scenario", "RetryBlockedImportRefusesWhenAnotherDownloadForTheBookIsActive")]
        public async Task RetryBlockedImport_AnotherActiveDownloadForSameAudiobook_ReturnsConflict()
        {
            // Only one download per audiobook may be active: the repository derives
            // ActiveAudiobookDeduplicationKey from the audiobook id for active statuses and a
            // filtered unique index enforces it. Unblocking makes this one ImportPending, which
            // counts as active, so without a check it collides inside SaveChanges and the caller
            // gets a SQLite constraint violation instead of an explanation.
            var audiobook = await CreateAudiobook();

            await _downloadRepository.AddAsync(new DownloadBuilder()
                .WithId("d-active-sibling")
                .WithStartDate(DateTime.UtcNow.AddMinutes(-2))
                .WithAudiobook(audiobook)
                .WithStatus(DownloadStatus.Downloading)
                .Build());

            await _downloadRepository.AddAsync(new DownloadBuilder()
                .WithId("d-blocked-sibling")
                .WithStartDate(DateTime.UtcNow.AddMinutes(-1))
                .WithAudiobook(audiobook)
                .WithBlockedStatus("RepeatedFailure")
                .WithBlockMessage("still failing")
                .Build());

            var controller = MockUtils.CreateDownloadsController(_provider);
            var result = await controller.RetryBlockedImport("d-blocked-sibling");

            var conflict = Assert.IsType<ConflictObjectResult>(result);
            var conflicting = conflict.Value!.GetType()
                .GetProperty("conflictingDownloadId")?.GetValue(conflict.Value)?.ToString();
            Assert.Equal("d-active-sibling", conflicting);

            // And it must not have been half applied.
            var untouched = await _downloadRepository.GetByIdAsync("d-blocked-sibling");
            Assert.Equal(DownloadStatus.ImportBlocked, untouched!.Status);
        }

        [Fact]
        [Trait("Method", "RetryBlockedImport")]
        [Trait("Scenario", "RetryBlockedImportProceedsWhenTheOnlyOtherDownloadIsTerminal")]
        public async Task RetryBlockedImport_SiblingIsTerminal_StillProceeds()
        {
            // The control. A terminal sibling holds no deduplication key, so it must not block
            // the retry; otherwise this check would refuse every book that has ever failed twice.
            var audiobook = await CreateAudiobook();

            await _downloadRepository.AddAsync(new DownloadBuilder()
                .WithId("d-failed-sibling")
                .WithStartDate(DateTime.UtcNow.AddMinutes(-2))
                .WithAudiobook(audiobook)
                .WithStatus(DownloadStatus.Failed)
                .Build());

            await _downloadRepository.AddAsync(new DownloadBuilder()
                .WithId("d-blocked-alone")
                .WithStartDate(DateTime.UtcNow.AddMinutes(-1))
                .WithAudiobook(audiobook)
                .WithBlockedStatus("RepeatedFailure")
                .WithBlockMessage("still failing")
                .Build());

            var controller = MockUtils.CreateDownloadsController(_provider);
            var ok = Assert.IsType<OkObjectResult>(await controller.RetryBlockedImport("d-blocked-alone"));
            Assert.False(string.IsNullOrWhiteSpace(
                ok.Value!.GetType().GetProperty("jobId")?.GetValue(ok.Value)?.ToString()));
        }

        private async Task<Download> AddBlockedDownloadAsync(string id, int? audiobookId = null)
        {
            var builder = new DownloadBuilder()
                .WithId(id)
                .WithBlockedStatus("RepeatedFailure")
                .WithImportAttempts(3)
                .WithBlockMessage("still failing");
            if (audiobookId.HasValue)
            {
                builder.WithAudiobookId(audiobookId.Value);
            }

            return await _downloadRepository.AddAsync(builder.Build());
        }

        // The mocked repository delegates to the real one and runs the callbacks right after the matching call,
        // which is how a worker or another request changes the row between the controller's steps.
        private DownloadsController CreateController(Func<Task>? afterFirstFind = null, Func<Task>? afterUnblock = null)
        {
            var real = _provider.GetRequiredService<IDownloadRepository>();
            var findCalls = 0;
            var repository = new Mock<IDownloadRepository>();
            repository.Setup(r => r.FindAsync(It.IsAny<string>()))
                .Returns(async (string id) =>
                {
                    var found = await real.FindAsync(id);
                    if (++findCalls == 1 && afterFirstFind != null)
                    {
                        await afterFirstFind();
                    }

                    return found;
                });
            repository.Setup(r => r.GetByAudiobookIdAsync(It.IsAny<int>(), It.IsAny<CancellationToken>()))
                .Returns((int audiobookId, CancellationToken ct) => real.GetByAudiobookIdAsync(audiobookId, ct));
            // A whole-row save must reach the database too, or the stale-snapshot test could not catch its return.
            repository.Setup(r => r.UpdateAsync(It.IsAny<Download>()))
                .Returns((Download d) => real.UpdateAsync(d));
            repository.Setup(r => r.TryUnblockImportAsync(It.IsAny<string>(), It.IsAny<CancellationToken>()))
                .Returns(async (string id, CancellationToken ct) =>
                {
                    var unblocked = await real.TryUnblockImportAsync(id, ct);
                    if (afterUnblock != null)
                    {
                        await afterUnblock();
                    }

                    return unblocked;
                });

            return new DownloadsController(
                repository.Object,
                _provider.GetRequiredService<IDownloadProcessingJobService>(),
                _provider.GetRequiredService<ILogger<DownloadsController>>(),
                _provider.GetRequiredService<IConfigurationService>(),
                _provider.GetRequiredService<IRepositoryTransaction>());
        }

        // Stands in for the worker blocking the download again: its own connection, so it does not share
        // the retry's transaction, with a one-second busy timeout so a held lock fails fast.
        private async Task BlockFromAnotherConnectionAsync(string id)
        {
            var factory = _provider.GetRequiredService<IDbContextFactory<ListenArrDbContext>>();
            string connectionString;
            await using (var probe = await factory.CreateDbContextAsync())
            {
                connectionString = probe.Database.GetConnectionString()!;
            }

            var builder = new SqliteConnectionStringBuilder(connectionString) { DefaultTimeout = 1, Pooling = false };
            await using var worker = new ListenArrDbContext(new DbContextOptionsBuilder<ListenArrDbContext>()
                .UseSqlite(builder.ToString())
                .Options);
            await worker.Downloads
                .Where(d => d.Id == id)
                .ExecuteUpdateAsync(updates => updates
                    .SetProperty(d => d.Status, DownloadStatus.ImportBlocked)
                    .SetProperty(d => d.ActiveAudiobookDeduplicationKey, (int?)null));
        }

        private static string? ReadProperty(object? value, string name)
            => value!.GetType().GetProperty(name)?.GetValue(value)?.ToString();
    }
}
