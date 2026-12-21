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

namespace Listenarr.Tests.Features.Infrastructure.Persistence
{
    [Trait("Name", "EfDownloadRepositoryUnblockImportTests")]
    [Trait("Category", "DownloadRepository")]
    public class EfDownloadRepositoryUnblockImportTests : BaseTests
    {
        private static readonly DateTime ImportedAt = new(2026, 1, 2, 3, 4, 5, DateTimeKind.Utc);

        public override async Task InitializeAsync()
        {
            await base.InitializeAsync();
            await InitWithSqliteDatabaseAsync();
        }

        [Fact]
        public async Task TryUnblockImport_WhenImportBlocked_ResetsOnlyTheBlockFieldsAndRestoresTheActiveKey()
        {
            var audiobook = await CreateAudiobook();
            var download = new DownloadBuilder()
                .WithId("d-unblock")
                .WithAudiobook(audiobook)
                .WithBlockedStatus("RepeatedFailure")
                .WithImportAttempts(3)
                .WithBlockMessage("still failing")
                .WithPath("library/partial.m4b")
                .Build();
            download.CompletedAt = ImportedAt;
            download.SetMetadata("Marker", "kept");
            await _downloadRepository.AddAsync(download);
            Assert.Null((await _downloadRepository.GetByIdAsync(download.Id))!.ActiveAudiobookDeduplicationKey);

            var changed = await _downloadRepository.TryUnblockImportAsync(download.Id);

            Assert.True(changed);
            var saved = (await _downloadRepository.GetByIdAsync(download.Id))!;
            Assert.Equal(DownloadStatus.ImportPending, saved.Status);
            Assert.Null(saved.ImportBlockReason);
            Assert.Null(saved.ImportBlockMessages);
            Assert.Equal(0, saved.ImportAttempts);
            Assert.Equal(audiobook.Id, saved.ActiveAudiobookDeduplicationKey);
            Assert.Equal(ImportedAt, saved.CompletedAt);
            Assert.Equal("library/partial.m4b", saved.FinalPath);
            Assert.Equal("kept", saved.GetMetadataString("Marker"));
        }

        [Theory]
        [InlineData(DownloadStatus.Moved)]
        [InlineData(DownloadStatus.ImportPending)]
        [InlineData(DownloadStatus.Downloading)]
        public async Task TryUnblockImport_WhenNotImportBlocked_ChangesNothing(DownloadStatus status)
        {
            var download = new DownloadBuilder()
                .WithId("d-other")
                .WithStatus(status)
                .WithBlockReason("Leftover")
                .WithImportAttempts(2)
                .Build();
            download.CompletedAt = ImportedAt;
            await _downloadRepository.AddAsync(download);

            var changed = await _downloadRepository.TryUnblockImportAsync(download.Id);

            Assert.False(changed);
            var saved = (await _downloadRepository.GetByIdAsync(download.Id))!;
            Assert.Equal(status, saved.Status);
            Assert.Equal("Leftover", saved.ImportBlockReason);
            Assert.Equal(2, saved.ImportAttempts);
            Assert.Equal(ImportedAt, saved.CompletedAt);
        }

        [Fact]
        public async Task TryUnblockImport_WhenAnotherActiveDownloadHoldsTheAudiobook_ReturnsFalseAndKeepsTheBlock()
        {
            var audiobook = await CreateAudiobook();
            await _downloadRepository.AddAsync(new DownloadBuilder()
                .WithId("d-active").WithAudiobook(audiobook).WithStatus(DownloadStatus.Downloading).Build());
            await _downloadRepository.AddAsync(new DownloadBuilder()
                .WithId("d-blocked").WithAudiobook(audiobook).WithBlockedStatus("RepeatedFailure").WithImportAttempts(3).Build());

            var changed = await _downloadRepository.TryUnblockImportAsync("d-blocked");

            Assert.False(changed);
            var saved = (await _downloadRepository.GetByIdAsync("d-blocked"))!;
            Assert.Equal(DownloadStatus.ImportBlocked, saved.Status);
            Assert.Equal(3, saved.ImportAttempts);
            Assert.Null(saved.ActiveAudiobookDeduplicationKey);
        }

        [Fact]
        public async Task TryUnblockImport_WhenTheDownloadDoesNotExist_ReturnsFalse()
        {
            Assert.False(await _downloadRepository.TryUnblockImportAsync("missing"));
        }
    }
}
