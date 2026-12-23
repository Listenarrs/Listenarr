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
using System.Net;
using System.Text;
using System.Text.Json;
using Listenarr.Application.Realtime.JobEvents;
using Listenarr.Infrastructure.Realtime.JobEvents;
using Listenarr.Tests.Common;
using Microsoft.EntityFrameworkCore;
using Microsoft.OpenApi;
using Swashbuckle.AspNetCore.Swagger;
using Listenarr.Infrastructure.Persistence.Repositories;
using AppRootFoldersController = Listenarr.Api.Features.Library.RootFoldersController;
using RootFoldersController = Listenarr.Tests.Features.Api.Features.Library.RootFoldersControllerTestAdapter;

namespace Listenarr.Tests.Features.Api.Features.Library
{
    [Trait("Name", "RootFoldersControllerTests")]
    [Trait("Category", "Api")]
    public sealed class RootFoldersControllerTests : BaseTests
    {
        private class FakeUnmatchedQueue : IUnmatchedScanQueueService
        {
            public UnmatchedScanJob? LastJob { get; set; }

            public System.Threading.Channels.ChannelReader<UnmatchedScanJob> Reader =>
                System.Threading.Channels.Channel.CreateUnbounded<UnmatchedScanJob>().Reader;
            public Task PurgeWhenDueAsync(CancellationToken cancellationToken) => Task.CompletedTask;
            public Task<UnmatchedScanStartResult> EnqueueAsync(string rootFolderPath, Guid jobExternalId, JobEventOrigin? origin = null, bool resend = false) =>
                Task.FromResult(new UnmatchedScanStartResult(jobExternalId, UnmatchedScanStartOutcome.Started, null));
            public void ReleaseWorker(Guid unmatchedScanJobId)
            {
            }

            public UnmatchedScanFound Find(Guid jobExternalId)
            {
                if (TryFindJob(jobExternalId, out var job) && job != null) return new(job, null, null);
                TryFindRecord(jobExternalId, out var record);
                return new(null, record, null);
            }

            public bool TryFindRecord(Guid jobExternalId, out UnmatchedScanJobRecord? record)
            {
                record = null;
                return false;
            }
            public UnmatchedScanBlocker? FindBlocker(UnmatchedScanJob job, string status) => null;
            public string Fail(Guid jobExternalId, string reason, JobEventOrigin? origin = null) => UnmatchedScanStatus.Failed;
            public UnmatchedScanAcknowledgement Acknowledge(Guid jobExternalId, JobEventOrigin origin) => UnmatchedScanAcknowledgement.UnknownJob;
            public void UpdateJob(
                Guid id,
                string status,
                List<UnmatchedFileResult>? results = null,
                string? error = null,
                List<string>? warnings = null,
                string? errorReason = null)
            {
            }
            public void ForceFailed(Guid unmatchedScanJobId, string error, string errorReason)
            {
            }
            public bool TryGetLastJobForPath(string rootFolderPath, out UnmatchedScanJob? job)
            {
                job = LastJob;
                return job != null && string.Equals(job.RootFolderPath, rootFolderPath, StringComparison.Ordinal);
            }
            public IReadOnlyList<UnmatchedScanJobListing> Listed { get; set; } = [];
            public IReadOnlyList<UnmatchedScanJobListing> ListJobs() => Listed;
            // By the job's external id only, as the queue: a controller asking by the job's Id finds nothing
            public bool TryFindJob(Guid jobExternalId, out UnmatchedScanJob? job)
            {
                job = LastJob;
                return job != null && job.JobExternalId == jobExternalId;
            }
            // Like the queue: the job's status, Canceled for an id with no job
            public string Cancel(Guid jobExternalId, JobEventOrigin? origin = null) =>
                TryFindJob(jobExternalId, out var job) && job != null
                    ? job.Snapshot().Status
                    : UnmatchedScanStatus.Canceled;
        }

        private static readonly IUnmatchedScanQueueService _fakeQueue = new FakeUnmatchedQueue();

        internal static IFileSystemSemanticsResolver BuildSemanticsResolver(
            FileSystemCaseSensitivity caseSensitivity = FileSystemCaseSensitivity.Sensitive)
        {
            var resolver = new Mock<IFileSystemSemanticsResolver>();
            resolver.Setup(service => service.ResolveAsync(
                    It.IsAny<string>(),
                    It.IsAny<FileSystemCaseSensitivityMode>(),
                    It.IsAny<CancellationToken>()))
                .Returns<string, FileSystemCaseSensitivityMode, CancellationToken>((path, mode, _) =>
                {
                    var resolvedCaseSensitivity = mode == FileSystemCaseSensitivityMode.Insensitive
                        ? FileSystemCaseSensitivity.Insensitive
                        : mode == FileSystemCaseSensitivityMode.Sensitive
                            ? FileSystemCaseSensitivity.Sensitive
                            : caseSensitivity;
                    return ValueTask.FromResult(new FileSystemSemanticsResolution(
                        new FileSystemPathSemantics(
                            FileSystemPathSemantics.CurrentHostDefault.Syntax,
                            resolvedCaseSensitivity),
                        PathIdentityState.Valid,
                        Path.GetPathRoot(path) ?? path));
                });
            return resolver.Object;
        }

        private static ListenArrDbContext CreateDb() =>
            new ListenArrDbContext(
                new DbContextOptionsBuilder<ListenArrDbContext>()
                    .UseInMemoryDatabase(Guid.NewGuid().ToString())
                    .Options);

        private class FakeService : IRootFolderService
        {
            public List<RootFolder> Store { get; } = new List<RootFolder>();
            public bool ThrowPersistenceConflictOnDelete { get; set; }
            public Exception? CreateException { get; set; }

            public Task<RootFolder?> GetDefaultAsync() => Task.FromResult(Store.Count > 0 ? Store.First() : null);

            public Task<List<RootFolder>> GetAllAsync() => Task.FromResult(new List<RootFolder>(Store));

            public Task<RootFolder?> GetByIdAsync(int id)
            {
                var f = Store.Find(s => s.Id == id);
                return Task.FromResult<RootFolder?>(f);
            }

            public Task<RootFolder> CreateAsync(RootFolder root)
            {
                if (CreateException != null)
                {
                    throw CreateException;
                }

                // simulate duplicate path error
                if (Store.Exists(s => string.Equals(s.Path, root.Path, StringComparison.OrdinalIgnoreCase)))
                    throw new InvalidOperationException("A root with the same path already exists")
; root.Id = Store.Count + 1;
                Store.Add(root);
                return Task.FromResult(root);
            }

            public Task<RootFolder> UpdateAsync(RootFolder root, bool moveFiles = false, bool deleteEmptySource = true)
            {
                var idx = Store.FindIndex(s => s.Id == root.Id);
                if (idx < 0) throw new KeyNotFoundException("Root folder not found");

                // simulate invalid operation for certain paths
                if (root.Path?.Contains("/invalid/") == true) throw new InvalidOperationException("Invalid path")
;
                Store[idx] = root;
                return Task.FromResult(root);
            }

            public Task DeleteAsync(int id, int? reassignRootId = null)
            {
                var idx = Store.FindIndex(s => s.Id == id);
                if (idx < 0) throw new KeyNotFoundException("Root folder not found");
                if (ThrowPersistenceConflictOnDelete)
                    throw new DbUpdateException("Delete failed due to relational constraint.", new Exception("FK"));

                // simulate in-use error if path contains "inuse"
                if (Store[idx].Path?.Contains("inuse") == true && reassignRootId == null)
                    throw new InvalidOperationException("Root folder in use")
;
                Store.RemoveAt(idx);
                return Task.CompletedTask;
            }
        }

        [Fact]
        public async Task GetAll_ReturnsAll()
        {
            var createdAt = new DateTime(2026, 7, 20, 12, 0, 0, DateTimeKind.Utc);
            var updatedAt = createdAt.AddMinutes(5);
            var svc = new FakeService();
            svc.Store.AddRange(new[] {
                new RootFolder
                {
                    Id = 1,
                    Name = "Root1",
                    Path = FileUtils.GetAbsolutePath("root1"),
                    CreatedAt = createdAt,
                    UpdatedAt = null
                },
                new RootFolder
                {
                    Id = 2,
                    Name = "Root2",
                    Path = FileUtils.GetAbsolutePath("root2"),
                    CreatedAt = createdAt,
                    UpdatedAt = updatedAt
                }
            });

            var _db = CreateDb();
            var controller = new RootFoldersController(svc, _fakeQueue, new EfAudiobookFileRepository(_db), new AudiobookRepository(_db), new LocalFileSystem());

            var res = await controller.GetAll();
            var ok = Assert.IsType<Microsoft.AspNetCore.Mvc.OkObjectResult>(res);
            var list = Assert.IsAssignableFrom<List<RootFolderDto>>(ok.Value);
            Assert.Equal(2, list.Count);
            Assert.All(
                list,
                item => Assert.Equal(
                    OperatingSystem.IsWindows() ? "Windows" : "Unix",
                    item.PathSyntax));
            Assert.Equal(createdAt, list[0].CreatedAt);
            Assert.Null(list[0].UpdatedAt);
            Assert.Equal(createdAt, list[1].CreatedAt);
            Assert.Equal(updatedAt, list[1].UpdatedAt);
        }

        [Fact]
        public async Task GetAll_FilesystemInitializing_DoesNotResolveStorageHealthOrShowFalseFailure()
        {
            var svc = new FakeService();
            svc.Store.Add(new RootFolder
            {
                Id = 6,
                Name = "Initializing Root",
                Path = FileUtils.GetAbsolutePath("initializing-root")
            });
            using var db = CreateDb();
            var storageHealthResolver = new Mock<IRootFolderStorageHealthResolver>(MockBehavior.Strict);
            var readiness = new TestLibraryFilesystemReadiness();
            readiness.SetRunning("AudiobookFileIdentities");
            var controller = new RootFoldersController(
                svc,
                _fakeQueue,
                new EfAudiobookFileRepository(db),
                new AudiobookRepository(db),
                new LocalFileSystem(),
                storageHealthResolver: storageHealthResolver.Object,
                filesystemReadiness: readiness,
                filesystemMutationGate: readiness);

            var result = await controller.GetAll();

            var ok = Assert.IsType<Microsoft.AspNetCore.Mvc.OkObjectResult>(result);
            var root = Assert.Single(Assert.IsAssignableFrom<List<RootFolderDto>>(ok.Value));
            Assert.Equal("Initializing", root.StorageState);
            Assert.Equal("Initializing", root.StorageReason);
            Assert.False(root.CanConfirmCurrentFolder);
            Assert.False(root.CanChangePath);
            Assert.False(root.CanReadFilesystem);
            Assert.False(root.CanScanFilesystem);
            Assert.False(root.CanMutateFilesystem);
            Assert.Null(root.ConfirmationToken);
            storageHealthResolver.Verify(
                service => service.ResolveAsync(
                    It.IsAny<RootFolder>(),
                    It.IsAny<CancellationToken>()),
                Times.Never);
        }

        [Fact]
        public async Task GetAll_FilesystemInitializationFailed_KeepsRootReadableButMutationDisabled()
        {
            var svc = new FakeService();
            svc.Store.Add(new RootFolder
            {
                Id = 8,
                Name = "Failed Initialization Root",
                Path = FileUtils.GetAbsolutePath("failed-initialization-root")
            });
            using var db = CreateDb();
            var storageHealthResolver = new Mock<IRootFolderStorageHealthResolver>(MockBehavior.Strict);
            var readiness = new TestLibraryFilesystemReadiness();
            readiness.SetFailed("Injected filesystem initialization failure.");
            var controller = new RootFoldersController(
                svc,
                _fakeQueue,
                new EfAudiobookFileRepository(db),
                new AudiobookRepository(db),
                new LocalFileSystem(),
                storageHealthResolver: storageHealthResolver.Object,
                filesystemReadiness: readiness,
                filesystemMutationGate: readiness);

            var result = await controller.GetAll();

            var ok = Assert.IsType<Microsoft.AspNetCore.Mvc.OkObjectResult>(result);
            var root = Assert.Single(Assert.IsAssignableFrom<List<RootFolderDto>>(ok.Value));
            Assert.Equal("InitializationFailed", root.StorageState);
            Assert.Equal("InitializationFailed", root.StorageReason);
            Assert.Equal("Injected filesystem initialization failure.", root.StorageMessage);
            Assert.False(root.CanMutateFilesystem);
            Assert.False(root.CanChangePath);
            Assert.False(root.CanConfirmCurrentFolder);
            storageHealthResolver.Verify(
                service => service.ResolveAsync(
                    It.IsAny<RootFolder>(),
                    It.IsAny<CancellationToken>()),
                Times.Never);
        }

        [Fact]
        public async Task GetAll_LimitedStorage_PreservesFriendlyMessageTechnicalDetailAndScanCapability()
        {
            var svc = new FakeService();
            svc.Store.Add(new RootFolder
            {
                Id = 9,
                Name = "Unsupported Storage Root",
                Path = FileUtils.GetAbsolutePath("unsupported-storage-root")
            });
            using var db = CreateDb();
            const string detail =
                "statx omitted birth time and name_to_handle_at returned operation not permitted.";
            var storageHealthResolver = new Mock<IRootFolderStorageHealthResolver>(MockBehavior.Strict);
            storageHealthResolver
                .Setup(resolver => resolver.ResolveAsync(
                    It.IsAny<RootFolder>(),
                    It.IsAny<CancellationToken>()))
                .ReturnsAsync(new RootFolderStorageObservation(
                    RootFolderStorageState.Limited,
                    RootFolderStorageReason.IdentityUnsupported,
                    "This storage can be read and scanned, but it does not expose the durable file identity required for crash-safe moves and deletions.",
                    CanConfirmCurrentFolder: false,
                    CanChangePath: true,
                    CanMutateFilesystem: false,
                    ConfirmationToken: null,
                    Detail: detail));
            var controller = new RootFoldersController(
                svc,
                _fakeQueue,
                new EfAudiobookFileRepository(db),
                new AudiobookRepository(db),
                new LocalFileSystem(),
                storageHealthResolver: storageHealthResolver.Object);

            var result = await controller.GetAll();

            var ok = Assert.IsType<Microsoft.AspNetCore.Mvc.OkObjectResult>(result);
            var root = Assert.Single(Assert.IsAssignableFrom<List<RootFolderDto>>(ok.Value));
            Assert.Equal("Limited", root.StorageState);
            Assert.Equal("IdentityUnsupported", root.StorageReason);
            Assert.Contains(
                "read and scanned",
                root.StorageMessage ?? string.Empty,
                StringComparison.OrdinalIgnoreCase);
            Assert.Equal(detail, root.StorageDetail);
            Assert.True(root.CanReadFilesystem);
            Assert.True(root.CanScanFilesystem);
            Assert.False(root.CanMutateFilesystem);
            storageHealthResolver.VerifyAll();
        }

        [Fact]
        public async Task GetAll_AmbiguousPersistedRoot_DoesNotExposeBorrowedHostSyntax()
        {
            var svc = new FakeService();
            svc.Store.Add(new RootFolder
            {
                Id = 7,
                Name = "Ambiguous",
                Path = "//server/share/library",
                PathIdentityState = PathIdentityState.Unavailable
            });
            using var db = CreateDb();
            var controller = new RootFoldersController(
                svc,
                _fakeQueue,
                new EfAudiobookFileRepository(db),
                new AudiobookRepository(db),
                new LocalFileSystem());

            var result = await controller.GetAll();

            var ok = Assert.IsType<Microsoft.AspNetCore.Mvc.OkObjectResult>(result);
            var root = Assert.Single(Assert.IsAssignableFrom<List<RootFolderDto>>(ok.Value));
            Assert.Null(root.PathSyntax);
        }

