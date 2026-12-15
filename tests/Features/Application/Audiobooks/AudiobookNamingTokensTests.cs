using Listenarr.Api.Dtos.ManualImport;
using Listenarr.Tests.Common;

namespace Listenarr.Tests.Features.Application.Audiobooks;

[Trait("Name", nameof(AudiobookNamingTokensTests))]
[Trait("Category", "Naming")]
public sealed class AudiobookNamingTokensTests : BaseTests
{
    // Explicit contract, rather than deriving expected values from the implementation.
    // The completeness assertion below makes newly introduced tokens require a test case.
    public static TheoryData<string, string, string, string> TokenCases => new()
    {
        { "Author", "Catalog Author", "Catalog Author", "Audio Author" },
        { "Title", "Catalog Book", "Catalog Book", "Audio Book" },
        { "Subtitle", "Catalog Subtitle", "Catalog Subtitle", "Audio Subtitle" },
        { "Edition", "Revised", "Revised", "Unabridged" },
        { "Series", "Catalog Series", "Catalog Series", "Audio Series" },
        { "SeriesNumber", "1.5", "1.5", "4.5" },
        { "Narrator", "First Narrator, Second Narrator", "First Narrator, Second Narrator", "Audio Narrator" },
        { "Publisher", "Catalog Publisher", "Catalog Publisher", "Audio Publisher" },
        { "Language", "English", "English", "French" },
        { "Asin", "B000FC1R84", "B000FC1R84", "B000FC1R85" },
        { "Year", "2025", "2025", "2024" },
        { "Quality", "", "192kbps", "192kbps" },
        { "DiskNumber", "", "2", "3" },
        { "ChapterNumber", "", "7", "8" }
    };

    private static AudibleBookMetadata PopulatedCatalog() => new()
    {
        Title = "Catalog Book",
        Subtitle = "Catalog Subtitle",
        Edition = "Revised",
        Authors = ["Catalog Author", "Coauthor"],
        Series = "Catalog Series",
        SeriesNumber = "1.5",
        Narrators = ["First Narrator", "Second Narrator"],
        Publisher = "Catalog Publisher",
        Language = "English",
        Asin = "B000FC1R84",
        PublishYear = "2025"
    };

    private static AudioMetadata PopulatedAudio() => new()
    {
        Title = "Audio Book",
        Artist = "Audio Author",
        Subtitle = "Audio Subtitle",
        Edition = "Unabridged",
        Series = "Audio Series",
        SeriesPosition = 4.5m,
        Narrator = "Audio Narrator",
        Publisher = "Audio Publisher",
        Language = "French",
        Asin = "B000FC1R85",
        Year = 2024,
        BitRate = 192000,
        Format = "mp3",
        DiscNumber = 3,
        TrackNumber = 8
    };

    [Fact]
    public void TokenCases_CoverEveryCanonicalVariable()
    {
        var expected = TokenCases.Select(row => (string)row[0]).OrderBy(key => key).ToArray();
        Assert.Equal(expected, AudiobookNamingTokens.ForBook(new Audiobook()).Keys.OrderBy(key => key));
        Assert.Equal(expected, AudiobookNamingTokens.ForCatalog(new AudibleBookMetadata()).Keys.OrderBy(key => key));
        Assert.Equal(expected, AudiobookNamingTokens.ForAudio(new AudioMetadata()).Keys.OrderBy(key => key));
    }

