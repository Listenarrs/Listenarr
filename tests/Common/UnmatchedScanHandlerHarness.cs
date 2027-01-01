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
using Listenarr.Application.Realtime.JobEvents;
using Listenarr.Infrastructure.Realtime.JobEvents;
using Microsoft.Extensions.Logging.Abstractions;

namespace Listenarr.Tests.Common
{
    // The unmatched scan handler over a real queue and event queue, with three root folders it can scan or not
    internal sealed class UnmatchedScanHandlerHarness
    {
        public const int ImportFolderId = 1;
        public const int OtherFolderId = 2;
        public const int LimitedFolderId = OtherFolderId + 1;
        public const int MissingFolderId = 99;

        public UnmatchedScanHandlerHarness(ILogger<UnmatchedScanJobEventHandler>? logger = null, TimeProvider? clock = null)
        {
            Events = new JobEventQueue(NullLogger<JobEventQueue>.Instance, new JobEventLimits { PendingPerType = int.MaxValue });
            Queue = new UnmatchedScanQueueService(
                NullLogger<UnmatchedScanQueueService>.Instance,
                new Mock<IFileSystemSemanticsResolver>().Object,
                clock,
                Events);
            var rootFolders = new Mock<IRootFolderService>();
            rootFolders.Setup(service => service.GetByIdAsync(ImportFolderId))
                .ReturnsAsync(new RootFolder { Id = ImportFolderId, Path = "/library/import" });
            rootFolders.Setup(service => service.GetByIdAsync(OtherFolderId))
                .ReturnsAsync(new RootFolder { Id = OtherFolderId, Path = "/library/other" });
            rootFolders.Setup(service => service.GetByIdAsync(LimitedFolderId))
                .ReturnsAsync(new RootFolder { Id = LimitedFolderId, Path = "/library/limited" });
            rootFolders.Setup(service => service.GetByIdAsync(MissingFolderId)).ReturnsAsync((RootFolder?)null);
            var storage = new Mock<IRootFolderStorageHealthResolver>();
            storage.Setup(resolver => resolver.ResolveAsync(It.IsAny<RootFolder>(), It.IsAny<CancellationToken>()))
                .ReturnsAsync((RootFolder folder, CancellationToken _) => folder.Id == LimitedFolderId
                    ? new RootFolderStorageObservation(
                        RootFolderStorageState.Unavailable,
                        RootFolderStorageReason.Unknown,
                        "Not scannable",
                        false,
                        false,
                        false,
                        null)
                    : new RootFolderStorageObservation(
                        RootFolderStorageState.Healthy,
                        RootFolderStorageReason.None,
                        null,
                        false,
                        true,
                        true,
                        null));
            Handler = new UnmatchedScanJobEventHandler(
                Queue,
                rootFolders.Object,
                storage.Object,
                TestLibraryFilesystemReadiness.Ready(),
                Mock.Of<IAudiobookFileRepository>(),
                Mock.Of<IAudiobookRepository>(),
                Mock.Of<IFileSystem>(),
                Mock.Of<IFileSystemSemanticsResolver>(),
                Events,
                logger);
        }

        public JobEventQueue Events { get; }
        public UnmatchedScanQueueService Queue { get; }
        public UnmatchedScanJobEventHandler Handler { get; }

        public IReadOnlyList<JobEvent> DrainEvents() => Events.TakePending();
    }
}