        [Fact]
        public async Task CancelUnmatchedScan_QueuedJob_ReturnsCanceledStatus()
        {
            using var db = CreateDb();
            var queue = new UnmatchedScanQueueService(
                Microsoft.Extensions.Logging.Abstractions.NullLogger<UnmatchedScanQueueService>.Instance,
                new Mock<IFileSystemSemanticsResolver>().Object);
            var jobExternalId = Guid.NewGuid();
            await queue.EnqueueAsync(FileUtils.GetAbsolutePath("cancel-scan-root"), jobExternalId);
            var controller = new RootFoldersController(
                new FakeService(),
                queue,
                new EfAudiobookFileRepository(db),
                new AudiobookRepository(db),
                new LocalFileSystem());

            var result = controller.CancelUnmatchedScan(jobExternalId);

            var ok = Assert.IsType<Microsoft.AspNetCore.Mvc.OkObjectResult>(result);
            Assert.Contains("\"status\":\"Canceled\"", JsonSerializer.Serialize(ok.Value), StringComparison.Ordinal);
            var status = Assert.IsType<Microsoft.AspNetCore.Mvc.OkObjectResult>(controller.GetUnmatchedResults(jobExternalId));
            Assert.Contains("\"status\":\"Canceled\"", JsonSerializer.Serialize(status.Value), StringComparison.Ordinal);
        }

        [Fact]
        public void CancelUnmatchedScan_UnknownJob_AnswersOkCanceled()
        {
            using var db = CreateDb();
            var controller = new RootFoldersController(
                new FakeService(),
                new FakeUnmatchedQueue(),
                new EfAudiobookFileRepository(db),
                new AudiobookRepository(db),
                new LocalFileSystem());

            var jobExternalId = Guid.NewGuid();

            var result = controller.CancelUnmatchedScan(jobExternalId);

            var ok = Assert.IsType<Microsoft.AspNetCore.Mvc.OkObjectResult>(result);
            var answer = JsonSerializer.SerializeToElement(ok.Value);
            Assert.Equal(jobExternalId.ToString(), answer.GetProperty("jobExternalId").GetString());
            Assert.Equal(UnmatchedScanStatus.Canceled, answer.GetProperty("status").GetString());
        }

        // A cancel that got there before its start stands: the start is refused, not run
        [Fact]
        public async Task ScanUnmatched_AfterItsCancelOfAnUnknownJob_IsAConflict()
        {
            var queue = new UnmatchedScanQueueService(
                Microsoft.Extensions.Logging.Abstractions.NullLogger<UnmatchedScanQueueService>.Instance,
                new Mock<IFileSystemSemanticsResolver>().Object);
            var (controller, folder) = ScanControllerOn(queue);
            var jobExternalId = Guid.NewGuid();
            controller.CancelUnmatchedScan(jobExternalId);

            var result = await controller.ScanUnmatched(folder.Id, new UnmatchedScanStartRequest(jobExternalId));

            var conflict = Assert.IsType<Microsoft.AspNetCore.Mvc.ConflictObjectResult>(result);
            var answer = JsonSerializer.SerializeToElement(conflict.Value);
            Assert.Equal("unmatched_scan_job_ended", answer.GetProperty("code").GetString());
            Assert.Equal(UnmatchedScanStatus.Canceled, answer.GetProperty("status").GetString());
            Assert.Equal(jobExternalId.ToString(), answer.GetProperty("jobExternalId").GetString());
            Assert.False(queue.TryFindJob(jobExternalId, out _));
        }

        // The old endpoint never gave a reused id another meaning than a retry, and it cannot say which it is: a
        // start whose id is already known is answered as a resend. A held scan that ended is told how it ended
        [Fact]
        public async Task ScanUnmatched_TheSameIdAgainAfterItsScanEnded_IsToldHowItEnded_NotAConflictOfIds()
        {
            var queue = RealQueue();
            var (controller, folder) = ScanControllerOn(queue);
            var jobExternalId = Guid.NewGuid();
            await controller.ScanUnmatched(folder.Id, new UnmatchedScanStartRequest(jobExternalId));
            Assert.True(queue.TryFindJob(jobExternalId, out var job));
            queue.UpdateJob(job!.Id, UnmatchedScanStatus.Completed, new List<UnmatchedFileResult>());

            var answer = ConflictOf(await controller.ScanUnmatched(folder.Id, new UnmatchedScanStartRequest(jobExternalId)));

            Assert.Equal("unmatched_scan_job_ended", answer.GetProperty("code").GetString());
            Assert.Equal(UnmatchedScanStatus.Completed, answer.GetProperty("status").GetString());
            Assert.Equal(jobExternalId.ToString(), answer.GetProperty("jobExternalId").GetString());
        }

        [Fact]
        public async Task ScanUnmatched_TheSameIdAgainWhileItsScanIsActive_AnswersThatScan()
        {
            var queue = RealQueue();
            var (controller, folder) = ScanControllerOn(queue);
            var jobExternalId = Guid.NewGuid();
            await controller.ScanUnmatched(folder.Id, new UnmatchedScanStartRequest(jobExternalId));

            var answer = AnswerOf(await controller.ScanUnmatched(folder.Id, new UnmatchedScanStartRequest(jobExternalId)));

            Assert.Equal(jobExternalId.ToString(), answer.GetProperty("jobExternalId").GetString());
        }

        [Fact]
        public async Task ScanUnmatched_NonScannableStorage_RejectsBeforeQueuePublication()
        {
            var svc = new FakeService();
            svc.Store.Add(new RootFolder
            {
                Id = 10,
                Name = "Unconfirmed Root",
                Path = FileUtils.GetAbsolutePath("unconfirmed-scan-root")
            });
            using var db = CreateDb();
            var queue = new Mock<IUnmatchedScanQueueService>(MockBehavior.Strict);
            var storageHealthResolver = new Mock<IRootFolderStorageHealthResolver>(MockBehavior.Strict);
            storageHealthResolver
                .Setup(resolver => resolver.ResolveAsync(
                    svc.Store[0],
                    It.IsAny<CancellationToken>()))
                .ReturnsAsync(new RootFolderStorageObservation(
                    RootFolderStorageState.Unconfirmed,
                    RootFolderStorageReason.NoAuthorizedIdentity,
                    "This folder must be confirmed before it can be scanned.",
                    CanConfirmCurrentFolder: true,
                    CanChangePath: true,
                    CanMutateFilesystem: false,
                    ConfirmationToken: "confirmation-token"));
            var controller = new RootFoldersController(
                svc,
                queue.Object,
                new EfAudiobookFileRepository(db),
                new AudiobookRepository(db),
                new LocalFileSystem(),
                storageHealthResolver: storageHealthResolver.Object);

            var result = await controller.ScanUnmatched(10, new UnmatchedScanStartRequest(Guid.NewGuid()));

            var conflict = Assert.IsType<Microsoft.AspNetCore.Mvc.ConflictObjectResult>(result);
            var payload = JsonSerializer.Serialize(conflict.Value);
            Assert.Contains("root_folder_scan_unavailable", payload, StringComparison.Ordinal);
            queue.VerifyNoOtherCalls();
            storageHealthResolver.VerifyAll();
        }

        [Fact]
        public async Task ScanUnmatched_LimitedScanOnlyStorage_EnqueuesScan()
        {
            var svc = new FakeService();
            svc.Store.Add(new RootFolder
            {
                Id = 11,
                Name = "Limited Root",
                Path = FileUtils.GetAbsolutePath("limited-scan-root")
            });
            using var db = CreateDb();
            var queue = new Mock<IUnmatchedScanQueueService>(MockBehavior.Strict);
            var jobExternalId = Guid.NewGuid();
            queue.Setup(service => service.EnqueueAsync(svc.Store[0].Path, jobExternalId, null, true))
                .ReturnsAsync(new UnmatchedScanStartResult(jobExternalId, UnmatchedScanStartOutcome.Started, null));
            var storageHealthResolver = new Mock<IRootFolderStorageHealthResolver>(MockBehavior.Strict);
            storageHealthResolver
                .Setup(resolver => resolver.ResolveAsync(
                    svc.Store[0],
                    It.IsAny<CancellationToken>()))
                .ReturnsAsync(new RootFolderStorageObservation(
                    RootFolderStorageState.Limited,
                    RootFolderStorageReason.IdentityUnsupported,
                    "This storage can be read and scanned, but filesystem mutations are disabled.",
                    CanConfirmCurrentFolder: false,
                    CanChangePath: true,
                    CanMutateFilesystem: false,
                    ConfirmationToken: null));
            var controller = new RootFoldersController(
                svc,
                queue.Object,
                new EfAudiobookFileRepository(db),
                new AudiobookRepository(db),
                new LocalFileSystem(),
                storageHealthResolver: storageHealthResolver.Object);

            var result = await controller.ScanUnmatched(11, new UnmatchedScanStartRequest(jobExternalId));

            var ok = Assert.IsType<Microsoft.AspNetCore.Mvc.OkObjectResult>(result);
            Assert.Contains(jobExternalId.ToString(), JsonSerializer.Serialize(ok.Value), StringComparison.Ordinal);
            queue.VerifyAll();
            storageHealthResolver.VerifyAll();
        }

        [Fact]
        public async Task ScanUnmatched_AnswersTheJobExternalId_NeverTheServersId()
        {
            var queue = new UnmatchedScanQueueService(
                Microsoft.Extensions.Logging.Abstractions.NullLogger<UnmatchedScanQueueService>.Instance,
                new Mock<IFileSystemSemanticsResolver>().Object);
            var (controller, folder) = ScanControllerOn(queue);
            var jobExternalId = Guid.NewGuid();

            var result = await controller.ScanUnmatched(folder.Id, new UnmatchedScanStartRequest(jobExternalId));

            var answer = JsonSerializer.SerializeToElement(
                Assert.IsType<Microsoft.AspNetCore.Mvc.OkObjectResult>(result).Value);
            Assert.Equal(jobExternalId.ToString(), answer.GetProperty("jobExternalId").GetString());
            Assert.True(queue.TryFindJob(jobExternalId, out var job));
            Assert.DoesNotContain(job!.Id.ToString(), answer.GetRawText(), StringComparison.Ordinal);
        }

        // The page knows its job by its UUID only: the status, results and cancel answers give that
        // UUID back, never the server's id
        [Fact]
        public async Task UnmatchedJobAnswers_ByTheJobExternalId_GiveTheUUIDNeverTheServersId()
        {
            using var db = CreateDb();
            var queue = new UnmatchedScanQueueService(
                Microsoft.Extensions.Logging.Abstractions.NullLogger<UnmatchedScanQueueService>.Instance,
                new Mock<IFileSystemSemanticsResolver>().Object);
            var jobExternalId = Guid.NewGuid();
            var jobId = await queue.EnqueueJobIdAsync(FileUtils.GetAbsolutePath("fallback-scan-root"), jobExternalId);
            var controller = new RootFoldersController(
                new FakeService(),
                queue,
                new EfAudiobookFileRepository(db),
                new AudiobookRepository(db),
                new LocalFileSystem());

            var status = JsonSerializer.SerializeToElement(
                Assert.IsType<Microsoft.AspNetCore.Mvc.OkObjectResult>(controller.GetUnmatchedJob(jobExternalId)).Value);
            var results = JsonSerializer.SerializeToElement(
                Assert.IsType<Microsoft.AspNetCore.Mvc.OkObjectResult>(controller.GetUnmatchedResults(jobExternalId)).Value);
            var canceled = JsonSerializer.SerializeToElement(
                Assert.IsType<Microsoft.AspNetCore.Mvc.OkObjectResult>(controller.CancelUnmatchedScan(jobExternalId)).Value);

            foreach (var answer in new[] { status, results, canceled })
            {
                Assert.Equal(jobExternalId.ToString(), answer.GetProperty("jobExternalId").GetString());
                Assert.DoesNotContain(jobId.ToString(), answer.GetRawText(), StringComparison.Ordinal);
            }
            Assert.Equal(UnmatchedScanStatus.Canceled, canceled.GetProperty("status").GetString());
        }

        // The job external id is the start's idempotency key: a start without one is refused
        [Theory]
        [InlineData("no body")]
        [InlineData("no UUID")]
        [InlineData("the empty UUID")]
        public async Task ScanUnmatched_WithoutAJobExternalId_IsABadRequest(string request)
        {
            var (controller, queue, folder) = ScanController();

            var result = await controller.ScanUnmatched(folder.Id, request switch
            {
                "no UUID" => new UnmatchedScanStartRequest(null),
                "the empty UUID" => new UnmatchedScanStartRequest(Guid.Empty),
                _ => null
            });

            Assert.IsType<Microsoft.AspNetCore.Mvc.BadRequestObjectResult>(result);
            queue.VerifyNoOtherCalls();
        }

        [Fact]
        public async Task ScanUnmatched_AJobExternalIdUsedForAnotherFolder_IsAConflict()
        {
            var requested = Guid.NewGuid();
            var (controller, queue, folder) = ScanController();
            queue.Setup(service => service.EnqueueAsync(folder.Path, requested, null, true))
                .ThrowsAsync(new UnmatchedScanJobExternalIdConflictException(requested));

            var result = await controller.ScanUnmatched(folder.Id, new UnmatchedScanStartRequest(requested));

            var conflict = Assert.IsType<Microsoft.AspNetCore.Mvc.ConflictObjectResult>(result);
            Assert.Equal(
                "unmatched_scan_job_external_id_conflict",
                JsonSerializer.SerializeToElement(conflict.Value).GetProperty("code").GetString());
        }

        // Its own message: a reused id of the same folder is not an id of another folder
        [Fact]
        public async Task ScanUnmatched_AnIdThatLedToAScanThatEnded_SaysSo_NotThatItBelongsToAnotherFolder()
        {
            var requested = Guid.NewGuid();
            var (controller, queue, folder) = ScanController();
            queue.Setup(service => service.EnqueueAsync(folder.Path, requested, null, true))
                .ThrowsAsync(new UnmatchedScanJobIdReusedException(requested));

            var result = await controller.ScanUnmatched(folder.Id, new UnmatchedScanStartRequest(requested));

            var conflict = JsonSerializer.SerializeToElement(Assert.IsType<Microsoft.AspNetCore.Mvc.ConflictObjectResult>(result).Value);
            Assert.DoesNotContain("another root folder", conflict.GetProperty("message").GetString());
            Assert.Contains("ended", conflict.GetProperty("message").GetString());
        }

        private static UnmatchedScanQueueService RealQueue(TimeProvider? clock = null) =>
            new(
                Microsoft.Extensions.Logging.Abstractions.NullLogger<UnmatchedScanQueueService>.Instance,
                new Mock<IFileSystemSemanticsResolver>().Object,
                clock);

        private static JsonElement AnswerOf(Microsoft.AspNetCore.Mvc.IActionResult result) =>
            JsonSerializer.SerializeToElement(Assert.IsType<Microsoft.AspNetCore.Mvc.OkObjectResult>(result).Value);

        private static JsonElement ConflictOf(Microsoft.AspNetCore.Mvc.IActionResult result) =>
            JsonSerializer.SerializeToElement(Assert.IsType<Microsoft.AspNetCore.Mvc.ConflictObjectResult>(result).Value);

        [Fact]
        public async Task ScanUnmatched_NoOtherJobIsActive_AnswersStartedWithoutABlocker()
        {
            var (controller, folder) = ScanControllerOn(RealQueue());
            var jobExternalId = Guid.NewGuid();

            var answer = AnswerOf(await controller.ScanUnmatched(folder.Id, new UnmatchedScanStartRequest(jobExternalId)));

            Assert.Equal(jobExternalId.ToString(), answer.GetProperty("jobExternalId").GetString());
            Assert.Equal("started", answer.GetProperty("outcome").GetString());
            Assert.False(answer.TryGetProperty("blockedBy", out _));
        }