    [Theory]
    [MemberData(nameof(TokenCases))]
    public void EveryToken_RendersCatalogBookAndAudioValuesInFolderAndFilePatterns(
        string token, string catalogValue, string bookValue, string audioValue)
    {
        var naming = _provider.GetRequiredService<IFileNamingService>();
        var catalog = PopulatedCatalog();
        var book = catalog.ToAudiobook();
        book.Quality = "64kbps";
        var audio = PopulatedAudio();
        var bookTokens = AudiobookNamingTokens.ForBook(book, audio, diskNumber: 2, chapterNumber: 7);
        // Case-insensitive variable names, with empty optional components omitted.
        var variable = "{" + token.ToLowerInvariant() + "}";
        string Folder(string value) => string.IsNullOrEmpty(value) ? Path.Join("Library", "Leaf") : Path.Join("Library", value, "Leaf");
        string File(string value) => string.IsNullOrEmpty(value) ? "Book" : $"Book [{value}]";
        var folderPattern = $"Library/{variable}/Leaf";
        var filePattern = $"Book [{variable}]";
        Assert.Equal(Folder(catalogValue), naming.ApplyNamingPattern(folderPattern, catalog));
        Assert.Equal(File(catalogValue), naming.ApplyNamingPattern(filePattern, catalog, true));
        Assert.Equal(Folder(bookValue), naming.ApplyNamingPattern(folderPattern, bookTokens));
        Assert.Equal(File(bookValue), naming.ApplyNamingPattern(filePattern, bookTokens, true));
        Assert.Equal(Folder(audioValue), naming.ApplyNamingPattern(folderPattern, audio));
        Assert.Equal(File(audioValue), naming.ApplyNamingPattern(filePattern, audio, true));

        // Canonical folder placement cannot depend on the numbering of individual media files.
        var settings = new ApplicationSettings { FolderNamingPattern = folderPattern, FileNamingPattern = filePattern, MultiFileNamingPattern = filePattern };
        var placementValue = token == "Quality" ? "64kbps" : catalogValue;
        Assert.Equal(Folder(placementValue), AudiobookDestinationPlanner.Render(book, settings, naming));
        Assert.Equal(File(bookValue) + ".m4b", AudiobookDestinationPlanner.RenderFile(settings, naming, book, ".m4b", false, media: audio, diskNumber: 2, chapterNumber: 7));
        Assert.Equal(File(bookValue) + ".m4b", AudiobookDestinationPlanner.RenderFile(settings, naming, book, ".m4b", true, media: audio, diskNumber: 2, chapterNumber: 7));
    }

    [Theory]
    [InlineData("{SeriesNumber}", "4", "4")]
    [InlineData("{seriesnumber:00}", "4", "04")]
    [InlineData("{SeriesNumber:000}", "4.5", "4.5")]
    [InlineData("{DiskNumber:00}", "2", "02")]
    [InlineData("{ChapterNumber:000}", "7", "007")]
    public void NumericTokens_RespectFormattingWithoutRoundingFractionalSeries(string pattern, string series, string expected)
    {
        var book = PopulatedCatalog().ToAudiobook();
        book.SeriesNumber = series;
        var naming = _provider.GetRequiredService<IFileNamingService>();
        var tokens = AudiobookNamingTokens.ForBook(book, diskNumber: 2, chapterNumber: 7);
        Assert.Equal(expected, naming.ApplyNamingPattern(pattern, tokens, true));
    }

    [Theory]
    [InlineData(128000, "MP3", "128kbps")]
    [InlineData(64238, "M4B", "64kbps")]
    [InlineData(0, "FLAC", "FLAC")]
    [InlineData(null, "FLAC", "FLAC")]
    [InlineData(null, null, "96kbps")]
    public void Quality_UsesBitsPerSecondOrFallsBackToFormatAndStoredQuality(int? bitRate, string? format, string expected)
    {
        var book = PopulatedCatalog().ToAudiobook();
        book.Quality = "96kbps";
        var audio = new AudioMetadata { BitRate = bitRate, Format = format, AdditionalData = new() { ["Quality"] = "96kbps" } };
        var naming = _provider.GetRequiredService<IFileNamingService>();
        Assert.Equal(expected, naming.ApplyNamingPattern("{Quality}", AudiobookNamingTokens.ForBook(book, audio), true));
        Assert.Equal(expected, naming.ApplyNamingPattern("{Quality}", audio, true));
    }

    public static TheoryData<string> TokenNames
    {
        get
        {
            var names = new TheoryData<string>();
            foreach (var row in TokenCases) names.Add((string)row[0]);
            return names;
        }
    }

    [Theory]
    [MemberData(nameof(TokenNames))]
    public void EveryToken_HandlesMissingMetadataWithoutDanglingSeparators(string token)
    {
        var naming = _provider.GetRequiredService<IFileNamingService>();
        var tokens = AudiobookNamingTokens.ForBook(new Audiobook(), diskNumber: 0, chapterNumber: -1);
        var variable = "{" + token + "}";
        var expected = token switch { "Author" => "Book - Unknown Author", "Title" => "Book - Unknown Title", _ => "Book" };
        Assert.Equal(expected, naming.ApplyNamingPattern($"Book - {variable}", tokens, true));
        Assert.Equal(expected, naming.ApplyNamingPattern($"Book - {variable}", new AudibleBookMetadata(), true));
        Assert.Equal(expected, naming.ApplyNamingPattern($"Book - {variable}", new AudioMetadata(), true));
    }

