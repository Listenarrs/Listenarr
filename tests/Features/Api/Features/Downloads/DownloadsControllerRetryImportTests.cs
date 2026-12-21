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
            var download = await AddBlockedDownloadAsync("d-blocked-again");
            var controller = CreateController(afterUnblock: async () =>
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
        public async Task ManualRetryAfterSkip_CreatesOneFreshJob()
        {
            var d = await _downloadRepository.AddAsync(new DownloadBuilder().WithId("manual").WithStatus(DownloadStatus.QualitySkipped).Build());
            var oldFailure = new DownloadProcessingJobBuilder().WithDownload(d)
                .WithCreatedAt(DateTime.UtcNow.AddHours(-1)).WithFailed(DateTime.UtcNow.AddMinutes(-20)).Build();
            oldFailure.SetCheckpoint("FilesImported");
            await _downloadProcessingJobRepository.AddAsync(oldFailure);
            var previous = new DownloadProcessingJobBuilder().WithDownload(d).WithCompleted(DateTime.UtcNow).Build();
            previous.SetCheckpoint("QualitySkipped");
            await _downloadProcessingJobRepository.AddAsync(previous);
            Assert.IsType<OkObjectResult>(await CreateController().RetryBlockedImport(d.Id));
            Assert.IsType<OkObjectResult>(await CreateController().RetryBlockedImport(d.Id));
            Assert.Equal(DownloadStatus.ImportPending, (await _downloadRepository.GetByIdAsync(d.Id))!.Status);
            var jobs = await _downloadProcessingJobRepository.GetByDownloadIdAsync(d.Id);
            var pending = Assert.Single(jobs, j => j.Status == ProcessingJobStatus.Pending);
            Assert.False(pending.HasCheckpoint("FilesImported"));
            Assert.False(pending.HasCheckpoint("QualitySkipped"));
        }

        [Fact]
        public async Task InterruptedSkip_RollsBackThenReplaysExactlyOnce()
        {
            var d = await _downloadRepository.AddAsync(new DownloadBuilder()
                .WithId("rollback").WithStatus(DownloadStatus.ImportPending).Build());
            var job = await _downloadProcessingJobRepository.AddAsync(new DownloadProcessingJobBuilder()
                .WithDownload(d).WithProcessing(DateTime.UtcNow).Build());
            var service = _provider.GetRequiredService<IImportFinalizationService>();
            await using var db = await _provider.GetRequiredService<IDbContextFactory<ListenArrDbContext>>().CreateDbContextAsync();
            await db.Database.ExecuteSqlRawAsync("CREATE TRIGGER fail_skip BEFORE INSERT ON History WHEN NEW.EventType='QualitySkipped' BEGIN SELECT RAISE(ABORT,'simulated write failure'); END;");
            Task Save() => service.SkipQualityAsync(job.Id, "rollback", [ImportResult.QualitySkip("quality rejected", "source.mp3")], default);
            var error = await Assert.ThrowsAsync<Listenarr.Application.Common.PersistenceException>(Save);
            Assert.Contains("simulated write failure", error.GetBaseException().Message);
            Assert.Equal(DownloadStatus.ImportPending, (await _downloadRepository.GetByIdAsync(d.Id))!.Status);
            Assert.Equal(ProcessingJobStatus.Processing, (await _downloadProcessingJobRepository.GetByIdAsync(job.Id))!.Status);
            Assert.False(await db.History.AnyAsync(h => h.CorrelationId == "rollback"));
            await db.Database.ExecuteSqlRawAsync("DROP TRIGGER fail_skip");
            await Save();
            await Save();
            Assert.Equal(2, await db.History.CountAsync(h => h.CorrelationId == "rollback"));
            Assert.Equal(DownloadStatus.QualitySkipped, (await _downloadRepository.GetByIdAsync(d.Id))!.Status);
            Assert.Equal(ProcessingJobStatus.Completed, (await _downloadProcessingJobRepository.GetByIdAsync(job.Id))!.Status);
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
                _provider.GetRequiredService<IConfigurationService>());
        }

        private static string? ReadProperty(object? value, string name)
            => value!.GetType().GetProperty(name)?.GetValue(value)?.ToString();
    }
}