        [Fact]
        public async Task ScanUnmatched_AnotherFolderIsActive_AnswersQueuedWithWhatBlocksIt()
        {
            var clock = new MovableClock();
            var queue = RealQueue(clock);
            var otherFolder = FileUtils.GetAbsolutePath("other-scan-root");
            await queue.EnqueueAsync(otherFolder, Guid.NewGuid());
            var startedAt = clock.GetUtcNow().UtcDateTime;
            var (controller, folder) = ScanControllerOn(queue);

            var answer = AnswerOf(await controller.ScanUnmatched(folder.Id, new UnmatchedScanStartRequest(Guid.NewGuid())));

            Assert.Equal("queued", answer.GetProperty("outcome").GetString());
            var blockedBy = answer.GetProperty("blockedBy");
            Assert.Equal(otherFolder, blockedBy.GetProperty("rootFolderPath").GetString());
            Assert.Equal(startedAt, blockedBy.GetProperty("startedAt").GetDateTime());
        }

        [Fact]
        public async Task ScanUnmatched_TheFolderIsScannedUnderAnotherId_AnswersJoinedWithThatScanAsTheBlocker()
        {
            var queue = RealQueue();
            var (controller, folder) = ScanControllerOn(queue);
            var running = Guid.NewGuid();
            await controller.ScanUnmatched(folder.Id, new UnmatchedScanStartRequest(running));

            var answer = AnswerOf(await controller.ScanUnmatched(folder.Id, new UnmatchedScanStartRequest(Guid.NewGuid())));

            Assert.Equal(running.ToString(), answer.GetProperty("jobExternalId").GetString());
            Assert.Equal("joined", answer.GetProperty("outcome").GetString());
            Assert.Equal(folder.Path, answer.GetProperty("blockedBy").GetProperty("rootFolderPath").GetString());
        }

        [Fact]
        public async Task ScanUnmatched_TheIdOfAReplacedJob_IsAConflictNamingWhatReplacedIt()
        {
            var queue = RealQueue();
            var (controller, folder) = ScanControllerOn(queue);
            var older = Guid.NewGuid();
            var newer = Guid.NewGuid();
            foreach (var id in new[] { older, newer })
            {
                await controller.ScanUnmatched(folder.Id, new UnmatchedScanStartRequest(id));
                Assert.True(queue.TryFindJob(id, out var job));
                queue.UpdateJob(job!.Id, UnmatchedScanStatus.Completed, new List<UnmatchedFileResult>());
            }

            var answer = ConflictOf(await controller.ScanUnmatched(folder.Id, new UnmatchedScanStartRequest(older)));

            Assert.Equal("unmatched_scan_job_ended", answer.GetProperty("code").GetString());
            Assert.Equal(older.ToString(), answer.GetProperty("jobExternalId").GetString());
            Assert.Equal(UnmatchedScanStatus.Replaced, answer.GetProperty("status").GetString());
            Assert.Equal(newer.ToString(), answer.GetProperty("replacedBy").GetString());
            Assert.False(answer.TryGetProperty("errorReason", out _));
            Assert.False(string.IsNullOrWhiteSpace(answer.GetProperty("message").GetString()));
        }

        [Fact]
        public async Task GetUnmatchedJob_AQueuedJobBehindAnother_NamesWhatBlocksIt_AndARunningOneDoesNot()
        {
            using var db = CreateDb();
            var queue = RealQueue();
            var firstId = Guid.NewGuid();
            var secondId = Guid.NewGuid();
            var firstFolder = FileUtils.GetAbsolutePath("first-scan-root");
            await queue.EnqueueAsync(firstFolder, firstId);
            await queue.EnqueueAsync(FileUtils.GetAbsolutePath("second-scan-root"), secondId);
            var controller = new RootFoldersController(new FakeService(), queue, new EfAudiobookFileRepository(db), new AudiobookRepository(db), new LocalFileSystem());

            var behind = AnswerOf(controller.GetUnmatchedJob(secondId));
            var first = AnswerOf(controller.GetUnmatchedJob(firstId));

            Assert.Equal(UnmatchedScanStatus.Queued, behind.GetProperty("status").GetString());
            Assert.Equal(firstFolder, behind.GetProperty("blockedBy").GetProperty("rootFolderPath").GetString());
            Assert.False(first.TryGetProperty("blockedBy", out _));
        }

        [Theory]
        [InlineData(UnmatchedScanFailureReason.FolderChanged, UnmatchedScanFailureReason.FolderChanged)]
        // A failure held without a reason is still one the page can explain, as in the results answer
        [InlineData(null, UnmatchedScanFailureReason.ScanFailed)]
        public async Task GetUnmatchedJob_AHeldFailedJob_GivesItsReason_AsTheRecordOfItDoes(string? failure, string expectedReason)
        {
            using var db = CreateDb();
            var queue = RealQueue();
            var jobExternalId = Guid.NewGuid();
            await queue.EnqueueAsync(FileUtils.GetAbsolutePath("failing-scan-root"), jobExternalId);
            Assert.True(queue.TryFindJob(jobExternalId, out var job));
            queue.UpdateJob(job!.Id, UnmatchedScanStatus.Failed, error: "internal", errorReason: failure);
            var controller = new RootFoldersController(new FakeService(), queue, new EfAudiobookFileRepository(db), new AudiobookRepository(db), new LocalFileSystem());

            var answer = AnswerOf(controller.GetUnmatchedJob(jobExternalId));

            Assert.Equal(UnmatchedScanStatus.Failed, answer.GetProperty("status").GetString());
            Assert.Equal(expectedReason, answer.GetProperty("errorReason").GetString());
        }

        [Fact]
        public async Task GetUnmatchedJob_AHeldJobThatDidNotFail_HasNoReason()
        {
            using var db = CreateDb();
            var queue = RealQueue();
            var jobExternalId = Guid.NewGuid();
            await queue.EnqueueAsync(FileUtils.GetAbsolutePath("fine-scan-root"), jobExternalId);
            var controller = new RootFoldersController(new FakeService(), queue, new EfAudiobookFileRepository(db), new AudiobookRepository(db), new LocalFileSystem());

            Assert.False(AnswerOf(controller.GetUnmatchedJob(jobExternalId)).TryGetProperty("errorReason", out _));
        }

        [Theory]
        [InlineData("status")]
        [InlineData("results")]
        public void UnmatchedJobAnswers_AnIdWithARecord_GiveItsStatusAndWhatItNames(string endpoint)
        {
            using var db = CreateDb();
            var queue = RealQueue();
            var jobExternalId = Guid.NewGuid();
            queue.Fail(jobExternalId, UnmatchedScanFailureReason.StartUnanswered);
            var controller = new RootFoldersController(new FakeService(), queue, new EfAudiobookFileRepository(db), new AudiobookRepository(db), new LocalFileSystem());

            var answer = AnswerOf(endpoint == "status"
                ? controller.GetUnmatchedJob(jobExternalId)
                : controller.GetUnmatchedResults(jobExternalId));

            Assert.Equal(jobExternalId.ToString(), answer.GetProperty("jobExternalId").GetString());
            Assert.Equal(UnmatchedScanStatus.Failed, answer.GetProperty("status").GetString());
            Assert.Equal(UnmatchedScanFailureReason.StartUnanswered, answer.GetProperty("errorReason").GetString());
            Assert.False(answer.TryGetProperty("replacedBy", out _));
            if (endpoint == "results") Assert.Empty(answer.GetProperty("items").EnumerateArray());
        }

        [Theory]
        [InlineData("status")]
        [InlineData("results")]
        public void UnmatchedJobAnswers_AnIdTheServerNeverHeard_Are404(string endpoint)
        {
            using var db = CreateDb();
            var controller = new RootFoldersController(new FakeService(), RealQueue(), new EfAudiobookFileRepository(db), new AudiobookRepository(db), new LocalFileSystem());

            var result = endpoint == "status"
                ? controller.GetUnmatchedJob(Guid.NewGuid())
                : controller.GetUnmatchedResults(Guid.NewGuid());

            Assert.IsType<Microsoft.AspNetCore.Mvc.NotFoundObjectResult>(result);
        }

        [Fact]
        public async Task CancelUnmatchedScan_AnIdWithARecord_AnswersTheRecordsStatus()
        {
            using var db = CreateDb();
            var queue = RealQueue();
            var (_, folder) = ScanControllerOn(queue);
            var older = await CompleteOnAsync(queue, folder.Path);
            await CompleteOnAsync(queue, folder.Path);
            var controller = new RootFoldersController(new FakeService(), queue, new EfAudiobookFileRepository(db), new AudiobookRepository(db), new LocalFileSystem());

            var answer = AnswerOf(controller.CancelUnmatchedScan(older));

            Assert.Equal(UnmatchedScanStatus.Replaced, answer.GetProperty("status").GetString());
        }

        private static async Task<Guid> CompleteOnAsync(UnmatchedScanQueueService queue, string path)
        {
            var jobExternalId = (await queue.EnqueueAsync(path, Guid.NewGuid())).JobExternalId;
            Assert.True(queue.TryFindJob(jobExternalId, out var job));
            queue.UpdateJob(job!.Id, UnmatchedScanStatus.Completed, new List<UnmatchedFileResult>());
            return jobExternalId;
        }

        [Fact]
        public async Task FailUnmatchedScan_AHeldJob_AnswersFailedAndTheJobFailsWithTheReason()
        {
            using var db = CreateDb();
            var queue = RealQueue();
            var jobExternalId = (await queue.EnqueueAsync(FileUtils.GetAbsolutePath("fail-scan-root"), Guid.NewGuid())).JobExternalId;
            var controller = new RootFoldersController(new FakeService(), queue, new EfAudiobookFileRepository(db), new AudiobookRepository(db), new LocalFileSystem());

            var answer = AnswerOf(controller.FailUnmatchedScan(jobExternalId, new UnmatchedScanFailRequest("start-unanswered")));

            Assert.Equal(jobExternalId.ToString(), answer.GetProperty("jobExternalId").GetString());
            Assert.Equal(UnmatchedScanStatus.Failed, answer.GetProperty("status").GetString());
            Assert.True(queue.TryFindJob(jobExternalId, out var job));
            Assert.Equal(UnmatchedScanFailureReason.StartUnanswered, job!.Snapshot().ErrorReason);
        }

        // The server logs hold nothing about a start nobody answered: the text sent with the results says
        // what happened, as the page's own description of that reason does
        [Fact]
        public async Task GetUnmatchedResults_AJobTheStartOfWhichWasNeverAnswered_SaysSoInsteadOfPointingToTheLogs()
        {
            using var db = CreateDb();
            var queue = RealQueue();
            var jobExternalId = (await queue.EnqueueAsync(FileUtils.GetAbsolutePath("unanswered-text-root"), Guid.NewGuid())).JobExternalId;
            queue.Fail(jobExternalId, UnmatchedScanFailureReason.StartUnanswered);
            var controller = new RootFoldersController(new FakeService(), queue, new EfAudiobookFileRepository(db), new AudiobookRepository(db), new LocalFileSystem());

            var answer = AnswerOf(controller.GetUnmatchedResults(jobExternalId));

            var error = answer.GetProperty("error").GetString();
            Assert.Contains("did not answer the start", error);
            Assert.DoesNotContain("server logs", error);
        }

        // This endpoint has no browser behind it: it can fail a scan no browser started, never a participant's
        [Fact]
        public async Task FailUnmatchedScan_AScanABrowserStarted_Is403NotAParticipant_AndTheScanKeepsGoing()
        {
            using var db = CreateDb();
            var queue = RealQueue();
            var jobExternalId = (await queue.EnqueueAsync(
                FileUtils.GetAbsolutePath("fail-participant-root"),
                Guid.NewGuid(),
                new Listenarr.Application.Realtime.JobEvents.JobEventOrigin("browser-1", "session-1"))).JobExternalId;
            var controller = new RootFoldersController(new FakeService(), queue, new EfAudiobookFileRepository(db), new AudiobookRepository(db), new LocalFileSystem());

            var result = Assert.IsType<Microsoft.AspNetCore.Mvc.ObjectResult>(
                controller.FailUnmatchedScan(jobExternalId, new UnmatchedScanFailRequest("start-unanswered")));

            Assert.Equal(403, result.StatusCode);
            Assert.Equal("not_a_participant", JsonSerializer.SerializeToElement(result.Value).GetProperty("code").GetString());
            Assert.True(queue.TryFindJob(jobExternalId, out var job));
            Assert.Equal(UnmatchedScanStatus.Queued, job!.Snapshot().Status);
        }

        [Fact]
        public async Task FailUnmatchedScan_AnIdTheServerNeverHeard_AnswersFailedAndItsLaterStartIsAConflict()
        {
            var queue = RealQueue();
            var (controller, folder) = ScanControllerOn(queue);
            var jobExternalId = Guid.NewGuid();

            var answer = AnswerOf(controller.FailUnmatchedScan(jobExternalId, new UnmatchedScanFailRequest("start-unanswered")));
            var start = ConflictOf(await controller.ScanUnmatched(folder.Id, new UnmatchedScanStartRequest(jobExternalId)));

            Assert.Equal(UnmatchedScanStatus.Failed, answer.GetProperty("status").GetString());
            Assert.Equal("unmatched_scan_job_ended", start.GetProperty("code").GetString());
            Assert.Equal(UnmatchedScanStatus.Failed, start.GetProperty("status").GetString());
            Assert.Equal(UnmatchedScanFailureReason.StartUnanswered, start.GetProperty("errorReason").GetString());
            Assert.False(queue.TryFindJob(jobExternalId, out _));
        }

        [Theory]
        [InlineData("no body")]
        [InlineData("no reason")]
        [InlineData("an unknown reason")]
        [InlineData("a reason of the server's own")]
        public void FailUnmatchedScan_WithoutAReasonAPageMaySend_IsABadRequestAndFailsNothing(string request)
        {
            using var db = CreateDb();
            var queue = new Mock<IUnmatchedScanQueueService>(MockBehavior.Strict);
            var controller = new RootFoldersController(new FakeService(), queue.Object, new EfAudiobookFileRepository(db), new AudiobookRepository(db), new LocalFileSystem());

            var result = controller.FailUnmatchedScan(Guid.NewGuid(), request switch
            {
                "no reason" => new UnmatchedScanFailRequest(null),
                "an unknown reason" => new UnmatchedScanFailRequest("because"),
                "a reason of the server's own" => new UnmatchedScanFailRequest(UnmatchedScanFailureReason.ScanFailed),
                _ => null
            });

            var bad = Assert.IsType<Microsoft.AspNetCore.Mvc.BadRequestObjectResult>(result);
            Assert.Equal(
                "unmatched_scan_fail_reason_invalid",
                JsonSerializer.SerializeToElement(bad.Value).GetProperty("code").GetString());
            queue.VerifyNoOtherCalls();
        }

        private (RootFoldersController Controller, Mock<IUnmatchedScanQueueService> Queue, RootFolder Folder) ScanController()
        {
            var queue = new Mock<IUnmatchedScanQueueService>(MockBehavior.Strict);
            var (controller, folder) = ScanControllerOn(queue.Object);
            return (controller, queue, folder);
        }

        private (RootFoldersController Controller, RootFolder Folder) ScanControllerOn(IUnmatchedScanQueueService queue)
        {
            var svc = new FakeService();
            var folder = new RootFolder { Id = 12, Name = "Import", Path = FileUtils.GetAbsolutePath("job-id-scan-root") };
            svc.Store.Add(folder);
            var db = CreateDb();
            var storageHealthResolver = new Mock<IRootFolderStorageHealthResolver>();
            storageHealthResolver
                .Setup(resolver => resolver.ResolveAsync(folder, It.IsAny<CancellationToken>()))
                .ReturnsAsync(new RootFolderStorageObservation(
                    RootFolderStorageState.Limited,
                    RootFolderStorageReason.IdentityUnsupported,
                    "This storage can be read and scanned, but filesystem mutations are disabled.",
                    CanConfirmCurrentFolder: false,
                    CanChangePath: true,
                    CanMutateFilesystem: false,
                    ConfirmationToken: null));
            var controller = new RootFoldersController(
                svc,
                queue,
                new EfAudiobookFileRepository(db),
                new AudiobookRepository(db),
                new LocalFileSystem(),
                storageHealthResolver: storageHealthResolver.Object);
            return (controller, folder);
        }