    [Theory]
    [InlineData(null, null, "Arthur C. Clarke - 2001 - A Space Odyssey (Dick Hill).m4b")]
    [InlineData(null, "124kbps", "Arthur C. Clarke - 2001 - A Space Odyssey (Dick Hill) [124kbps].m4b")]
    [InlineData("Revised Edition", null, "Arthur C. Clarke - 2001 - A Space Odyssey Revised Edition (Dick Hill).m4b")]
    [InlineData("Revised Edition", "124kbps", "Arthur C. Clarke - 2001 - A Space Odyssey Revised Edition (Dick Hill) [124kbps].m4b")]
    public void ReportedM4bPattern_PreservesTitleWhenEditionIsMissing(string? edition, string? quality, string expected)
    {
        var book = new Audiobook
        {
            Title = "2001: A Space Odyssey",
            Authors = ["Arthur C. Clarke"],
            Narrators = ["Dick Hill"],
            Series = "Space Odyssey Series",
            SeriesNumber = "1",
            Asin = "B002UZJGYY",
            Edition = edition,
            Quality = quality
        };
        var naming = _provider.GetRequiredService<IFileNamingService>();
        var settings = new ApplicationSettings
        {
            FolderNamingPattern = "{Author}/{Series}/{SeriesNumber:00} - {Title} - {Narrator} - {Asin}",
            FileNamingPattern = "{Author} - {Title} {Edition} ({Narrator}) [{Quality}]",
            MultiFileNamingPattern = "Disc {DiskNumber:00}/{Author} - {Title} {Edition} - Part {ChapterNumber:00}"
        };
        Assert.Equal(expected, AudiobookDestinationPlanner.RenderFile(settings, naming, book, ".m4b", false));
        Assert.Equal(Path.Join("Arthur C. Clarke", "Space Odyssey Series", "01 - 2001 - A Space Odyssey - Dick Hill - B002UZJGYY"),
            AudiobookDestinationPlanner.Render(book, settings, naming));
        if (edition == null)
        {
            foreach (var part in new[] { 1, 2 })
                Assert.Equal(Path.Join($"Disc {part:00}", $"Arthur C. Clarke - 2001 - A Space Odyssey - Part {part:00}.mp3"),
                    AudiobookDestinationPlanner.RenderFile(settings, naming, book, ".mp3", true, diskNumber: part, chapterNumber: part));
        }
    }

    [Theory]
    [InlineData("{SeriesNumber:00} {Series} - {Title} - {Author}", "L'art subtil de s'en f_utre - Mark Manson")]
    [InlineData("{Series}{SeriesNumber} - {Title}", "L'art subtil de s'en f_utre")]
    [InlineData("{Title} - {Series} - {SeriesNumber} - {Author}", "L'art subtil de s'en f_utre - Mark Manson")]
    [InlineData("[{SeriesNumber:00}] ({Series}) {Title}", "L'art subtil de s'en f_utre")]
    [InlineData("{Author} - ({Series} - {SeriesNumber}) - {Title}", "Mark Manson - L'art subtil de s'en f_utre")]
    [InlineData("{Title} [{Series}] - [{Edition}] - {Author}", "L'art subtil de s'en f_utre - Mark Manson")]
    [InlineData("{Title} ([{Series}]) - {Author}", "L'art subtil de s'en f_utre - Mark Manson")]
    [InlineData("{Title} ({Series} - {Author})", "L'art subtil de s'en f_utre (Mark Manson)")]
    [InlineData("{Title} ({Author} - {Series})", "L'art subtil de s'en f_utre (Mark Manson)")]
    [InlineData("{Title} - {Series} {Author}", "L'art subtil de s'en f_utre - Mark Manson")]
    [InlineData("{Title} {Series} - {Author}", "L'art subtil de s'en f_utre - Mark Manson")]
    public void ReportedAdjacentEmptyTokens_DoNotLeakOrDiscardMetadata(string pattern, string expected)
    {
        var book = new Audiobook { Title = "L'art subtil de s'en f*utre", Authors = ["Mark Manson"] };
        var naming = _provider.GetRequiredService<IFileNamingService>();
        var tokens = AudiobookNamingTokens.ForBook(book);
        Assert.Equal(expected, naming.ApplyNamingPattern(pattern, tokens, true));
        Assert.Equal(Path.Join("Library", expected, "Audio"), naming.ApplyNamingPattern($"Library/{pattern}/Audio", tokens));
    }

