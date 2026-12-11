using Listenarr.Api.Dtos.ManualImport;
using Listenarr.Tests.Common;

namespace Listenarr.Tests.Features.Application.Audiobooks;

[Trait("Name", nameof(AudiobookNamingTokensTests))]
[Trait("Category", "Naming")]
public sealed class AudiobookNamingTokensTests : BaseTests
{
    [Fact]
    public void CatalogAndStoredBook_RenderSameTokensWithoutMergingTitleAndSubtitle()
    {
        var catalog = new AudibleBookMetadata
        {
            Title = "Book",
            Subtitle = "Subtitle",
            Authors = ["Translator - translator", "Author", "Coauthor"],
            Narrators = ["Narrator One", "Narrator Two"],
            Series = "Series",
            SeriesNumber = "1.5",
            PublishYear = "2025",
            Edition = "Revised"
        };
        var naming = _provider.GetRequiredService<IFileNamingService>();
        const string pattern = "{author}/{series}/{seriesnumber} - {title}/{subtitle} - {edition} - {narrator} - {year}";
        var expected = Path.Join("Author", "Series", "1.5 - Book", "Subtitle - Revised - Narrator One, Narrator Two - 2025");

        Assert.Equal(expected, naming.ApplyNamingPattern(pattern, catalog));
        Assert.Equal(expected, naming.ApplyNamingPattern(pattern, AudiobookNamingTokens.ForBook(catalog.ToAudiobook())));
        Assert.Equal("Book", naming.ApplyNamingPattern("{Title}", AudiobookNamingTokens.ForBook(catalog.ToAudiobook())));
    }

    [Fact]
    public async Task ManualNaming_UsesBookIdentityInsteadOfConflictingAudioTags()
    {
        var root = FileService.GetTempDirectory("canonical-naming");
        var book = new Audiobook
        {
            Title = "Book",
            Authors = ["Author", "Coauthor"],
            Subtitle = "Subtitle",
            Series = "Series",
            SeriesNumber = "1.5"
        };
        var settings = new ApplicationSettings
        {
            OutputPath = root,
            FolderNamingPattern = "{Author}/{Series}/{SeriesNumber} - {Title}",
            MultiFileNamingPattern = "{title} - {subtitle} - {chapternumber:00}"
        };
        var media = new AudioMetadata
        {
            Title = "Incorrect title",
            Artist = "Wrong author",
            Subtitle = "Wrong subtitle",
            Series = "Wrong series",
            SeriesPosition = 9,
            TrackNumber = 7
        };
        var naming = _provider.GetRequiredService<IFileNamingService>();
        var planner = new ManualImportPathPlanner(naming);
        var result = await planner.GeneratePathAsync(book, media, new ManualImportItemDto
        {
            FullPath = Path.Join(root, "incoming.mp3"),
            ChapterNumberHint = 7
        }, root, [], settings, FileSystemPathSemantics.CurrentHostDefault, true);
        var expectedDirectory = Path.Join(root, "Author", "Series", "1.5 - Book");
        Assert.Equal(expectedDirectory, result.AudiobookBasePath);
        Assert.Equal(Path.Join(expectedDirectory, "Book - Subtitle - 07.mp3"), result.DestinationPath);
        Assert.Equal(Path.Join("Author", "Series", "1.5 - Book"),
            AudiobookDestinationPlanner.Render(book, settings, naming));
    }

    [Fact]
    public void EmptySeriesNumberAndSubtitle_AreNotFilledFromTrackOrOtherTags()
    {
        var naming = _provider.GetRequiredService<IFileNamingService>();
        var media = new AudioMetadata { Title = "Book", TrackNumber = 7, Subtitle = "Source subtitle", SeriesPosition = 2 };
        var book = new Audiobook { Title = "Book" };
        var tokens = AudiobookNamingTokens.ForBook(book, media, chapterNumber: 7);
        Assert.Equal("Book - 07", naming.ApplyNamingPattern("{Title} - {Subtitle} - {ChapterNumber:00}", tokens, true));
        Assert.Equal(string.Empty, tokens["SeriesNumber"]);
        media.SeriesPosition = null;
        Assert.Equal("Book", naming.ApplyNamingPattern("{Title} - {SeriesNumber}", media, true));
    }

    [Fact]
    public void IncompleteBook_PreservesSourceTitleAndAuthorFallback()
    {
        var book = new Audiobook();
        var media = new AudioMetadata { Title = "Tagged book", Artist = "Tagged author" };
        var naming = _provider.GetRequiredService<IFileNamingService>();
        Assert.Equal(Path.Join("Tagged author", "Tagged book"),
            naming.ApplyNamingPattern("{Author}/{Title}", AudiobookNamingTokens.ForBook(book, media, fallbackTitle: "Original file")));
        Assert.Equal("Original file",
            naming.ApplyNamingPattern("{Title}", AudiobookNamingTokens.ForBook(book, fallbackTitle: "Original file")));
    }
}