        // A start of a folder already queued or scanned under another external id joins that scan: the
        // answer names it, for the page to follow; the same start sent again is still its own job
        [Theory]
        [InlineData(UnmatchedScanStatus.Queued)]
        [InlineData(UnmatchedScanStatus.Processing)]
        public async Task ScanUnmatched_AFolderAlreadyScanned_JoinsThatScan(string runningStatus)
        {
            var queue = new UnmatchedScanQueueService(
                Microsoft.Extensions.Logging.Abstractions.NullLogger<UnmatchedScanQueueService>.Instance,
                new Mock<IFileSystemSemanticsResolver>().Object);
            var (controller, folder) = ScanControllerOn(queue);
            var runningExternalId = Guid.NewGuid();
            await controller.ScanUnmatched(folder.Id, new UnmatchedScanStartRequest(runningExternalId));
            Assert.True(queue.TryFindJob(runningExternalId, out var runningJob));
            if (runningStatus == UnmatchedScanStatus.Processing) queue.UpdateJob(runningJob!.Id, UnmatchedScanStatus.Processing);

            var joined = await controller.ScanUnmatched(folder.Id, new UnmatchedScanStartRequest(Guid.NewGuid()));
            var sentAgain = await controller.ScanUnmatched(folder.Id, new UnmatchedScanStartRequest(runningExternalId));

            foreach (var answer in new[] { joined, sentAgain })
            {
                var answered = JsonSerializer.SerializeToElement(
                    Assert.IsType<Microsoft.AspNetCore.Mvc.OkObjectResult>(answer).Value);
                Assert.Equal(runningExternalId.ToString(), answered.GetProperty("jobExternalId").GetString());
            }
        }

        [Fact]
        public void GetUnmatchedResults_ReturnsEnqueuedAndCompletedTimestamps()
        {
            var queue = new FakeUnmatchedQueue
            {
                LastJob = new UnmatchedScanJob
                {
                    JobExternalId = Guid.NewGuid(),
                    Id = Guid.NewGuid(),
                    RootFolderPath = "/library",
                    Status = UnmatchedScanStatus.Completed,
                    EnqueuedAt = new DateTime(2026, 1, 2, 3, 4, 5, DateTimeKind.Utc),
                    CompletedAt = new DateTime(2026, 1, 2, 3, 6, 7, DateTimeKind.Utc),
                    Results = []
                }
            };
            using var db = CreateDb();
            var controller = new RootFoldersController(
                new FakeService(),
                queue,
                new EfAudiobookFileRepository(db),
                new AudiobookRepository(db),
                new LocalFileSystem());

            var result = controller.GetUnmatchedResults(queue.LastJob.JobExternalId);

            var ok = Assert.IsType<Microsoft.AspNetCore.Mvc.OkObjectResult>(result);
            var json = JsonSerializer.Serialize(ok.Value);
            Assert.Contains("\"enqueuedAt\":", json, StringComparison.Ordinal);
            Assert.Contains("\"completedAt\":", json, StringComparison.Ordinal);
            Assert.Contains("2026-01-02T03:04:05", json, StringComparison.Ordinal);
            Assert.Contains("2026-01-02T03:06:07", json, StringComparison.Ordinal);
        }

        // The page marks a scan's results gone when the job is removed, without asking: the answer
        // says when (a time; a browser whose clock is off is the user's problem)
        [Theory]
        [InlineData("results")]
        [InlineData("status")]
        public void UnmatchedJobAnswers_SayWhenTheJobIsRemoved(string endpoint)
        {
            var queue = new FakeUnmatchedQueue
            {
                LastJob = new UnmatchedScanJob
                {
                    JobExternalId = Guid.NewGuid(),
                    Id = Guid.NewGuid(),
                    RootFolderPath = "/library",
                    Status = UnmatchedScanStatus.Processing
                }
            };
            using var db = CreateDb();
            var controller = new RootFoldersController(
                new FakeService(),
                queue,
                new EfAudiobookFileRepository(db),
                new AudiobookRepository(db),
                new LocalFileSystem());
            JsonElement Answer()
            {
                var result = endpoint == "results"
                    ? controller.GetUnmatchedResults(queue.LastJob.JobExternalId)
                    : controller.GetUnmatchedJob(queue.LastJob.JobExternalId);
                return JsonSerializer.SerializeToElement(
                    Assert.IsType<Microsoft.AspNetCore.Mvc.OkObjectResult>(result).Value);
            }

            Assert.Equal(JsonValueKind.Null, Answer().GetProperty("expiresAt").ValueKind);

            queue.LastJob.Status = UnmatchedScanStatus.Completed;
            queue.LastJob.CompletedAt = new DateTime(2026, 1, 2, 3, 4, 5, DateTimeKind.Utc);

            Assert.Equal(
                new DateTime(2026, 1, 2, 4, 4, 5, DateTimeKind.Utc),
                Answer().GetProperty("expiresAt").GetDateTime());
            Assert.False(Answer().TryGetProperty("expiresInSeconds", out _));
        }

        [Fact]
        public async Task GetUnmatchedResults_NeverAnswersWithHalfAnUpdate()
        {
            var queue = new FakeUnmatchedQueue
            {
                LastJob = new UnmatchedScanJob { Id = Guid.NewGuid(), JobExternalId = Guid.NewGuid(), RootFolderPath = "/library", Status = UnmatchedScanStatus.Processing }
            };
            using var db = CreateDb();
            var controller = new RootFoldersController(
                new FakeService(),
                queue,
                new EfAudiobookFileRepository(db),
                new AudiobookRepository(db),
                new LocalFileSystem());
            var job = queue.LastJob;
            using var update = new HalfDoneUpdate(job, () =>
                job.Results = [new UnmatchedFileResult { FullPath = "/library/book.m4b" }]);
            await update.Started;

            // Whether the read waits for the update is pinned where the lock is (the queue's Snapshot
            // test); here the answer is only checked to be whole
            var answer = Task.Run(() => controller.GetUnmatchedResults(job.JobExternalId));
            await update.FinishAsync();

            var ok = Assert.IsType<Microsoft.AspNetCore.Mvc.OkObjectResult>(await answer.WaitAsync(TimeSpan.FromSeconds(5)));
            var payload = JsonSerializer.SerializeToElement(ok.Value);
            Assert.Equal(UnmatchedScanStatus.Completed, payload.GetProperty("status").GetString());
            Assert.Equal(1, payload.GetProperty("items").GetArrayLength());
        }

        [Fact]
        public void GetUnmatchedResults_RedactsInternalFailureDetails()
        {
            var queue = new FakeUnmatchedQueue
            {
                LastJob = new UnmatchedScanJob
                {
                    JobExternalId = Guid.NewGuid(),
                    Id = Guid.NewGuid(),
                    RootFolderPath = "C:\\private\\library",
                    Status = UnmatchedScanStatus.Failed,
                    Error = "C:\\private\\library failed with worker secret",
                    Warnings = ["One path could not be read and was skipped."],
                    Results =
                    [
                        new UnmatchedFileResult
                        {
                            FullPath = "C:\\private\\library\\book.m4b",
                            RelativePath = "book.m4b"
                        }
                    ]
                }
            };
            using var db = CreateDb();
            var controller = new RootFoldersController(
                new FakeService(),
                queue,
                new EfAudiobookFileRepository(db),
                new AudiobookRepository(db),
                new LocalFileSystem());

            var result = controller.GetUnmatchedResults(queue.LastJob.JobExternalId);

            var ok = Assert.IsType<Microsoft.AspNetCore.Mvc.OkObjectResult>(result);
            var json = JsonSerializer.Serialize(ok.Value);
            Assert.Contains("The unmatched scan failed", json, StringComparison.Ordinal);
            Assert.Contains("book.m4b", json, StringComparison.Ordinal);
            Assert.Contains("One path could not be read and was skipped.", json, StringComparison.Ordinal);
            Assert.DoesNotContain("worker secret", json, StringComparison.OrdinalIgnoreCase);
        }

        [Fact]
        public void GetUnmatchedJob_GivesTheStatusWithoutTheResults()
        {
            var queue = new FakeUnmatchedQueue
            {
                LastJob = new UnmatchedScanJob
                {
                    JobExternalId = Guid.NewGuid(),
                    Id = Guid.NewGuid(),
                    RootFolderPath = "/library",
                    Status = UnmatchedScanStatus.Completed,
                    Results = [new UnmatchedFileResult { FullPath = "/library/book.m4b" }]
                }
            };
            using var db = CreateDb();
            var controller = new RootFoldersController(
                new FakeService(),
                queue,
                new EfAudiobookFileRepository(db),
                new AudiobookRepository(db),
                new LocalFileSystem());

            var found = Assert.IsType<Microsoft.AspNetCore.Mvc.OkObjectResult>(
                controller.GetUnmatchedJob(queue.LastJob.JobExternalId));
            var payload = JsonSerializer.SerializeToElement(found.Value);
            Assert.Equal(queue.LastJob.JobExternalId.ToString(), payload.GetProperty("jobExternalId").GetString());
            Assert.Equal(UnmatchedScanStatus.Completed, payload.GetProperty("status").GetString());
            Assert.False(payload.TryGetProperty("items", out _));

            Assert.IsType<Microsoft.AspNetCore.Mvc.NotFoundObjectResult>(
                controller.GetUnmatchedJob(Guid.NewGuid()));
        }

        [Theory]
        [InlineData(UnmatchedScanStatus.Failed, "folder-changed", "folder-changed")]
        // A failure recorded without a reason is still a failure the page can explain
        [InlineData(UnmatchedScanStatus.Failed, null, "scan-failed")]
        [InlineData(UnmatchedScanStatus.Completed, null, null)]
        [InlineData(UnmatchedScanStatus.Canceled, null, null)]
        public void GetUnmatchedResults_ReturnsThePublicFailureReason(
            string status,
            string? reason,
            string? expected)
        {
            var queue = new FakeUnmatchedQueue
            {
                LastJob = new UnmatchedScanJob
                {
                    JobExternalId = Guid.NewGuid(),
                    Id = Guid.NewGuid(),
                    RootFolderPath = "/library",
                    Status = status,
                    Error = status == UnmatchedScanStatus.Failed ? "/library: worker secret" : null,
                    ErrorReason = reason,
                    Results = []
                }
            };
            using var db = CreateDb();
            var controller = new RootFoldersController(
                new FakeService(),
                queue,
                new EfAudiobookFileRepository(db),
                new AudiobookRepository(db),
                new LocalFileSystem());

            var result = controller.GetUnmatchedResults(queue.LastJob.JobExternalId);

            var ok = Assert.IsType<Microsoft.AspNetCore.Mvc.OkObjectResult>(result);
            var payload = JsonSerializer.SerializeToElement(ok.Value);
            var errorReason = payload.GetProperty("errorReason");
            if (expected == null)
                Assert.Equal(JsonValueKind.Null, errorReason.ValueKind);
            else
                Assert.Equal(expected, errorReason.GetString());
        }

        [Fact]
        public void OpenApi_PreservesLegacyPutRouteAndTimestampContract()
        {
            using var factory = new Listenarr.Tests.Mocks.Hosting.ListenarrWebApplicationFactory();
            var swaggerDocument = factory.Services
                .GetRequiredService<ISwaggerProvider>()
                .GetSwagger("v1");
            using var textWriter = new StringWriter();
            var writer = new OpenApiJsonWriter(textWriter);
            swaggerDocument.SerializeAs(OpenApiSpecVersion.OpenApi3_0, writer);
            using var document = JsonDocument.Parse(textWriter.ToString());
            var root = document.RootElement;
            var rootFolderPath = root
                .GetProperty("paths")
                .GetProperty("/api/v1/rootfolders/{id}");
            var put = rootFolderPath.GetProperty("put");
            var requestSchemaReference = put
                .GetProperty("requestBody")
                .GetProperty("content")
                .GetProperty("application/json")
                .GetProperty("schema")
                .GetProperty("$ref")
                .GetString();
            const string schemaReferencePrefix = "#/components/schemas/";
            Assert.NotNull(requestSchemaReference);
            Assert.StartsWith(schemaReferencePrefix, requestSchemaReference, StringComparison.Ordinal);
            var schemaName = requestSchemaReference[schemaReferencePrefix.Length..];
            Assert.EndsWith(
                $".{nameof(RootFolder)}",
                schemaName,
                StringComparison.Ordinal);

            var schema = root
                .GetProperty("components")
                .GetProperty("schemas")
                .GetProperty(schemaName);
            var properties = schema.GetProperty("properties");
            var createdAt = properties.GetProperty("createdAt");
            Assert.Equal("string", createdAt.GetProperty("type").GetString());
            Assert.Equal("date-time", createdAt.GetProperty("format").GetString());
            Assert.False(
                createdAt.TryGetProperty("nullable", out var createdAtNullable)
                && createdAtNullable.GetBoolean());

            var updatedAt = properties.GetProperty("updatedAt");
            Assert.Equal("string", updatedAt.GetProperty("type").GetString());
            Assert.Equal("date-time", updatedAt.GetProperty("format").GetString());
            Assert.True(updatedAt.GetProperty("nullable").GetBoolean());

            var createRequestSchemaReference = root
                .GetProperty("paths")
                .GetProperty("/api/v1/rootfolders")
                .GetProperty("post")
                .GetProperty("requestBody")
                .GetProperty("content")
                .GetProperty("application/json")
                .GetProperty("schema")
                .GetProperty("$ref")
                .GetString();
            Assert.Equal(requestSchemaReference, createRequestSchemaReference);
        }

        [Theory]
        [InlineData("\"mode\":\"999\",\"targetCaseSensitivityMode\":\"Auto\"")]
        [InlineData("\"mode\":\"relocate\",\"targetCaseSensitivityMode\":999")]
        public async Task HttpPipeline_RejectsMalformedRelocationEnumsBeforeServiceAccess(
            string enumProperties)
        {
            using var factory = new Listenarr.Tests.Mocks.Hosting.ListenarrWebApplicationFactory();
            using var client = factory.CreateClient();
            var csrfToken = await GetAntiforgeryTokenAsync(client);
            using var request = new HttpRequestMessage(
                HttpMethod.Post,
                "/api/v1/rootfolders/1/path-changes")
            {
                Content = new StringContent(
                    $$"""
                    {
                      "targetPath": "C:\\library\\target",
                      {{enumProperties}},
                      "deleteEmptySource": false,
                      "desiredName": "Root",
                      "desiredIsDefault": false,
                      "expectedCurrentPath": "C:\\library\\source"
                    }
                    """,
                    Encoding.UTF8,
                    "application/json")
            };
            request.Headers.Add("X-XSRF-TOKEN", csrfToken);

            using var response = await client.SendAsync(request);

            Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
            var body = await response.Content.ReadAsStringAsync();
            Assert.Contains("case sensitivity", body, StringComparison.OrdinalIgnoreCase);
        }

        [Fact]
        public void Update_IsExposedAsLegacyPutAction()
        {
            var method = typeof(AppRootFoldersController).GetMethod(nameof(AppRootFoldersController.Update));

            Assert.NotNull(method);
            var put = Assert.Single(method.GetCustomAttributes(typeof(Microsoft.AspNetCore.Mvc.HttpPutAttribute), inherit: true));
            Assert.Equal("{id}", ((Microsoft.AspNetCore.Mvc.HttpPutAttribute)put).Template);
            Assert.Empty(method.GetCustomAttributes(typeof(Microsoft.AspNetCore.Mvc.NonActionAttribute), inherit: true));
        }

        [Fact]
        public async Task Get_NotFound_Returns404()
        {
            var svc = new FakeService();
            var _db = CreateDb();
            var controller = new RootFoldersController(svc, _fakeQueue, new EfAudiobookFileRepository(_db), new AudiobookRepository(_db), new LocalFileSystem());

            var res = await controller.Get(123);
            var notFound = Assert.IsType<Microsoft.AspNetCore.Mvc.NotFoundObjectResult>(res);
            Assert.Contains("not found", notFound.Value.ToString(), StringComparison.OrdinalIgnoreCase);
        }