    [Fact]
    public void ReportedPopulatedSeriesPattern_RemainsUnchanged()
    {
        var book = new Audiobook { Title = "Primal Hunter", Authors = ["Zogarth"], Series = "Primal Hunter", SeriesNumber = "6" };
        var naming = _provider.GetRequiredService<IFileNamingService>();
        Assert.Equal("06 Primal Hunter - Primal Hunter - Zogarth",
            naming.ApplyNamingPattern("{SeriesNumber:00} {Series} - {Title} - {Author}", AudiobookNamingTokens.ForBook(book), true));
    }

    [Fact]
    public void EmptyGroupCleanup_HandlesDeepNestingAndLongSeparatorRuns()
    {
        var naming = _provider.GetRequiredService<IFileNamingService>();
        var tokens = AudiobookNamingTokens.ForBook(new Audiobook { Title = "The Hobbit", Authors = ["J.R.R. Tolkien"] });
        var nested = new string('[', 4096) + "{Series}" + new string(']', 4096);
        Assert.Equal("The Hobbit - J.R.R. Tolkien",
            naming.ApplyNamingPattern("{Title} " + nested + " - {Author}", tokens, true));
        Assert.Equal("The Hobbit - J.R.R. Tolkien",
            naming.ApplyNamingPattern("{Title}" + new string(' ', 32768) + "{Series} - {Author}", tokens, true));
    }

    [Fact]
    public void FolderPatternWithoutSeries_DoesNotInsertSeriesForNumberedBook()
    {
        var naming = _provider.GetRequiredService<IFileNamingService>();
        var book = new Audiobook { Title = "The Gunslinger", Authors = ["Stephen King"], Series = "The Dark Tower", SeriesNumber = "1" };
        var settings = new ApplicationSettings { FolderNamingPattern = "{Author}/{Title}", FileNamingPattern = "{Title}" };
        Assert.Equal(Path.Join("Stephen King", "The Gunslinger"), AudiobookDestinationPlanner.Render(book, settings, naming));
    }

    [Theory]
    [InlineData("{Author}/{Series}/{Title}", "H. G. Wells/The Time Machine")]
    [InlineData("{Author}/[{Series}]/{Title}", "H. G. Wells/The Time Machine")]
    [InlineData("{Author}/[{Series}] - ({Edition})/{Title}", "H. G. Wells/The Time Machine")]
    [InlineData("{Author}\\{Title} {Edition}/Audio", "H. G. Wells/The Time Machine/Audio")]
    [InlineData("{Author}/{Title}/{Edition}", "H. G. Wells/The Time Machine")]
    public void OptionalComponents_PreserveExplicitHierarchy(string pattern, string expected)
    {
        var book = new Audiobook { Title = "The Time Machine", Authors = ["H. G. Wells"] };
        var naming = _provider.GetRequiredService<IFileNamingService>();
        Assert.Equal(expected.Replace('/', Path.DirectorySeparatorChar), naming.ApplyNamingPattern(pattern, AudiobookNamingTokens.ForBook(book)));
    }

    [Fact]
    public void MissingTokens_DoNotConfuseLiteralMarkerTextOrMetadataSlashesWithStructure()
    {
        var naming = _provider.GetRequiredService<IFileNamingService>();
        var book = new Audiobook { Title = "Stories / Essays: Selected", Authors = ["Author"] };
        var tokens = AudiobookNamingTokens.ForBook(book);
        Assert.Equal("Stories - Essays - Selected - EMPTY_VAR - Author",
            naming.ApplyNamingPattern("{Title} {Edition} - EMPTY_VAR - {Author}", tokens, true));
        Assert.Equal(Path.Join("Author", "Stories - Essays - Selected"),
            naming.ApplyNamingPattern("{Author}/{Series}/{Title}", tokens));
        Assert.Equal("Unknown", naming.ApplyNamingPattern("{Series} - {Edition}", tokens, true));
        Assert.Equal(string.Empty, naming.ApplyNamingPattern("{Series}/[{Edition}]", tokens));
    }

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
