using Listenarr.Tests.Builders;
using Listenarr.Tests.Common;

namespace Listenarr.Tests.Features.Application.Audiobooks.Catalog
{
    [Trait("Name", "LibraryListServiceTests")]
    [Trait("Category", "Application")]
    public sealed class LibraryListServiceTests : BaseTests
    {
        [Fact]
        public async Task GetAllAsync_GivesEachBookItsBrokenReasons_FromItsMainAsin()
        {
            var service = CreateService(
                [
                    new AudiobookBuilder().WithId(1).WithTitle("Fine").WithAuthor("Robin Hobb").WithAsin("B075ZTX494").Build(),
                    new AudiobookBuilder().WithId(2).WithTitle("Region missing").WithAuthor("Robin Hobb").WithAsin("B0HM45F8MW").Build(),
                    // Its ASIN field is malformed, but its main ASIN identifier is fine
                    new AudiobookBuilder().WithId(3).WithTitle("Old field").WithAuthor("Robin Hobb").WithAsin("typed by hand").Build(),
                    // No identifier: only the ASIN field, so no region
                    new AudiobookBuilder().WithId(4).WithTitle("No identifier").WithAuthor("Robin Hobb").WithAsin("B0BK9W82PQ").Build(),
                    new AudiobookBuilder().WithId(5).WithTitle("No author").WithAsin("B0OTHER002").Build(),
                ],
                new Dictionary<int, List<AudiobookExternalIdentifier>>
                {
                    // The repository returns the primary ASIN first
                    [1] = [Asin(1, "B075ZTX494", "fr", isPrimary: true), Asin(1, "B0OTHER001", null, isPrimary: false)],
                    [2] = [Asin(2, "B0HM45F8MW", null, isPrimary: true)],
                    [3] = [Asin(3, "B0BK9W82PQ", "us", isPrimary: true)],
                    [5] = [Asin(5, "B0OTHER002", "us", isPrimary: true)],
                });

            var items = await service.GetAllAsync();

            var reasonsById = items.ToDictionary(i => i.Id, i => i.BrokenReasons);
            Assert.Empty(reasonsById[1]);
            Assert.Equal([BrokenBookReasons.MissingRegion], reasonsById[2]);
            Assert.Empty(reasonsById[3]);
            Assert.Equal([BrokenBookReasons.MissingRegion], reasonsById[4]);
            Assert.Equal([BrokenBookReasons.MissingAuthor], reasonsById[5]);
        }

        [Fact]
        public async Task GetAllAsync_AppendsCacheVersionToCachedImageUrls()
        {
            // Given
            const string cachePath = "/config/cache/images/library/BOOK1.jpg";
            var imageCache = new Mock<IImageCacheService>();
            imageCache.Setup(s => s.GetCachedImageVersion(cachePath)).Returns("token1");
            var service = CreateService(
                [
                    new AudiobookBuilder().WithId(1).WithTitle("Cached cover").WithAuthor("Robin Hobb").WithAsin("B075ZTX494").WithImageUrl(cachePath).Build(),
                    new AudiobookBuilder().WithId(2).WithTitle("External cover").WithAuthor("Robin Hobb").WithAsin("B0HM45F8MW").WithImageUrl("https://example.com/cover.jpg").Build(),
                ],
                new Dictionary<int, List<AudiobookExternalIdentifier>>(),
                imageCache.Object);

            // When
            var items = await service.GetAllAsync();

            // Then
            var byId = items.ToDictionary(i => i.Id);
            Assert.Equal($"{cachePath}?v=token1", byId[1].ImageUrl);
            Assert.Equal("https://example.com/cover.jpg", byId[2].ImageUrl);
        }

        private static AudiobookExternalIdentifier Asin(
            int audiobookId,
            string value,
            string? region,
            bool isPrimary) =>
            new AudiobookExternalIdentifierBuilder()
                .WithAudiobookId(audiobookId)
                .WithType(AudiobookExternalIdentifierType.Asin)
                .WithValue(value)
                .WithRegion(region)
                .WithPrimary(isPrimary)
                .Build();

        private static LibraryListService CreateService(
            List<Audiobook> audiobooks,
            Dictionary<int, List<AudiobookExternalIdentifier>> asinsByAudiobookId,
            IImageCacheService? imageCacheService = null)
        {
            var audiobookRepository = new Mock<IAudiobookRepository>();
            audiobookRepository.Setup(r => r.GetAllAsync()).ReturnsAsync(audiobooks);
            audiobookRepository
                .Setup(r => r.GetAllSeriesMembershipsGroupedByAudiobookIdAsync(It.IsAny<CancellationToken>()))
                .ReturnsAsync(new Dictionary<int, List<AudiobookSeriesMembership>>());
            audiobookRepository
                .Setup(r => r.GetAsinRegionsAsync(It.IsAny<CancellationToken>()))
                .ReturnsAsync(new Dictionary<(int AudiobookId, string Asin), string?>());
            audiobookRepository
                .Setup(r => r.GetAsinIdentifiersGroupedByAudiobookIdAsync(It.IsAny<CancellationToken>()))
                .ReturnsAsync(asinsByAudiobookId);
            var fileRepository = new Mock<IAudiobookFileRepository>();
            fileRepository
                .Setup(r => r.GetFormatSummariesAsync(It.IsAny<CancellationToken>()))
                .ReturnsAsync(new List<AudiobookFormatSummary>());
            fileRepository
                .Setup(r => r.GetCountsByAudiobookIdAsync(It.IsAny<CancellationToken>()))
                .ReturnsAsync(new Dictionary<int, int>());
            var qualityProfileRepository = new Mock<IQualityProfileRepository>();
            qualityProfileRepository.Setup(r => r.GetAllAsync()).ReturnsAsync(new List<QualityProfile>());
            var downloadRepository = new Mock<IDownloadRepository>();
            downloadRepository
                .Setup(r => r.GetActiveAudiobookIdsAsync(It.IsAny<IEnumerable<DownloadStatus>>()))
                .ReturnsAsync(new List<int>());

            return new LibraryListService(
                audiobookRepository.Object,
                fileRepository.Object,
                qualityProfileRepository.Object,
                downloadRepository.Object,
                imageCacheService ?? Mock.Of<IImageCacheService>());
        }
    }
}