        [Fact]
        public async Task Create_LegacyRootFolderBody_IgnoresClientManagedIdentityAndTimestamps()
        {
            var svc = new FakeService();
            var db = CreateDb();
            var controller = new RootFoldersController(
                svc,
                _fakeQueue,
                new EfAudiobookFileRepository(db),
                new AudiobookRepository(db),
                new LocalFileSystem());
            var clientCreatedAt = new DateTime(2001, 1, 1, 0, 0, 0, DateTimeKind.Utc);
            var clientUpdatedAt = clientCreatedAt.AddDays(1);

            var result = await controller.Create(new RootFolder
            {
                Id = 999,
                Name = "Legacy Create",
                Path = FileUtils.GetAbsolutePath("legacy-create"),
                IsDefault = true,
                CreatedAt = clientCreatedAt,
                UpdatedAt = clientUpdatedAt
            });

            var created = Assert.IsType<Microsoft.AspNetCore.Mvc.CreatedAtActionResult>(result);
            var payload = Assert.IsType<RootFolderDto>(created.Value);
            Assert.Equal(1, payload.Id);
            Assert.NotEqual(clientCreatedAt, payload.CreatedAt);
            Assert.Null(payload.UpdatedAt);
            Assert.True(payload.IsDefault);
        }

        [Fact]
        public async Task Create_DuplicatePath_ReturnsConflict()
        {
            var svc = new FakeService();
            svc.Store.Add(new RootFolder { Id = 1, Name = "R1", Path = FileUtils.GetAbsolutePath("dup") });
            var _db = CreateDb();
            var controller = new RootFoldersController(svc, _fakeQueue, new EfAudiobookFileRepository(_db), new AudiobookRepository(_db), new LocalFileSystem());

            var req = new RootFolder
            {
                Name = "New",
                Path = FileUtils.GetAbsolutePath("dup"),
                IsDefault = false,
                CaseSensitivityMode = FileSystemCaseSensitivityMode.Auto
            };
            var res = await controller.Create(req);

            var conflict = Assert.IsType<Microsoft.AspNetCore.Mvc.ConflictObjectResult>(res);
            Assert.Contains("conflicts", conflict.Value.ToString(), StringComparison.OrdinalIgnoreCase);
        }

        [Fact]
        public async Task Create_InternalValidationReason_IsRedacted()
        {
            const string secret = "C:\\private\\identity-secret";
            var svc = new FakeService
            {
                CreateException = new InvalidOperationException(
                    $"Filesystem identity resolution failed at {secret}")
            };
            using var db = CreateDb();
            var controller = new RootFoldersController(
                svc,
                _fakeQueue,
                new EfAudiobookFileRepository(db),
                new AudiobookRepository(db),
                new LocalFileSystem());

            var result = await controller.Create(new RootFolder
            {
                Name = "Secret Root",
                Path = FileUtils.GetAbsolutePath("secret-root")
            });

            var conflict = Assert.IsType<Microsoft.AspNetCore.Mvc.ConflictObjectResult>(result);
            var json = JsonSerializer.Serialize(conflict.Value);
            Assert.Contains("conflicts with existing configuration", json, StringComparison.Ordinal);
            Assert.DoesNotContain(secret, json, StringComparison.OrdinalIgnoreCase);
            Assert.DoesNotContain("identity resolution", json, StringComparison.OrdinalIgnoreCase);
        }

        [Fact]
        public async Task Update_IdMismatch_ReturnsBadRequest()
        {
            var svc = new FakeService();
            var _db = CreateDb();
            var controller = new RootFoldersController(svc, _fakeQueue, new EfAudiobookFileRepository(_db), new AudiobookRepository(_db), new LocalFileSystem());

            var req = new RootFolder { Id = 2, Name = "R", Path = FileUtils.GetAbsolutePath("p") };
            var res = await controller.Update(1, req);

            var bad = Assert.IsType<Microsoft.AspNetCore.Mvc.BadRequestObjectResult>(res);
            Assert.Contains("Id mismatch", bad.Value.ToString(), StringComparison.OrdinalIgnoreCase);
        }

        [Fact]
        public async Task Update_DistinctPath_UsesDurableMetadataOnlyCompatibilityAdapter()
        {
            var sourcePath = FileUtils.GetAbsolutePath("legacy-source");
            var targetPath = FileUtils.GetAbsolutePath("legacy-target");
            var svc = new FakeService();
            svc.Store.Add(new RootFolder
            {
                Id = 1,
                Name = "Old Name",
                Path = sourcePath,
                CreatedAt = new DateTime(2026, 7, 20, 12, 0, 0, DateTimeKind.Utc)
            });
            var relocationService = new Mock<IRootFolderRelocationService>();
            relocationService.Setup(service => service.StartAsync(
                    1,
                    It.IsAny<RootFolderPathChangeCommand>(),
                    It.IsAny<CancellationToken>()))
                .Callback<int, RootFolderPathChangeCommand, CancellationToken>((_, command, _) =>
                {
                    var root = svc.Store.Single();
                    root.Path = command.TargetPath;
                    root.Name = command.DesiredName;
                    root.IsDefault = command.DesiredIsDefault;
                    root.CaseSensitivityMode = command.TargetCaseSensitivityMode;
                    root.UpdatedAt = DateTime.UtcNow;
                })
                .ReturnsAsync(new RootFolderPathChangeResult(
                    null,
                    1,
                    sourcePath,
                    targetPath,
                    RootFolderRelocationStatus.Completed,
                    0,
                    0,
                    null));
            var db = CreateDb();
            var controller = new RootFoldersController(
                svc,
                _fakeQueue,
                new EfAudiobookFileRepository(db),
                new AudiobookRepository(db),
                new LocalFileSystem(),
                relocationService: relocationService.Object);
            var request = new RootFolder
            {
                Id = 1,
                Name = "New Name",
                Path = targetPath,
                IsDefault = true,
                CaseSensitivityMode = FileSystemCaseSensitivityMode.Insensitive
            };

            var result = await controller.Update(
                1,
                request,
                moveFiles: false,
                deleteEmptySource: false);

            var ok = Assert.IsType<Microsoft.AspNetCore.Mvc.OkObjectResult>(result);
            var payload = Assert.IsType<RootFolderDto>(ok.Value);
            Assert.Equal(targetPath, payload.Path);
            Assert.Equal("New Name", payload.Name);
            Assert.True(payload.IsDefault);
            Assert.NotNull(payload.UpdatedAt);
            relocationService.Verify(service => service.StartAsync(
                1,
                It.Is<RootFolderPathChangeCommand>(command =>
                    command.TargetPath == targetPath
                    && command.Mode == RootFolderRelocationMode.MetadataOnly
                    && !command.DeleteEmptySource
                    && command.DesiredName == "New Name"
                    && command.DesiredIsDefault
                    && command.TargetCaseSensitivityMode == FileSystemCaseSensitivityMode.Insensitive),
                It.IsAny<CancellationToken>()), Times.Once);
        }

        [Fact]
        public async Task Update_CrossSyntaxUnavailableRoot_UsesMetadataOnlyRepair()
        {
            var sourcePath = OperatingSystem.IsWindows()
                ? "/server/mnt/drive/Audiobooks"
                : @"D:\Listenarr Test";
            var targetPath = OperatingSystem.IsWindows()
                ? @"D:\Listenarr Test"
                : "/server/mnt/drive/Audiobooks";
            var svc = new FakeService();
            svc.Store.Add(new RootFolder
            {
                Id = 1,
                Name = "Unavailable Root",
                Path = sourcePath,
                PathIdentityState = PathIdentityState.Unavailable
            });
            var relocationService = new Mock<IRootFolderRelocationService>();
            relocationService.Setup(service => service.StartAsync(
                    1,
                    It.IsAny<RootFolderPathChangeCommand>(),
                    It.IsAny<CancellationToken>()))
                .Callback<int, RootFolderPathChangeCommand, CancellationToken>((_, command, _) =>
                {
                    svc.Store.Single().Path = command.TargetPath;
                })
                .ReturnsAsync(new RootFolderPathChangeResult(
                    null,
                    1,
                    sourcePath,
                    targetPath,
                    RootFolderRelocationStatus.Completed,
                    0,
                    0,
                    null));
            var db = CreateDb();
            var controller = new RootFoldersController(
                svc,
                _fakeQueue,
                new EfAudiobookFileRepository(db),
                new AudiobookRepository(db),
                new LocalFileSystem(),
                relocationService: relocationService.Object);

            var result = await controller.Update(
                1,
                new RootFolder
                {
                    Id = 1,
                    Name = "Repaired Root",
                    Path = targetPath
                },
                moveFiles: false);

            var ok = Assert.IsType<Microsoft.AspNetCore.Mvc.OkObjectResult>(result);
            Assert.Equal(targetPath, Assert.IsType<RootFolderDto>(ok.Value).Path);
            relocationService.Verify(service => service.StartAsync(
                1,
                It.Is<RootFolderPathChangeCommand>(command =>
                    command.Mode == RootFolderRelocationMode.MetadataOnly
                    && command.TargetPath == targetPath
                    && command.ExpectedCurrentPath == sourcePath),
                It.IsAny<CancellationToken>()), Times.Once);
        }

        [Fact]
        public async Task Update_InvalidPersistedSourceSyntax_StillAllowsMetadataRepairThroughDurableWorkflow()
        {
            var invalidSourcePath = "invalid::legacy-root";
            var targetPath = FileUtils.GetAbsolutePath("legacy-repaired-root");
            var svc = new FakeService();
            svc.Store.Add(new RootFolder
            {
                Id = 1,
                Name = "Legacy Root",
                Path = invalidSourcePath
            });
            var semanticsResolver = new Mock<IFileSystemSemanticsResolver>();
            semanticsResolver.Setup(resolver => resolver.ResolveAsync(
                    invalidSourcePath,
                    It.IsAny<FileSystemCaseSensitivityMode>(),
                    It.IsAny<CancellationToken>()))
                .ThrowsAsync(new ArgumentException("invalid legacy source"));
            semanticsResolver.Setup(resolver => resolver.ResolveAsync(
                    targetPath,
                    It.IsAny<FileSystemCaseSensitivityMode>(),
                    It.IsAny<CancellationToken>()))
                .ReturnsAsync(new FileSystemSemanticsResolution(
                    FileSystemPathSemantics.CurrentHostDefault,
                    PathIdentityState.Valid,
                    Path.GetPathRoot(targetPath) ?? targetPath));
            var relocationService = new Mock<IRootFolderRelocationService>();
            relocationService.Setup(service => service.StartAsync(
                    1,
                    It.IsAny<RootFolderPathChangeCommand>(),
                    It.IsAny<CancellationToken>()))
                .Callback<int, RootFolderPathChangeCommand, CancellationToken>((_, command, _) =>
                {
                    svc.Store.Single().Path = command.TargetPath;
                })
                .ReturnsAsync(new RootFolderPathChangeResult(
                    null,
                    1,
                    invalidSourcePath,
                    targetPath,
                    RootFolderRelocationStatus.Completed,
                    0,
                    0,
                    null));
            var db = CreateDb();
            var controller = new RootFoldersController(
                svc,
                _fakeQueue,
                new EfAudiobookFileRepository(db),
                new AudiobookRepository(db),
                new LocalFileSystem(),
                semanticsResolver.Object,
                relocationService.Object);

            var result = await controller.Update(
                1,
                new RootFolder
                {
                    Id = 1,
                    Name = "Repaired Root",
                    Path = targetPath
                },
                moveFiles: false);

            var ok = Assert.IsType<Microsoft.AspNetCore.Mvc.OkObjectResult>(result);
            Assert.Equal(targetPath, Assert.IsType<RootFolderDto>(ok.Value).Path);
            relocationService.Verify(service => service.StartAsync(
                1,
                It.Is<RootFolderPathChangeCommand>(command =>
                    command.Mode == RootFolderRelocationMode.MetadataOnly
                    && command.TargetPath == targetPath),
                It.IsAny<CancellationToken>()), Times.Once);
        }

        [Fact]
        public async Task Update_DistinctPathWithMoveFiles_ReturnsAcceptedAndUsesRelocateMode()
        {
            var sourcePath = FileUtils.GetAbsolutePath("legacy-physical-source");
            var targetPath = FileUtils.GetAbsolutePath("legacy-physical-target");
            var relocationId = Guid.NewGuid();
            var svc = new FakeService();
            svc.Store.Add(new RootFolder
            {
                Id = 1,
                Name = "Root",
                Path = sourcePath
            });
            var relocationService = new Mock<IRootFolderRelocationService>();
            relocationService.Setup(service => service.StartAsync(
                    1,
                    It.IsAny<RootFolderPathChangeCommand>(),
                    It.IsAny<CancellationToken>()))
                .ReturnsAsync(new RootFolderPathChangeResult(
                    relocationId,
                    1,
                    sourcePath,
                    targetPath,
                    RootFolderRelocationStatus.Pending,
                    1,
                    0,
                    null));
            var db = CreateDb();
            var controller = new RootFoldersController(
                svc,
                _fakeQueue,
                new EfAudiobookFileRepository(db),
                new AudiobookRepository(db),
                new LocalFileSystem(),
                relocationService: relocationService.Object);

            var result = await controller.Update(
                1,
                new RootFolder
                {
                    Id = 1,
                    Name = "Root",
                    Path = targetPath
                },
                moveFiles: true,
                deleteEmptySource: true);

            var accepted = Assert.IsType<Microsoft.AspNetCore.Mvc.AcceptedAtRouteResult>(result);
            Assert.Equal("GetRootFolderRelocation", accepted.RouteName);
            Assert.Equal(relocationId, accepted.RouteValues!["id"]);
            relocationService.Verify(service => service.StartAsync(
                1,
                It.Is<RootFolderPathChangeCommand>(command =>
                    command.Mode == RootFolderRelocationMode.Relocate
                    && command.DeleteEmptySource
                    && command.TargetPath == targetPath),
                It.IsAny<CancellationToken>()), Times.Once);
        }

        [Fact]
        public async Task Update_CaseSensitivityChangeOnEquivalentPath_MigratesIdentitiesAndPreservesCanonicalSpelling()
        {
            var sourcePath = FileUtils.GetAbsolutePath("LegacyCaseRoot");
            var targetPath = sourcePath.ToLowerInvariant();
            var svc = new FakeService();
            svc.Store.Add(new RootFolder
            {
                Id = 1,
                Name = "Root",
                Path = sourcePath,
                CaseSensitivityMode = FileSystemCaseSensitivityMode.Insensitive
            });
            var relocationService = new Mock<IRootFolderRelocationService>();
            relocationService.Setup(service => service.StartAsync(
                    1,
                    It.IsAny<RootFolderPathChangeCommand>(),
                    It.IsAny<CancellationToken>()))
                .Callback<int, RootFolderPathChangeCommand, CancellationToken>((_, command, _) =>
                {
                    var stored = svc.Store.Single();
                    stored.Name = command.DesiredName;
                    stored.IsDefault = command.DesiredIsDefault;
                    stored.CaseSensitivityMode = command.TargetCaseSensitivityMode;
                })
                .ReturnsAsync(new RootFolderPathChangeResult(
                    null,
                    1,
                    sourcePath,
                    sourcePath,
                    RootFolderRelocationStatus.Completed,
                    0,
                    0,
                    null));
            var db = CreateDb();
            var controller = new RootFoldersController(
                svc,
                _fakeQueue,
                new EfAudiobookFileRepository(db),
                new AudiobookRepository(db),
                new LocalFileSystem(),
                relocationService: relocationService.Object);

            var result = await controller.Update(
                1,
                new RootFolder
                {
                    Id = 1,
                    Name = "Renamed",
                    Path = targetPath,
                    CaseSensitivityMode = FileSystemCaseSensitivityMode.Sensitive
                });

            var ok = Assert.IsType<Microsoft.AspNetCore.Mvc.OkObjectResult>(result);
            var payload = Assert.IsType<RootFolderDto>(ok.Value);
            Assert.Equal(sourcePath, payload.Path);
            Assert.Equal("Renamed", payload.Name);
            Assert.Equal("Sensitive", payload.CaseSensitivityMode);
            relocationService.Verify(service => service.StartAsync(
                1,
                It.Is<RootFolderPathChangeCommand>(command =>
                    command.TargetPath == sourcePath
                    && command.Mode == RootFolderRelocationMode.MetadataOnly
                    && command.TargetCaseSensitivityMode == FileSystemCaseSensitivityMode.Sensitive),
                It.IsAny<CancellationToken>()), Times.Once);
        }

        [Fact]
        public async Task Update_MetadataOnlyNeedsAttention_ReturnsUpdatedRootWithActiveRepair()
        {
            var sourcePath = FileUtils.GetAbsolutePath("AttentionSourceRoot");
            var targetPath = FileUtils.GetAbsolutePath("AttentionTargetRoot");
            var svc = new FakeService();
            svc.Store.Add(new RootFolder
            {
                Id = 1,
                Name = "Root",
                Path = sourcePath,
                CaseSensitivityMode = FileSystemCaseSensitivityMode.Auto
            });
            var relocationId = Guid.NewGuid();
            var relocationService = new Mock<IRootFolderRelocationService>();
            var attention = new RootFolderPathChangeResult(
                relocationId,
                1,
                targetPath,
                targetPath,
                RootFolderRelocationStatus.NeedsAttention,
                2,
                1,
                "1 audiobook(s) could not have stored paths rewritten automatically.",
                TargetIdentityEnrollmentState.Authorized);
            relocationService.Setup(service => service.StartAsync(
                    1,
                    It.IsAny<RootFolderPathChangeCommand>(),
                    It.IsAny<CancellationToken>()))
                .Callback<int, RootFolderPathChangeCommand, CancellationToken>((_, command, _) =>
                {
                    var stored = svc.Store.Single();
                    stored.Path = command.TargetPath;
                    stored.Name = command.DesiredName;
                })
                .ReturnsAsync(attention);
            relocationService.Setup(service => service.GetActiveForRootAsync(
                    1,
                    It.IsAny<CancellationToken>()))
                .ReturnsAsync(new RootFolderRelocation
                {
                    Id = relocationId,
                    RootFolderId = 1,
                    ActiveRootFolderId = 1,
                    SourcePath = sourcePath,
                    TargetPath = targetPath,
                    Mode = RootFolderRelocationMode.MetadataOnly,
                    Status = RootFolderRelocationStatus.NeedsAttention,
                    DesiredName = "Renamed"
                });
            relocationService.Setup(service => service.GetAsync(
                    relocationId,
                    It.IsAny<CancellationToken>()))
                .ReturnsAsync(attention);
            var db = CreateDb();
            var controller = new RootFoldersController(
                svc,
                _fakeQueue,
                new EfAudiobookFileRepository(db),
                new AudiobookRepository(db),
                new LocalFileSystem(),
                relocationService: relocationService.Object);

            var result = await controller.Update(
                1,
                new RootFolder
                {
                    Id = 1,
                    Name = "Renamed",
                    Path = targetPath,
                    CaseSensitivityMode = FileSystemCaseSensitivityMode.Auto
                });

            var ok = Assert.IsType<Microsoft.AspNetCore.Mvc.OkObjectResult>(result);
            var payload = Assert.IsType<RootFolderDto>(ok.Value);
            Assert.Equal(targetPath, payload.Path);
            Assert.Equal("Renamed", payload.Name);
            Assert.NotNull(payload.ActiveRelocation);
            Assert.Equal(
                RootFolderRelocationStatus.NeedsAttention,
                payload.ActiveRelocation!.Status);
        }

        [Fact]
        public async Task Update_RelocateNeedsAttention_RemainsConflict()
        {
            var sourcePath = FileUtils.GetAbsolutePath("AttentionMoveSourceRoot");
            var targetPath = FileUtils.GetAbsolutePath("AttentionMoveTargetRoot");
            var svc = new FakeService();
            svc.Store.Add(new RootFolder
            {
                Id = 1,
                Name = "Root",
                Path = sourcePath,
                CaseSensitivityMode = FileSystemCaseSensitivityMode.Auto
            });
            var relocationId = Guid.NewGuid();
            var relocationService = new Mock<IRootFolderRelocationService>();
            relocationService.Setup(service => service.StartAsync(
                    1,
                    It.IsAny<RootFolderPathChangeCommand>(),
                    It.IsAny<CancellationToken>()))
                .ReturnsAsync(new RootFolderPathChangeResult(
                    relocationId,
                    1,
                    sourcePath,
                    targetPath,
                    RootFolderRelocationStatus.NeedsAttention,
                    1,
                    0,
                    $"Internal failure at {targetPath}",
                    TargetIdentityEnrollmentState.Authorized));
            var db = CreateDb();
            var controller = new RootFoldersController(
                svc,
                _fakeQueue,
                new EfAudiobookFileRepository(db),
                new AudiobookRepository(db),
                new LocalFileSystem(),
                relocationService: relocationService.Object);

            var result = await controller.Update(
                1,
                new RootFolder
                {
                    Id = 1,
                    Name = "Renamed",
                    Path = targetPath,
                    CaseSensitivityMode = FileSystemCaseSensitivityMode.Auto
                },
                moveFiles: true);

            var conflict = Assert.IsType<Microsoft.AspNetCore.Mvc.ConflictObjectResult>(result);
            var payload = Assert.IsType<RootFolderPathChangeResult>(conflict.Value);
            Assert.Equal(relocationId, payload.RelocationId);
            Assert.Equal(RootFolderRelocationStatus.NeedsAttention, payload.Status);
            Assert.DoesNotContain(targetPath, payload.Error, StringComparison.OrdinalIgnoreCase);
        }

        [Fact]
        public async Task Patch_CaseSensitivityChange_RequiresPathChangeEndpoint()
        {
            var sourcePath = FileUtils.GetAbsolutePath("PatchSemanticsRoot");
            var svc = new FakeService();
            svc.Store.Add(new RootFolder
            {
                Id = 1,
                Name = "Root",
                Path = sourcePath,
                CaseSensitivityMode = FileSystemCaseSensitivityMode.Sensitive,
                ResolvedCaseSensitivity = FileSystemCaseSensitivity.Sensitive
            });
            var relocationService = new Mock<IRootFolderRelocationService>();
            var db = CreateDb();
            var controller = new RootFoldersController(
                svc,
                _fakeQueue,
                new EfAudiobookFileRepository(db),
                new AudiobookRepository(db),
                new LocalFileSystem(),
                relocationService: relocationService.Object);

            var result = await controller.Patch(
                1,
                new RootFolderMetadataUpdateRequest(
                    "Renamed",
                    true,
                    FileSystemCaseSensitivityMode.Insensitive));

            var conflict = Assert.IsType<Microsoft.AspNetCore.Mvc.ConflictObjectResult>(result);
            Assert.Contains(
                "path-changes",
                conflict.Value!.ToString(),
                StringComparison.OrdinalIgnoreCase);
            Assert.Equal("Root", svc.Store.Single().Name);
            Assert.False(svc.Store.Single().IsDefault);
            Assert.Equal(
                FileSystemCaseSensitivityMode.Sensitive,
                svc.Store.Single().CaseSensitivityMode);
            relocationService.Verify(service => service.StartAsync(
                It.IsAny<int>(),
                It.IsAny<RootFolderPathChangeCommand>(),
                It.IsAny<CancellationToken>()), Times.Never);
        }

        [Fact]
        public async Task Update_AutoRootUsesPersistedSensitiveResolutionInsteadOfFreshInsensitiveProbe()
        {
            var sourcePath = FileUtils.GetAbsolutePath("PersistedAutoSensitiveRoot");
            var targetPath = sourcePath.ToLowerInvariant();
            var svc = new FakeService();
            svc.Store.Add(new RootFolder
            {
                Id = 1,
                Name = "Root",
                Path = sourcePath,
                CaseSensitivityMode = FileSystemCaseSensitivityMode.Auto,
                ResolvedCaseSensitivity = FileSystemCaseSensitivity.Sensitive
            });
            var relocationService = new Mock<IRootFolderRelocationService>();
            relocationService.Setup(service => service.StartAsync(
                    1,
                    It.IsAny<RootFolderPathChangeCommand>(),
                    It.IsAny<CancellationToken>()))
                .Callback<int, RootFolderPathChangeCommand, CancellationToken>((_, command, _) =>
                {
                    svc.Store.Single().Path = command.TargetPath;
                })
                .ReturnsAsync(new RootFolderPathChangeResult(
                    null,
                    1,
                    sourcePath,
                    targetPath,
                    RootFolderRelocationStatus.Completed,
                    0,
                    0,
                    null));
            var db = CreateDb();
            var controller = new RootFoldersController(
                svc,
                _fakeQueue,
                new EfAudiobookFileRepository(db),
                new AudiobookRepository(db),
                new LocalFileSystem(),
                BuildSemanticsResolver(FileSystemCaseSensitivity.Insensitive),
                relocationService.Object);

            var result = await controller.Update(
                1,
                new RootFolder
                {
                    Id = 1,
                    Name = "Root",
                    Path = targetPath,
                    CaseSensitivityMode = FileSystemCaseSensitivityMode.Auto
                });

            var ok = Assert.IsType<Microsoft.AspNetCore.Mvc.OkObjectResult>(result);
            Assert.Equal(targetPath, Assert.IsType<RootFolderDto>(ok.Value).Path);
            relocationService.Verify(service => service.StartAsync(
                1,
                It.Is<RootFolderPathChangeCommand>(command =>
                    command.TargetPath == targetPath
                    && command.Mode == RootFolderRelocationMode.MetadataOnly),
                It.IsAny<CancellationToken>()), Times.Once);
        }

        [Fact]
        public async Task Update_CaseOnlyEditOnSensitivePersistedRoot_UsesRelocation()
        {
            var sourcePath = FileUtils.GetAbsolutePath("LegacySensitiveRoot");
            var targetPath = sourcePath.ToLowerInvariant();
            var svc = new FakeService();
            svc.Store.Add(new RootFolder
            {
                Id = 1,
                Name = "Root",
                Path = sourcePath,
                CaseSensitivityMode = FileSystemCaseSensitivityMode.Sensitive
            });
            var relocationService = new Mock<IRootFolderRelocationService>();
            relocationService.Setup(service => service.StartAsync(
                    1,
                    It.IsAny<RootFolderPathChangeCommand>(),
                    It.IsAny<CancellationToken>()))
                .Callback<int, RootFolderPathChangeCommand, CancellationToken>((_, command, _) =>
                {
                    svc.Store.Single().Path = command.TargetPath;
                })
                .ReturnsAsync(new RootFolderPathChangeResult(
                    null,
                    1,
                    sourcePath,
                    targetPath,
                    RootFolderRelocationStatus.Completed,
                    0,
                    0,
                    null));
            var db = CreateDb();
            var controller = new RootFoldersController(
                svc,
                _fakeQueue,
                new EfAudiobookFileRepository(db),
                new AudiobookRepository(db),
                new LocalFileSystem(),
                relocationService: relocationService.Object);

            var result = await controller.Update(
                1,
                new RootFolder
                {
                    Id = 1,
                    Name = "Root",
                    Path = targetPath,
                    CaseSensitivityMode = FileSystemCaseSensitivityMode.Insensitive
                });

            var ok = Assert.IsType<Microsoft.AspNetCore.Mvc.OkObjectResult>(result);
            Assert.Equal(targetPath, Assert.IsType<RootFolderDto>(ok.Value).Path);
            relocationService.Verify(service => service.StartAsync(
                1,
                It.Is<RootFolderPathChangeCommand>(command =>
                    command.TargetPath == targetPath
                    && command.Mode == RootFolderRelocationMode.MetadataOnly),
                It.IsAny<CancellationToken>()), Times.Once);
        }

        [Fact]
        public async Task Update_NotFound_ReturnsNotFound()
        {
            var svc = new FakeService();
            var _db = CreateDb();
            var controller = new RootFoldersController(svc, _fakeQueue, new EfAudiobookFileRepository(_db), new AudiobookRepository(_db), new LocalFileSystem());

            var req = new RootFolder { Id = 99, Name = "R", Path = FileUtils.GetAbsolutePath("p") };
            var res = await controller.Update(99, req);

            var nf = Assert.IsType<Microsoft.AspNetCore.Mvc.NotFoundObjectResult>(res);
            Assert.Contains("not found", nf.Value.ToString(), StringComparison.OrdinalIgnoreCase);
        }

        [Fact]
        public async Task GetSavedUnmatched_FiltersUsingResolvedFolderSemantics()
        {
            var rootPath = Path.Join(Path.GetTempPath(), $"saved-unmatched-root-{Guid.NewGuid():N}");
            var resultPath = Path.Join(rootPath, "CaseBook.m4b");
            var trackedPath = Path.Join(rootPath, "casebook.m4b");
            Directory.CreateDirectory(rootPath);
            try
            {
                await File.WriteAllTextAsync(resultPath, "audio");
                var svc = new FakeService();
                svc.Store.Add(new RootFolder
                {
                    Id = 1,
                    Name = "Root",
                    Path = rootPath,
                    CaseSensitivityMode = FileSystemCaseSensitivityMode.Auto,
                    ResolvedCaseSensitivity = FileSystemCaseSensitivity.Unknown
                });
                var queue = new FakeUnmatchedQueue
                {
                    LastJob = new UnmatchedScanJob
                    {
                        JobExternalId = Guid.NewGuid(),
                        RootFolderPath = rootPath,
                        Status = UnmatchedScanStatus.Completed,
                        CompletedAt = DateTime.UtcNow,
                        Results =
                        [
                            new UnmatchedFileResult { FullPath = resultPath }
                        ]
                    }
                };
                var db = CreateDb();
                db.AudiobookFiles.Add(new AudiobookFile { Id = 1, Path = trackedPath, Format = "m4b" });
                await db.SaveChangesAsync();
                var resolver = BuildSemanticsResolver(FileSystemCaseSensitivity.Sensitive);
                var controller = new RootFoldersController(
                    svc,
                    queue,
                    new EfAudiobookFileRepository(db),
                    new AudiobookRepository(db),
                    new LocalFileSystem(),
                    resolver);

                var result = await controller.GetSavedUnmatched(1);

                var ok = Assert.IsType<Microsoft.AspNetCore.Mvc.OkObjectResult>(result);
                var items = ok.Value!.GetType().GetProperty("items")!.GetValue(ok.Value);
                var list = Assert.IsAssignableFrom<List<UnmatchedFileResult>>(items);
                var item = Assert.Single(list);
                Assert.Equal(resultPath, item.FullPath);
            }
            finally
            {
                Directory.Delete(rootPath, recursive: true);
            }
        }

        [Fact]
        public async Task GetSavedUnmatched_FiltersTrackedFilesAfterCanonicalizingPathSyntax()
        {
            var rootPath = Path.Join(Path.GetTempPath(), $"saved-unmatched-canonical-root-{Guid.NewGuid():N}");
            var resultPath = Path.Join(rootPath, "Book", "book.m4b");
            var trackedPath = Path.Join(rootPath, "Book", ".", "book.m4b");
            Directory.CreateDirectory(Path.GetDirectoryName(resultPath)!);
            try
            {
                await File.WriteAllTextAsync(resultPath, "audio");
                var svc = new FakeService();
                svc.Store.Add(new RootFolder
                {
                    Id = 1,
                    Name = "Root",
                    Path = rootPath,
                    CaseSensitivityMode = FileSystemCaseSensitivityMode.Auto,
                    ResolvedCaseSensitivity = FileSystemCaseSensitivity.Unknown
                });
                var queue = new FakeUnmatchedQueue
                {
                    LastJob = new UnmatchedScanJob
                    {
                        JobExternalId = Guid.NewGuid(),
                        RootFolderPath = rootPath,
                        Status = UnmatchedScanStatus.Completed,
                        CompletedAt = DateTime.UtcNow,
                        Results =
                        [
                            new UnmatchedFileResult { FullPath = resultPath }
                        ]
                    }
                };
                var db = CreateDb();
                db.AudiobookFiles.Add(new AudiobookFile { Id = 1, Path = trackedPath, Format = "m4b" });
                await db.SaveChangesAsync();
                var controller = new RootFoldersController(
                    svc,
                    queue,
                    new EfAudiobookFileRepository(db),
                    new AudiobookRepository(db),
                    new LocalFileSystem());

                var result = await controller.GetSavedUnmatched(1);

                var ok = Assert.IsType<Microsoft.AspNetCore.Mvc.OkObjectResult>(result);
                var items = ok.Value!.GetType().GetProperty("items")!.GetValue(ok.Value);
                var list = Assert.IsAssignableFrom<List<UnmatchedFileResult>>(items);
                Assert.Empty(list);
            }
            finally
            {
                Directory.Delete(rootPath, recursive: true);
            }
        }

        [Theory]
        [InlineData("999")]
        [InlineData("-1")]
        [InlineData("0")]
        [InlineData("1")]
        [InlineData("Relocate, MetadataOnly")]
        [InlineData(" relocate ")]
        [InlineData("")]
        [InlineData(" ")]
        [InlineData("unknown")]
        [InlineData(null)]
        public async Task ChangePath_InvalidMode_RejectsBeforeRelocation(string? mode)
        {
            var relocationService = new Mock<IRootFolderRelocationService>(MockBehavior.Strict);
            var db = CreateDb();
            var controller = new RootFoldersController(
                new FakeService(),
                _fakeQueue,
                new EfAudiobookFileRepository(db),
                new AudiobookRepository(db),
                new LocalFileSystem(),
                relocationService: relocationService.Object);
            var request = new RootFolderPathChangeRequest(
                FileUtils.GetAbsolutePath("invalid-mode-target"),
                mode!,
                false,
                "Root",
                false,
                FileSystemCaseSensitivityMode.Auto,
                FileUtils.GetAbsolutePath("current-root"));

            var result = await controller.ChangePath(1, request, CancellationToken.None);

            var badRequest = Assert.IsType<Microsoft.AspNetCore.Mvc.BadRequestObjectResult>(result);
            Assert.Contains("Mode", badRequest.Value?.ToString() ?? string.Empty, StringComparison.OrdinalIgnoreCase);
            relocationService.VerifyNoOtherCalls();
        }

        [Fact]
        public async Task ChangePath_UndefinedCaseSensitivity_RejectsBeforeRelocation()
        {
            var relocationService = new Mock<IRootFolderRelocationService>(MockBehavior.Strict);
            var db = CreateDb();
            var controller = new RootFoldersController(
                new FakeService(),
                _fakeQueue,
                new EfAudiobookFileRepository(db),
                new AudiobookRepository(db),
                new LocalFileSystem(),
                relocationService: relocationService.Object);
            var request = new RootFolderPathChangeRequest(
                FileUtils.GetAbsolutePath("invalid-case-sensitivity-target"),
                "relocate",
                false,
                "Root",
                false,
                (FileSystemCaseSensitivityMode)999,
                FileUtils.GetAbsolutePath("current-root"));

            var result = await controller.ChangePath(1, request, CancellationToken.None);

            Assert.IsType<Microsoft.AspNetCore.Mvc.BadRequestObjectResult>(result);
            relocationService.VerifyNoOtherCalls();
        }

        [Theory]
        [InlineData(null)]
        [InlineData("")]
        [InlineData(" ")]
        public async Task ChangePath_MissingExpectedCurrentPath_RejectsBeforeRelocation(
            string? expectedCurrentPath)
        {
            var relocationService = new Mock<IRootFolderRelocationService>(MockBehavior.Strict);
            var db = CreateDb();
            var controller = new RootFoldersController(
                new FakeService(),
                _fakeQueue,
                new EfAudiobookFileRepository(db),
                new AudiobookRepository(db),
                new LocalFileSystem(),
                relocationService: relocationService.Object);
            var request = new RootFolderPathChangeRequest(
                FileUtils.GetAbsolutePath("missing-expected-target"),
                "relocate",
                false,
                "Root",
                false,
                FileSystemCaseSensitivityMode.Auto,
                expectedCurrentPath!);

            var result = await controller.ChangePath(1, request, CancellationToken.None);

            Assert.IsType<Microsoft.AspNetCore.Mvc.BadRequestObjectResult>(result);
            relocationService.VerifyNoOtherCalls();
        }

        [Fact]
        public async Task ChangePath_MetadataOnly_RequiresMetadataRepairReadiness()
        {
            var readiness = new TestLibraryFilesystemReadiness();
            readiness.SetFailed("Injected filesystem initialization failure.");
            var targetPath = FileUtils.GetAbsolutePath("metadata-attention-target");
            var sourcePath = FileUtils.GetAbsolutePath("metadata-attention-source");
            var relocationId = Guid.NewGuid();
            var relocationService = new Mock<IRootFolderRelocationService>();
            relocationService.Setup(service => service.StartAsync(
                    1,
                    It.IsAny<RootFolderPathChangeCommand>(),
                    It.IsAny<CancellationToken>()))
                .ReturnsAsync(new RootFolderPathChangeResult(
                    relocationId,
                    1,
                    targetPath,
                    targetPath,
                    RootFolderRelocationStatus.NeedsAttention,
                    2,
                    1,
                    "1 audiobook(s) could not have stored paths rewritten automatically."));
            using var db = CreateDb();
            var controller = new RootFoldersController(
                new FakeService(),
                _fakeQueue,
                new EfAudiobookFileRepository(db),
                new AudiobookRepository(db),
                new LocalFileSystem(),
                relocationService: relocationService.Object,
                filesystemReadiness: readiness,
                filesystemMutationGate: readiness);

            var exception = await Assert.ThrowsAsync<
                Listenarr.Application.Common.Exceptions.ApplicationUnavailableException>(() =>
                    controller.ChangePath(
                        1,
                        new RootFolderPathChangeRequest(
                            targetPath,
                            "metadataOnly",
                            false,
                            "Root",
                            false,
                            FileSystemCaseSensitivityMode.Auto,
                            sourcePath),
                        CancellationToken.None));

            Assert.Equal("metadata_repair_initialization_failed", exception.Code);
            relocationService.Verify(service => service.StartAsync(
                It.IsAny<int>(),
                It.IsAny<RootFolderPathChangeCommand>(),
                It.IsAny<CancellationToken>()), Times.Never);
        }

        [Fact]
        public async Task ChangePath_Relocate_StillRequiresFilesystemMutationReadiness()
        {
            var readiness = new TestLibraryFilesystemReadiness();
            readiness.SetFailed("Injected filesystem initialization failure.");
            var relocationService = new Mock<IRootFolderRelocationService>(MockBehavior.Strict);
            using var db = CreateDb();
            var controller = new RootFoldersController(
                new FakeService(),
                _fakeQueue,
                new EfAudiobookFileRepository(db),
                new AudiobookRepository(db),
                new LocalFileSystem(),
                relocationService: relocationService.Object,
                filesystemReadiness: readiness,
                filesystemMutationGate: readiness);

            await Assert.ThrowsAsync<Listenarr.Application.Common.Exceptions.ApplicationUnavailableException>(() =>
                controller.ChangePath(
                    1,
                    new RootFolderPathChangeRequest(
                        FileUtils.GetAbsolutePath("relocate-gated-target"),
                        "relocate",
                        false,
                        "Root",
                        false,
                        FileSystemCaseSensitivityMode.Auto,
                        FileUtils.GetAbsolutePath("relocate-gated-source")),
                    CancellationToken.None));
            relocationService.VerifyNoOtherCalls();
        }

        [Fact]
        public async Task ChangePath_KnownRejectedState_ReturnsActionablePublicConflictWithoutInternalDetails()
        {
            const string secret = "C:\\private\\root-relocation-secret";
            var targetPath = FileUtils.GetAbsolutePath("known-rejection-target");
            var sourcePath = FileUtils.GetAbsolutePath("known-rejection-source");
            var relocationService = new Mock<IRootFolderRelocationService>();
            relocationService.Setup(service => service.StartAsync(
                    1,
                    It.IsAny<RootFolderPathChangeCommand>(),
                    It.IsAny<CancellationToken>()))
                .ThrowsAsync(new RootFolderPathChangeRejectedException(
                    "root_folder_relocation_active",
                    "This root folder already has a path change in progress. Wait for it to finish, or resolve and retry the existing relocation before changing the path again.",
                    $"Internal relocation failure at {secret}"));
            using var db = CreateDb();
            var controller = new RootFoldersController(
                new FakeService(),
                _fakeQueue,
                new EfAudiobookFileRepository(db),
                new AudiobookRepository(db),
                new LocalFileSystem(),
                relocationService: relocationService.Object);

            var result = await controller.ChangePath(
                1,
                new RootFolderPathChangeRequest(
                    targetPath,
                    "relocate",
                    false,
                    "Root",
                    false,
                    FileSystemCaseSensitivityMode.Auto,
                    sourcePath),
                CancellationToken.None);

            var conflict = Assert.IsType<Microsoft.AspNetCore.Mvc.ConflictObjectResult>(result);
            var json = JsonSerializer.Serialize(conflict.Value);
            Assert.Contains("root_folder_relocation_active", json, StringComparison.Ordinal);
            Assert.Contains("path change in progress", json, StringComparison.OrdinalIgnoreCase);
            Assert.DoesNotContain(secret, json, StringComparison.OrdinalIgnoreCase);
            Assert.DoesNotContain("Internal relocation failure", json, StringComparison.OrdinalIgnoreCase);
        }

        [Fact]
        public async Task Update_KnownPathChangeConflict_PreservesLegacyBadRequestStatusWithStructuredMessage()
        {
            var sourcePath = FileUtils.GetAbsolutePath("legacy-known-source");
            var targetPath = FileUtils.GetAbsolutePath("legacy-known-target");
            var svc = new FakeService();
            svc.Store.Add(new RootFolder
            {
                Id = 1,
                Name = "Root",
                Path = sourcePath
            });
            var relocationService = new Mock<IRootFolderRelocationService>();
            relocationService.Setup(service => service.StartAsync(
                    1,
                    It.IsAny<RootFolderPathChangeCommand>(),
                    It.IsAny<CancellationToken>()))
                .ThrowsAsync(new RootFolderPathChangeRejectedException(
                    "root_folder_relocation_active",
                    "This root folder already has a path change in progress.",
                    "Internal relocation detail"));
            using var db = CreateDb();
            var controller = new RootFoldersController(
                svc,
                _fakeQueue,
                new EfAudiobookFileRepository(db),
                new AudiobookRepository(db),
                new LocalFileSystem(),
                relocationService: relocationService.Object);

            var result = await controller.Update(
                1,
                new RootFolder
                {
                    Id = 1,
                    Name = "Root",
                    Path = targetPath
                },
                moveFiles: false);

            var badRequest = Assert.IsType<Microsoft.AspNetCore.Mvc.BadRequestObjectResult>(result);
            var json = JsonSerializer.Serialize(badRequest.Value);
            Assert.Contains("root_folder_relocation_active", json, StringComparison.Ordinal);
            Assert.Contains("path change in progress", json, StringComparison.OrdinalIgnoreCase);
            Assert.DoesNotContain("Internal relocation detail", json, StringComparison.OrdinalIgnoreCase);
        }

        [Fact]
        public async Task Update_UnknownPathChangeState_PreservesLegacyBadRequestStatusWithoutInternalDetails()
        {
            const string secret = "C:\\private\\legacy-root-secret";
            var sourcePath = FileUtils.GetAbsolutePath("legacy-unknown-source");
            var targetPath = FileUtils.GetAbsolutePath("legacy-unknown-target");
            var svc = new FakeService();
            svc.Store.Add(new RootFolder
            {
                Id = 1,
                Name = "Root",
                Path = sourcePath
            });
            var relocationService = new Mock<IRootFolderRelocationService>();
            relocationService.Setup(service => service.StartAsync(
                    1,
                    It.IsAny<RootFolderPathChangeCommand>(),
                    It.IsAny<CancellationToken>()))
                .ThrowsAsync(new InvalidOperationException($"Unexpected internal state at {secret}"));
            using var db = CreateDb();
            var controller = new RootFoldersController(
                svc,
                _fakeQueue,
                new EfAudiobookFileRepository(db),
                new AudiobookRepository(db),
                new LocalFileSystem(),
                relocationService: relocationService.Object);

            var result = await controller.Update(
                1,
                new RootFolder
                {
                    Id = 1,
                    Name = "Root",
                    Path = targetPath
                },
                moveFiles: false);

            var badRequest = Assert.IsType<Microsoft.AspNetCore.Mvc.BadRequestObjectResult>(result);
            var json = JsonSerializer.Serialize(badRequest.Value);
            Assert.Contains("root_folder_path_change_blocked", json, StringComparison.Ordinal);
            Assert.Contains("storage or recovery state", json, StringComparison.OrdinalIgnoreCase);
            Assert.DoesNotContain(secret, json, StringComparison.OrdinalIgnoreCase);
            Assert.DoesNotContain("Unexpected internal state", json, StringComparison.OrdinalIgnoreCase);
        }

        [Fact]
        public async Task ChangePath_UnknownInvalidState_ReturnsActionableGenericConflictWithoutInternalDetails()
        {
            const string secret = "C:\\private\\unknown-root-secret";
            var targetPath = FileUtils.GetAbsolutePath("unknown-rejection-target");
            var sourcePath = FileUtils.GetAbsolutePath("unknown-rejection-source");
            var relocationService = new Mock<IRootFolderRelocationService>();
            relocationService.Setup(service => service.StartAsync(
                    1,
                    It.IsAny<RootFolderPathChangeCommand>(),
                    It.IsAny<CancellationToken>()))
                .ThrowsAsync(new InvalidOperationException($"Unexpected internal state at {secret}"));
            using var db = CreateDb();
            var controller = new RootFoldersController(
                new FakeService(),
                _fakeQueue,
                new EfAudiobookFileRepository(db),
                new AudiobookRepository(db),
                new LocalFileSystem(),
                relocationService: relocationService.Object);

            var result = await controller.ChangePath(
                1,
                new RootFolderPathChangeRequest(
                    targetPath,
                    "relocate",
                    false,
                    "Root",
                    false,
                    FileSystemCaseSensitivityMode.Auto,
                    sourcePath),
                CancellationToken.None);

            var conflict = Assert.IsType<Microsoft.AspNetCore.Mvc.ConflictObjectResult>(result);
            var json = JsonSerializer.Serialize(conflict.Value);
            Assert.Contains("root_folder_path_change_blocked", json, StringComparison.Ordinal);
            Assert.Contains("storage or recovery state", json, StringComparison.OrdinalIgnoreCase);
            Assert.DoesNotContain(secret, json, StringComparison.OrdinalIgnoreCase);
            Assert.DoesNotContain("Unexpected internal state", json, StringComparison.OrdinalIgnoreCase);
        }

        [Theory]
        [InlineData(RootFolderRelocationStatus.Completed, typeof(Microsoft.AspNetCore.Mvc.OkObjectResult))]
        [InlineData(RootFolderRelocationStatus.NeedsAttention, typeof(Microsoft.AspNetCore.Mvc.ConflictObjectResult))]
        public async Task ChangePath_RelocateTerminalResult_UsesTerminalHttpStatus(
            RootFolderRelocationStatus status,
            Type expectedResultType)
        {
            var relocationId = Guid.NewGuid();
            var sourcePath = FileUtils.GetAbsolutePath("terminal-relocate-source");
            var targetPath = FileUtils.GetAbsolutePath("terminal-relocate-target");
            var relocationService = new Mock<IRootFolderRelocationService>();
            relocationService.Setup(service => service.StartAsync(
                    1,
                    It.IsAny<RootFolderPathChangeCommand>(),
                    It.IsAny<CancellationToken>()))
                .ReturnsAsync(new RootFolderPathChangeResult(
                    relocationId,
                    1,
                    sourcePath,
                    targetPath,
                    status,
                    0,
                    0,
                    status == RootFolderRelocationStatus.NeedsAttention
                        ? $"Internal failure at {targetPath}"
                        : null,
                    TargetIdentityEnrollmentState.Authorized));
            var db = CreateDb();
            var controller = new RootFoldersController(
                new FakeService(),
                _fakeQueue,
                new EfAudiobookFileRepository(db),
                new AudiobookRepository(db),
                new LocalFileSystem(),
                relocationService: relocationService.Object);
            var request = new RootFolderPathChangeRequest(
                targetPath,
                "relocate",
                false,
                "Root",
                false,
                FileSystemCaseSensitivityMode.Auto,
                sourcePath);

            var result = await controller.ChangePath(1, request, CancellationToken.None);

            Assert.IsType(expectedResultType, result);
            var value = result switch
            {
                Microsoft.AspNetCore.Mvc.OkObjectResult ok => ok.Value,
                Microsoft.AspNetCore.Mvc.ConflictObjectResult conflict => conflict.Value,
                _ => null
            };
            var payload = Assert.IsType<RootFolderPathChangeResult>(value);
            Assert.Equal(status, payload.Status);
            if (status == RootFolderRelocationStatus.NeedsAttention)
            {
                Assert.DoesNotContain(targetPath, payload.Error, StringComparison.OrdinalIgnoreCase);
                Assert.Contains("requires attention", payload.Error!, StringComparison.OrdinalIgnoreCase);
            }
        }

        [Theory]
        [InlineData("relocate", RootFolderRelocationMode.Relocate)]
        [InlineData("RELOCATE", RootFolderRelocationMode.Relocate)]
        [InlineData("metadataOnly", RootFolderRelocationMode.MetadataOnly)]
        [InlineData("METADATAONLY", RootFolderRelocationMode.MetadataOnly)]
        public async Task ChangePath_SupportedMode_UsesExactPublicMapping(
            string mode,
            RootFolderRelocationMode expectedMode)
        {
            var relocationId = Guid.NewGuid();
            var targetPath = FileUtils.GetAbsolutePath("valid-mode-target");
            var relocationService = new Mock<IRootFolderRelocationService>();
            relocationService.Setup(service => service.StartAsync(
                    1,
                    It.IsAny<RootFolderPathChangeCommand>(),
                    It.IsAny<CancellationToken>()))
                .ReturnsAsync(new RootFolderPathChangeResult(
                    expectedMode == RootFolderRelocationMode.Relocate ? relocationId : null,
                    1,
                    FileUtils.GetAbsolutePath("valid-mode-source"),
                    targetPath,
                    expectedMode == RootFolderRelocationMode.Relocate
                        ? RootFolderRelocationStatus.Pending
                        : RootFolderRelocationStatus.Completed,
                    0,
                    0,
                    null));
            var db = CreateDb();
            var controller = new RootFoldersController(
                new FakeService(),
                _fakeQueue,
                new EfAudiobookFileRepository(db),
                new AudiobookRepository(db),
                new LocalFileSystem(),
                relocationService: relocationService.Object);
            var request = new RootFolderPathChangeRequest(
                targetPath,
                mode,
                false,
                "Root",
                false,
                FileSystemCaseSensitivityMode.Auto,
                FileUtils.GetAbsolutePath("valid-mode-source"));

            var result = await controller.ChangePath(1, request, CancellationToken.None);

            if (expectedMode == RootFolderRelocationMode.Relocate)
            {
                Assert.IsType<Microsoft.AspNetCore.Mvc.AcceptedAtRouteResult>(result);
            }
            else
            {
                Assert.IsType<Microsoft.AspNetCore.Mvc.OkObjectResult>(result);
            }

            relocationService.Verify(service => service.StartAsync(
                1,
                It.Is<RootFolderPathChangeCommand>(command =>
                    command.Mode == expectedMode
                    && command.TargetCaseSensitivityMode == FileSystemCaseSensitivityMode.Auto
                    && command.ExpectedCurrentPath == FileUtils.GetAbsolutePath("valid-mode-source")),
                It.IsAny<CancellationToken>()), Times.Once);
        }

        [Theory]
        [InlineData("create")]
        [InlineData("update")]
        [InlineData("patch")]
        public async Task RootFolderMutation_UndefinedCaseSensitivity_RejectsBeforeServiceAccess(
            string operation)
        {
            var service = new Mock<IRootFolderService>(MockBehavior.Strict);
            var db = CreateDb();
            var controller = new RootFoldersController(
                service.Object,
                _fakeQueue,
                new EfAudiobookFileRepository(db),
                new AudiobookRepository(db),
                new LocalFileSystem());
            var root = new RootFolder
            {
                Id = 1,
                Name = "Root",
                Path = FileUtils.GetAbsolutePath("invalid-root-case-sensitivity"),
                CaseSensitivityMode = (FileSystemCaseSensitivityMode)999
            };

            var result = operation switch
            {
                "create" => await controller.Create(root),
                "update" => await controller.Update(1, root),
                "patch" => await controller.Patch(
                    1,
                    new RootFolderMetadataUpdateRequest(
                        root.Name,
                        root.IsDefault,
                        root.CaseSensitivityMode)),
                _ => throw new InvalidOperationException($"Unknown operation {operation}")
            };

            Assert.IsType<Microsoft.AspNetCore.Mvc.BadRequestObjectResult>(result);
            service.VerifyNoOtherCalls();
        }

        [Fact]
        public async Task Delete_InUseWithoutReassign_ReturnsBadRequest()
        {
            var svc = new FakeService();
            svc.Store.Add(new RootFolder { Id = 1, Name = "R", Path = FileUtils.GetAbsolutePath("inuse") });
            var _db = CreateDb();
            var controller = new RootFoldersController(svc, _fakeQueue, new EfAudiobookFileRepository(_db), new AudiobookRepository(_db), new LocalFileSystem());

            var res = await controller.Delete(1, null);
            var bad = Assert.IsType<Microsoft.AspNetCore.Mvc.BadRequestObjectResult>(res);
            Assert.Contains("in use", bad.Value.ToString(), StringComparison.OrdinalIgnoreCase);
        }

        [Fact]
        public async Task Delete_WithReassign_Succeeds()
        {
            var svc = new FakeService();
            svc.Store.Add(new RootFolder { Id = 1, Name = "R", Path = FileUtils.GetAbsolutePath("inuse") });
            svc.Store.Add(new RootFolder { Id = 2, Name = "R2", Path = FileUtils.GetAbsolutePath("r") });
            var _db = CreateDb();
            var controller = new RootFoldersController(svc, _fakeQueue, new EfAudiobookFileRepository(_db), new AudiobookRepository(_db), new LocalFileSystem());

            var res = await controller.Delete(1, 2);
            var ok = Assert.IsType<Microsoft.AspNetCore.Mvc.OkObjectResult>(res);
            Assert.Contains("Deleted", ok.Value.ToString(), StringComparison.OrdinalIgnoreCase);
        }

        private static async Task<string> GetAntiforgeryTokenAsync(HttpClient client)
        {
            using var tokenResponse = await client.GetAsync("/api/v1/antiforgery/token");
            tokenResponse.EnsureSuccessStatusCode();
            using var json = JsonDocument.Parse(
                await tokenResponse.Content.ReadAsStringAsync());
            var token = json.RootElement.GetProperty("token").GetString();
            Assert.False(string.IsNullOrWhiteSpace(token));
            return token!;
        }

        [Fact]
        public async Task ConfirmCurrentFolder_ConfirmedGeneration_ReturnsRoot()
        {
            var path = FileUtils.GetAbsolutePath("confirm-root");
            const string confirmationToken = "token";
            var svc = new FakeService();
            var confirmedRoot = new RootFolder { Id = 1, Name = "R", Path = path };
            svc.Store.Add(confirmedRoot);
            var confirmationService = new Mock<IRootFolderStorageConfirmationService>(MockBehavior.Strict);
            confirmationService
                .Setup(service => service.ConfirmCurrentFolderAsync(
                    1,
                    path,
                    confirmationToken,
                    It.IsAny<CancellationToken>()))
                .ReturnsAsync(confirmedRoot);
            var db = CreateDb();
            var controller = new RootFoldersController(
                svc,
                _fakeQueue,
                new EfAudiobookFileRepository(db),
                new AudiobookRepository(db),
                new LocalFileSystem(),
                storageConfirmationService: confirmationService.Object);

            var result = await controller.ConfirmCurrentFolder(
                1,
                new RootFolderConfirmationRequest(path, confirmationToken),
                CancellationToken.None);

            var ok = Assert.IsType<Microsoft.AspNetCore.Mvc.OkObjectResult>(result);
            var root = Assert.IsType<RootFolderDto>(ok.Value);
            Assert.Equal(1, root.Id);
            Assert.Equal(path, root.Path);
            confirmationService.VerifyAll();
        }

        [Fact]
        public async Task ConfirmCurrentFolder_IdentityUnsupported_ReturnsSpecificConflictCode()
        {
            var path = FileUtils.GetAbsolutePath("confirm-unsupported-root");
            const string confirmationToken = "token";
            var svc = new FakeService();
            var confirmationService = new Mock<IRootFolderStorageConfirmationService>(MockBehavior.Strict);
            confirmationService
                .Setup(service => service.ConfirmCurrentFolderAsync(
                    1,
                    path,
                    confirmationToken,
                    It.IsAny<CancellationToken>()))
                .ThrowsAsync(new PlatformNotSupportedException(
                    "No durable filesystem identity is available."));
            var db = CreateDb();
            var controller = new RootFoldersController(
                svc,
                _fakeQueue,
                new EfAudiobookFileRepository(db),
                new AudiobookRepository(db),
                new LocalFileSystem(),
                storageConfirmationService: confirmationService.Object);

            var result = await controller.ConfirmCurrentFolder(
                1,
                new RootFolderConfirmationRequest(path, confirmationToken),
                CancellationToken.None);

            var conflict = Assert.IsType<Microsoft.AspNetCore.Mvc.ConflictObjectResult>(result);
            var json = JsonSerializer.Serialize(conflict.Value);
            Assert.Contains("root_folder_confirmation_unsupported", json, StringComparison.Ordinal);
            confirmationService.VerifyAll();
        }

        [Fact]
        public async Task ConfirmCurrentFolder_BlockedState_ReturnsConflictCode()
        {
            var path = FileUtils.GetAbsolutePath("confirm-blocked-root");
            const string confirmationToken = "token";
            var svc = new FakeService();
            var confirmationService = new Mock<IRootFolderStorageConfirmationService>(MockBehavior.Strict);
            confirmationService
                .Setup(service => service.ConfirmCurrentFolderAsync(
                    1,
                    path,
                    confirmationToken,
                    It.IsAny<CancellationToken>()))
                .ThrowsAsync(new InvalidOperationException("blocked"));
            var db = CreateDb();
            var controller = new RootFoldersController(
                svc,
                _fakeQueue,
                new EfAudiobookFileRepository(db),
                new AudiobookRepository(db),
                new LocalFileSystem(),
                storageConfirmationService: confirmationService.Object);

            var result = await controller.ConfirmCurrentFolder(
                1,
                new RootFolderConfirmationRequest(path, confirmationToken),
                CancellationToken.None);

            var conflict = Assert.IsType<Microsoft.AspNetCore.Mvc.ConflictObjectResult>(result);
            var json = JsonSerializer.Serialize(conflict.Value);
            Assert.Contains("root_folder_confirmation_blocked", json, StringComparison.Ordinal);
            confirmationService.VerifyAll();
        }

        [Theory]
        [InlineData("", "token")]
        [InlineData("path", "")]
        public async Task ConfirmCurrentFolder_MissingConfirmationData_ReturnsBadRequest(
            string expectedPath,
            string confirmationToken)
        {
            var svc = new FakeService();
            var db = CreateDb();
            var controller = new RootFoldersController(
                svc,
                _fakeQueue,
                new EfAudiobookFileRepository(db),
                new AudiobookRepository(db),
                new LocalFileSystem());

            var result = await controller.ConfirmCurrentFolder(
                1,
                new RootFolderConfirmationRequest(expectedPath, confirmationToken),
                CancellationToken.None);

            Assert.IsType<Microsoft.AspNetCore.Mvc.BadRequestObjectResult>(result);
        }

        [Fact]
        public async Task Delete_PersistenceConflict_ReturnsConflict()
        {
            var svc = new FakeService
            {
                ThrowPersistenceConflictOnDelete = true
            };
            svc.Store.Add(new RootFolder { Id = 1, Name = "R", Path = FileUtils.GetAbsolutePath("delete-conflict") });
            var db = CreateDb();
            var controller = new RootFoldersController(
                svc,
                _fakeQueue,
                new EfAudiobookFileRepository(db),
                new AudiobookRepository(db),
                new LocalFileSystem());

            var result = await controller.Delete(1, null);

            var conflict = Assert.IsType<Microsoft.AspNetCore.Mvc.ConflictObjectResult>(result);
            Assert.Contains("persisted references", conflict.Value?.ToString() ?? string.Empty, StringComparison.OrdinalIgnoreCase);
        }
    }

    internal sealed class RootFoldersControllerTestAdapter : AppRootFoldersController
    {
        public RootFoldersControllerTestAdapter(
            IRootFolderService service,
            IUnmatchedScanQueueService unmatchedQueue,
            IAudiobookFileRepository fileRepository,
            IAudiobookRepository audiobookRepository,
            IFileSystem fileSystem,
            IFileSystemSemanticsResolver? semanticsResolver = null,
            IRootFolderRelocationService? relocationService = null,
            IRootFolderStorageHealthResolver? storageHealthResolver = null,
            IRootFolderStorageConfirmationService? storageConfirmationService = null,
            ILibraryFilesystemReadiness? filesystemReadiness = null,
            ILibraryFilesystemMutationGate? filesystemMutationGate = null,
            IRootFolderWeakStoragePolicyService? weakStoragePolicyService = null)
            : base(
                service,
                relocationService ?? Mock.Of<IRootFolderRelocationService>(),
                storageHealthResolver ?? new HealthyStorageResolver(),
                storageConfirmationService ?? Mock.Of<IRootFolderStorageConfirmationService>(),
                filesystemReadiness ?? TestLibraryFilesystemReadiness.Ready(),
                filesystemMutationGate ?? TestLibraryFilesystemReadiness.Ready(),
                weakStoragePolicyService ?? Mock.Of<IRootFolderWeakStoragePolicyService>(),
                new UnmatchedScanJobEventHandler(
                    unmatchedQueue,
                    service,
                    storageHealthResolver ?? new HealthyStorageResolver(),
                    filesystemMutationGate ?? TestLibraryFilesystemReadiness.Ready(),
                    fileRepository,
                    audiobookRepository,
                    fileSystem,
                    semanticsResolver ?? RootFoldersControllerTests.BuildSemanticsResolver(),
                    new JobEventQueue(Microsoft.Extensions.Logging.Abstractions.NullLogger<JobEventQueue>.Instance)))
        {
        }

        private sealed class HealthyStorageResolver : IRootFolderStorageHealthResolver
        {
            public Task<RootFolderStorageObservation> ResolveAsync(
                RootFolder root,
                CancellationToken cancellationToken = default) =>
                Task.FromResult(new RootFolderStorageObservation(
                    RootFolderStorageState.Healthy,
                    RootFolderStorageReason.None,
                    null,
                    CanConfirmCurrentFolder: false,
                    CanChangePath: true,
                    CanMutateFilesystem: true,
                    ConfirmationToken: null));
        }
    }
}
